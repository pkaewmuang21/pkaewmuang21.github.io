// หน้า "ใบสั่งยา" ของรอบจัดซื้อ — #/procurement?id=procurement_YYYY-MM&view=site|matrix&site=<siteId>
// กรอกจำนวนซื้อ และเบิกจาก HDQ ของทุก site เป็นหน่วยสั่งทั้งคู่ (เบิก → ตัดสต็อก × ขนาดบรรจุ ตอนจ่ายให้ site) · Export Excel ตามแบบไฟล์ขออนุมัติซื้อยา
// บันทึกลง Card (tasks/{id}.items) ด้วย mt.saveOrderSheet() — การส่งให้ฝ่ายจัดซื้อยังทำที่ Task Center
import { html, raw, icon, $, $$, emptyState, skelLines, toast, busy, confirmDialog } from '../core/ui.js';
import { session } from '../core/session.js';
import { href, setParams } from '../core/router.js';
import { num, dateShort, time } from '../core/format.js';
import { medStatus } from '../core/clinical.js';
import { suggestQty } from '../core/safety-stock.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';
import { orderGroups, valuesFromItems, valuesToSave, totalBuy, orderSheetModel, exportOrderSheet } from '../core/procure-excel.js';
import { setActiveNav } from './shell.js';

const baht = (n) => '฿' + Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thMonth = (period) => { const [y, m] = String(period).split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month: 'short', year: 'numeric' }); };
const nz = (n) => (n ? String(n) : '');

let root, st, offClick, offUnload;

export default {
  async mount(el, params) {
    root = el;
    setActiveNav('tasks');
    st = { id: params.id || '', view: params.view === 'matrix' ? 'matrix' : 'site', site: params.site || '', q: '', type: '', only: false, dirty: false, notes: [] };
    root.innerHTML = String(html`<div class="page po"><div class="card" style="padding:20px">${skelLines(3, 22)}</div><div class="card" style="padding:20px">${skelLines(8, 30)}</div></div>`);
    // ออกจากหน้าโดยยังไม่บันทึก → ถามก่อน (ลิงก์ในแอป) · ปิดแท็บ/รีเฟรช → เบราว์เซอร์ถามเอง
    const onClick = async (e) => {
      const a = e.target.closest('a[href^="#/"]');
      if (!a || !st?.dirty || a.target) return;
      e.preventDefault(); e.stopPropagation();
      if (await confirmDialog({ title: 'ออกโดยไม่บันทึก?', message: 'จำนวนที่กรอกในใบสั่งยายังไม่ได้บันทึก', okText: 'ออกโดยไม่บันทึก', danger: true })) { st.dirty = false; location.hash = a.getAttribute('href'); }
    };
    const onUnload = (e) => { if (st?.dirty) { e.preventDefault(); e.returnValue = ''; } };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onUnload);
    offClick = () => document.removeEventListener('click', onClick, true);
    offUnload = () => window.removeEventListener('beforeunload', onUnload);
    await load();
  },
  unmount() { offClick?.(); offUnload?.(); st = null; },
};

/* ---------------- data ---------------- */
async function load() {
  let t, meds, sites;
  try {
    t = st.id ? await mt.getTask(st.id) : null;
    if (t && t.type === 'procurement') [meds, sites] = await Promise.all([api.listMedicines({ refresh: true }), t.sitesSnap?.length ? t.sitesSnap : mt.getProcSites()]);
  } catch (e) {
    console.error(e);
    if (st) root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'wifiOff', title: 'โหลดใบสั่งยาไม่สำเร็จ', err: true, action: html`<button class="btn" type="button" data-reload>${icon('refresh')}ลองอีกครั้ง</button>` })}</div>`);
    $('[data-reload]', root)?.addEventListener('click', load);
    return;
  }
  if (!st) return;
  if (!t || t.type !== 'procurement') {
    root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'clipboardCheck', title: 'ไม่พบรอบจัดซื้อ', text: 'เปิดใบสั่งยาจาก Card "รอบจัดซื้อยา" ใน Task Center', action: html`<a class="btn" href="${href('tasks', { type: 'procurement' })}">${icon('arrowLeft')}ไป Task Center</a>` })}</div>`);
    return;
  }
  st.t = t; st.meds = meds; st.sites = sites;
  st.hq = sites.find((s) => s.hq) || sites[0];
  if (!sites.some((s) => s.id === st.site)) st.site = st.hq.id;
  st.ro = t.status !== mt.TASK_OPEN;
  st.byId = new Map(meds.map((m) => [m.id, m]));
  st.v = valuesFromItems(t.items, st.hq.id);
  st.notes = [];
  // Card แบบเดิม: qty เป็นหน่วยสต็อก → แปลงเป็นหน่วยสั่ง (ปัดขึ้น)
  if (!t.orderSheet) {
    let n = 0;
    for (const [medId, row] of Object.entries(st.v)) {
      const x = row[st.hq.id], size = priceOf(st.byId.get(medId)).packSize || 1;
      if (x?.buy && size > 1) { x.buy = Math.ceil(x.buy / size); n++; }
    }
    if (n) { st.notes.push(`จำนวนของ HDQ ${n} รายการ เดิมบันทึกเป็นหน่วยสต็อก แปลงเป็นหน่วยสั่งแล้ว (ปัดขึ้น)${st.ro ? '' : ' — ตรวจแล้วกดบันทึก'}`); if (!st.ro) st.dirty = true; }
  }
  // จำนวนเบิกจาก HDQ ที่บันทึกก่อนเปลี่ยนเป็นหน่วยสั่ง (ไม่มี hqUnit) → แปลงเป็นหน่วยสั่ง (ปัดขึ้น) · ส่งแล้ว = แสดงตามจริง (หน่วยสต็อก)
  if (t.hqUnit !== 'pack' && !st.ro) {
    let n = 0;
    for (const [medId, row] of Object.entries(st.v)) {
      const size = priceOf(st.byId.get(medId)).packSize || 1;
      for (const [sid, x] of Object.entries(row)) if (sid !== st.hq.id && x.hq && size > 1) { x.hq = Math.ceil(x.hq / size); n++; }
    }
    if (n) { st.notes.push(`จำนวนเบิกจาก HDQ ${n} ช่อง เดิมบันทึกเป็นหน่วยสต็อก แปลงเป็นหน่วยสั่งแล้ว (ปัดขึ้น) — ตรวจแล้วกดบันทึก`); st.dirty = true; }
  }
  // รายการจาก Alert ที่ยังไม่มีจำนวน → เติมค่าแนะนำของ HDQ
  if (!st.ro) {
    let n = 0;
    for (const i of t.items || []) {
      if (!i.medId || st.v[i.medId]?.[st.hq.id]?.buy) continue;
      const s = sugOf(st.byId.get(i.medId));
      if (s) { setVal(i.medId, st.hq.id, 'buy', s); n++; }
    }
    if (n) { st.notes.push(`เติมค่าแนะนำจาก Safety Stock ให้ ${n} รายการที่มาจาก Alert — ตรวจแล้วกดบันทึก`); st.dirty = true; }
  }
  st.groups = orderGroups(meds, new Set((t.items || []).map((i) => i.medId)));
  st.types = st.groups.map((g) => g.type);
  renderPage();
}

const priceOf = (m) => (m ? st.t.priceSnap?.[m.id] || m.purchase || {} : {});
/** ค่าแนะนำของ HDQ (หน่วยสั่ง) = (ระดับเป้าหมาย − คงเหลือ) ÷ ขนาดบรรจุ ปัดขึ้น */
const sugOf = (m) => { const q = suggestQty(m); return q ? Math.ceil(q / (priceOf(m).packSize || 1)) : 0; };
const cell = (medId, sid) => st.v[medId]?.[sid] || { buy: 0, hq: 0 };
function setVal(medId, sid, k, n) {
  const row = (st.v[medId] ||= {});
  const x = (row[sid] ||= { buy: 0, hq: 0 });
  x[k] = n;
}
const filled = (medId, sid) => { const c = cell(medId, sid); return !!(c.buy || c.hq); };
const anyFilled = (medId) => st.sites.some((s) => filled(medId, s.id));

function totals() {
  let total = 0;
  for (const g of st.groups) for (const m of g.meds) total += totalBuy(st.v[m.id]) * (priceOf(m).price || 0);
  const vat = Math.round(total * 7) / 100;
  return { total, vat, grand: total + vat };
}
function siteStat(sid) {
  let buy = 0, hq = 0, money = 0;
  for (const g of st.groups) for (const m of g.meds) {
    const c = cell(m.id, sid);
    if (c.buy) { buy++; money += c.buy * (priceOf(m).price || 0); }
    if (c.hq) hq++;
  }
  return { buy, hq, money };
}
function shownGroups() {
  const q = st.q.toLowerCase();
  return st.groups
    .filter((g) => !st.type || g.type === st.type)
    .map((g) => ({ type: g.type, meds: g.meds.filter((m) => (!q || (m.name || '').toLowerCase().includes(q) || (priceOf(m).orderName || '').toLowerCase().includes(q)) && (!st.only || (st.view === 'site' ? filled(m.id, st.site) : anyFilled(m.id)))) }))
    .filter((g) => g.meds.length);
}
const packText = (m) => { const p = priceOf(m); return `${p.packUnit || m.unit || '-'} 1x${p.packSize || 1}`; };
const packUnit = (m) => priceOf(m).packUnit || m.unit || '';
/** หน่วยของช่องเบิก: Card ใหม่ = หน่วยสั่ง · Card ที่ส่งไปก่อนเปลี่ยน (ไม่มี hqUnit) = หน่วยสต็อก */
const hqPack = () => st.t.hqUnit === 'pack' || !st.ro;
const hqUnitOf = (m) => (hqPack() ? packUnit(m) : m.unit || '');
/** จำนวนเบิก → หน่วยสต็อก (ใช้เทียบกับคงเหลือ HDQ) */
const hqToStock = (m, n) => (Number(n) || 0) * (hqPack() ? priceOf(m).packSize || 1 : 1);

/* ---------------- render ---------------- */
function renderPage() {
  const t = st.t;
  const state = t.status === 'completed' ? ['ok', `ปิดงานแล้ว ${dateShort(t.closedAt)}`] : t.status === mt.TASK_SENT ? ['info', `ส่งฝ่ายจัดซื้อแล้ว ${dateShort(t.sentAt)}`] : ['turq', t.updatedAt ? `ร่าง · บันทึกล่าสุด ${dateShort(t.updatedAt)} ${time(t.updatedAt)}` : 'ร่าง · ยังไม่บันทึก'];
  const noPrice = st.groups.reduce((s, g) => s + g.meds.filter((m) => priceOf(m).price == null).length, 0);
  root.innerHTML = String(html`
    <div class="page po">
      <div class="card po-head">
        <div class="po-title">
          <a class="ps-back" href="${href('tasks', { type: 'procurement', id: t.id })}">${icon('arrowLeft', 'sm')}Task Center · Procurement</a>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>ใบสั่งยา · รอบจัดซื้อ ${thMonth(t.period)}</h1><span class="pill ${state[0]}" data-state>${state[1]}</span></div>
        </div>
        <div class="po-sum" aria-live="polite">
          <div><span>Total</span><b data-total></b></div>
          <div><span>VAT 7%</span><b data-vat style="font-weight:500"></b></div>
          <div class="g"><span>Grand Total</span><b data-grand></b></div>
        </div>
        <div class="po-act">
          ${st.ro ? '' : html`<button type="button" class="btn" data-save>${icon('check')}บันทึก</button>`}
          <button type="button" class="btn" data-export>${icon('download')}Export Excel</button>
          ${st.ro ? '' : html`<button type="button" class="btn primary" data-send>${icon('arrowUp')}ส่งให้ฝ่ายจัดซื้อ…</button>`}
          ${t.status === mt.TASK_SENT ? html`<a class="btn primary" href="${href('procurement-receive', { id: t.id })}">${icon('download')}รับยาเข้า</a><a class="btn primary" href="${href('procurement-distribute', { id: t.id })}">${icon('upload')}จ่ายให้ site</a>` : ''}
        </div>
      </div>
      ${st.notes.map((n) => html`<div class="ps-note warn" role="status">${icon('info')}<span>${n}</span></div>`)}
      ${st.ro ? html`<div class="ps-note" role="status">${icon('lock')}<span>Card นี้${t.status === 'completed' ? 'ปิดงานแล้ว' : 'ส่งฝ่ายจัดซื้อแล้ว'} ใบสั่งยาแก้ไม่ได้ · Export Excel ได้</span></div>` : ''}
      ${noPrice ? html`<div class="ps-note" role="status">${icon('info')}<span>ยังไม่มีราคา ${noPrice} รายการ — ยอดเงินของรายการนั้นเป็น 0${session.staff.isAdmin ? html` · <a href="${href('procurement-settings', { f: 'noprice' })}">ตั้งราคา</a>` : ''}</span></div>` : ''}
      <div class="po-tools">
        <div class="seg" role="group" aria-label="มุมมอง" data-views>
          <button type="button" data-view="site" class="${st.view === 'site' ? 'on' : ''}" aria-pressed="${st.view === 'site'}">กรอกทีละ site</button>
          <button type="button" data-view="matrix" class="${st.view === 'matrix' ? 'on' : ''}" aria-pressed="${st.view === 'matrix'}">ตารางรวมทุก site</button>
        </div>
        <label class="search">${icon('search')}<input type="text" placeholder="ค้นหายา" aria-label="ค้นหายา" value="${st.q}" data-page-search></label>
        <select class="input" style="width:auto;max-width:240px" aria-label="ประเภทยา" data-type>
          <option value="">ทุกประเภท</option>
          ${st.types.map((x) => html`<option${x === st.type ? ' selected' : ''}>${x}</option>`)}
        </select>
        <label class="po-only"><input type="checkbox" data-only${st.only ? ' checked' : ''}>เฉพาะที่กรอกแล้ว</label>
        <span class="po-legend"><span><i></i>ซื้อ (หน่วยสั่ง)</span><span><i class="wd"></i>เบิกจาก HDQ (หน่วยสั่ง · ตัดสต็อก × ขนาดบรรจุ · ไม่นับยอดเงิน)</span></span>
      </div>
      <div data-body></div>
    </div>`);
  $('[data-views]', root).addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (!b || b.dataset.view === st.view) return; st.view = b.dataset.view; sync(); renderPage(); });
  const q = $('[data-page-search]', root);
  q.addEventListener('input', () => { st.q = q.value.trim(); renderBody(); });
  $('[data-type]', root).onchange = (e) => { st.type = e.target.value; renderBody(); };
  $('[data-only]', root).onchange = (e) => { st.only = e.target.checked; renderBody(); };
  $('[data-save]', root)?.addEventListener('click', () => save());
  $('[data-send]', root)?.addEventListener('click', send);
  $('[data-export]', root).onclick = doExport;
  bindBody();
  renderBody();
}
function sync() { setParams({ id: st.id, view: st.view === 'site' ? '' : 'matrix', site: st.site === st.hq.id ? '' : st.site }); }

function paintTotals() {
  const x = totals();
  $('[data-total]', root).textContent = baht(x.total);
  $('[data-vat]', root).textContent = baht(x.vat);
  $('[data-grand]', root).textContent = baht(x.grand);
}

function renderBody() {
  paintTotals();
  const box = $('[data-body]', root);
  if (st.view === 'site') renderSiteView(box); else renderMatrix(box);
}

const qInput = (medId, sid, k, val, label, extra = '') => st.ro
  ? html`<span class="po-ro${k === 'hq' ? ' wd' : ''}">${val ? num(val) : '–'}</span>`
  : html`<input class="po-q${k === 'hq' ? ' wd' : ''}" type="text" inputmode="numeric" autocomplete="off" value="${nz(val)}" aria-label="${label}" data-m="${medId}" data-s="${sid}" data-k="${k}"${raw(extra)}>`;

/* ----- กรอกทีละ site ----- */
function renderSiteView(box) {
  const site = st.sites.find((s) => s.id === st.site), isHq = !!site.hq;
  const ss = siteStat(site.id);
  const groups = shownGroups();
  const sugN = isHq && !st.ro ? st.groups.flatMap((g) => g.meds).filter((m) => !cell(m.id, site.id).buy && sugOf(m) && (medStatus(m).low || medStatus(m).out)).length : 0;
  box.innerHTML = String(html`
    <div class="po-site">
      <nav class="card po-nav" aria-label="เลือก site">
        <span class="small muted" style="padding:4px 10px">Site (${st.sites.length})</span>
        ${st.sites.map((s) => { const n = siteStat(s.id); const c = n.buy + n.hq; return html`<button type="button" class="${s.id === st.site ? 'on' : ''}" aria-current="${s.id === st.site ? 'true' : 'false'}" data-site="${s.id}"><span>${s.name}</span><span class="small muted" data-badge="${s.id}">${c || '–'}</span></button>`; })}
        <span class="small muted" style="padding:8px 10px 4px;border-top:1px solid var(--line);margin-top:6px">ตัวเลข = รายการที่กรอกแล้ว</span>
      </nav>
      <section class="card po-list" aria-label="รายการยาของ ${site.name}">
        <div class="po-sh">
          <h2>${site.name}</h2>
          <span class="small" data-sitesum>${siteSum(site, ss)}</span>
          ${sugN ? html`<button type="button" class="btn sm" style="margin-left:auto" data-fillsug>${icon('plus', 'sm')}เติมค่าแนะนำ ยาที่ถึงจุดสั่งซื้อ (${sugN})</button>` : ''}
        </div>
        ${groups.length ? groups.map((g) => html`
          <div class="po-cat">${g.type}</div>
          ${g.meds.map((m) => {
            const p = priceOf(m), c = cell(m.id, site.id), sug = isHq ? sugOf(m) : 0;
            const hqm = st.byId.get(m.id);
            return html`<div class="po-row${c.buy || c.hq ? ' on' : ''}" data-row="${m.id}">
              <div class="po-name"><b>${m.name}${m.active ? '' : html` <span class="pill">Inactive</span>`}</b>
                <span class="small muted">${packText(m)} · ${p.price != null ? `฿${num(p.price)}/${p.packUnit || m.unit || ''}` : 'ยังไม่มีราคา'} · ${isHq ? 'คงเหลือ' : 'HDQ คงเหลือ'} ${num(hqm?.qty)} ${m.unit || ''}${sug ? ` · แนะนำ ${sug} ${p.packUnit || ''}` : ''}</span></div>
              <label class="po-f">ซื้อ ${qInput(m.id, site.id, 'buy', c.buy, `จำนวนซื้อ ${m.name} (${p.packUnit || m.unit || ''})`)}<span class="u">${p.packUnit || m.unit || ''}</span></label>
              ${isHq ? '' : html`<label class="po-f wd">เบิกจาก HDQ ${qInput(m.id, site.id, 'hq', c.hq, `เบิกจาก HDQ ${m.name} (${hqUnitOf(m)})`)}<span class="u">${hqUnitOf(m)}</span></label>`}
              <span class="po-money" data-money="${m.id}">${c.buy && p.price ? baht(c.buy * p.price) : '–'}</span>
            </div>`;
          })}`) : html`<div style="padding:24px">${emptyState({ ic: 'pill', title: st.q || st.only || st.type ? 'ไม่พบรายการตามตัวกรอง' : 'ยังไม่มียาในคลัง', cls: 'sm' })}</div>`}
      </section>
    </div>`);
}
const siteSum = (site, ss) => `ซื้อ ${ss.buy} รายการ${site.hq ? '' : ` · เบิกจาก HDQ ${ss.hq} รายการ`} · ${baht(ss.money)}`;

/* ----- ตารางรวม ----- */
function renderMatrix(box) {
  const groups = shownGroups();
  if (!groups.length) { box.innerHTML = String(html`<div class="card" style="padding:24px">${emptyState({ ic: 'pill', title: 'ไม่พบรายการตามตัวกรอง', cls: 'sm' })}</div>`); return; }
  let r = 0;
  box.innerHTML = String(html`
    <div class="card po-mx-wrap">
      <table class="po-mx">
        <thead><tr><th scope="col" class="nm">ยา</th><th scope="col" class="stk">คงเหลือ HDQ</th>${st.sites.map((s) => html`<th scope="col">${s.name}</th>`)}<th scope="col">รวมซื้อ</th><th scope="col">ราคา</th><th scope="col">ยอดเงิน</th></tr></thead>
        <tbody>${groups.map((g) => html`
          <tr class="cat"><th scope="rowgroup" colspan="${st.sites.length + 5}"><span>${g.type}</span></th></tr>
          ${g.meds.map((m) => {
            const p = priceOf(m), row = r++;
            const tb = totalBuy(st.v[m.id]);
            return html`<tr data-row="${m.id}">
              <th scope="row" class="nm"><span>${m.name}</span><span class="small muted">${packText(m)}</span></th>
              <td class="stk" data-stock="${m.id}">${stockCell(m)}</td>
              ${st.sites.map((s, k) => { const c = cell(m.id, s.id); return html`<td><div class="po-cell">
                ${qInput(m.id, s.id, 'buy', c.buy, `ซื้อ ${m.name} · ${s.name}`, ` data-r="${row}" data-c="${k * 2}"`)}
                ${s.hq ? '' : qInput(m.id, s.id, 'hq', c.hq, `เบิกจาก HDQ ${m.name} · ${s.name}`, ` data-r="${row}" data-c="${k * 2 + 1}" placeholder="เบิก"`)}
              </div></td>`; })}
              <td class="r b" data-tb="${m.id}">${tb || '–'}</td>
              <td class="r muted">${p.price != null ? num(p.price) : '–'}</td>
              <td class="r" data-money="${m.id}">${tb && p.price ? baht(tb * p.price) : '–'}</td>
            </tr>`;
          })}`)}</tbody>
        <tfoot><tr><th scope="row" class="nm">รวมต่อ site</th><td class="stk"></td>${st.sites.map((s) => html`<td data-foot="${s.id}">${footCell(s)}</td>`)}<td></td><td></td><td class="r b" data-ftotal>${baht(totals().total)}</td></tr></tfoot>
      </table>
    </div>
    <p class="small muted">ช่องขาว = ซื้อ (หน่วยสั่ง) · ช่องชมพู = เบิกจาก HDQ (หน่วยสั่ง ตัดสต็อก × ขนาดบรรจุ · ไม่นับยอดเงิน · HDQ ไม่มีช่องเบิก) · Enter เลื่อนลง · Tab เลื่อนขวา</p>`);
}
/** คงเหลือ HDQ (หน่วยสต็อก) + รวมเบิกของทุก site (แปลงเป็นหน่วยสต็อก) · เบิกเกินคงเหลือ = แดง */
function stockCell(m) {
  const qty = Number(st.byId.get(m.id)?.qty) || 0;
  const wd = st.sites.reduce((sum, s) => sum + (s.hq ? 0 : hqToStock(m, cell(m.id, s.id).hq)), 0);
  return html`<b class="${wd > qty ? 'over' : ''}">${num(qty)}</b><span class="small muted">${m.unit || ''}</span>${wd ? html`<span class="wd${wd > qty ? ' over' : ''}">${wd > qty ? `เบิก ${num(wd)} เกินคงเหลือ` : `เบิกรวม ${num(wd)}`}</span>` : ''}`;
}
function footCell(s) {
  const n = siteStat(s.id);
  return html`<b>${n.money ? baht(n.money) : '–'}</b><span>ซื้อ ${n.buy} รายการ</span>${s.hq ? '' : html`<span class="wd">${n.hq ? `เบิก ${n.hq} รายการ` : 'ไม่มีเบิก'}</span>`}`;
}

/* ----- events (ผูกครั้งเดียวที่ data-body) ----- */
function bindBody() {
  const box = $('[data-body]', root);
  box.addEventListener('click', (e) => {
    const s = e.target.closest('[data-site]');
    if (s) { st.site = s.dataset.site; sync(); renderBody(); $(`[data-site="${st.site}"]`, box)?.focus(); return; }
    if (e.target.closest('[data-fillsug]')) {
      let n = 0;
      for (const m of st.groups.flatMap((g) => g.meds)) {
        if (cell(m.id, st.hq.id).buy || !(medStatus(m).low || medStatus(m).out)) continue;
        const v = sugOf(m); if (v) { setVal(m.id, st.hq.id, 'buy', v); n++; }
      }
      markDirty(); renderBody();
      toast('เติมค่าแนะนำแล้ว', `${n} รายการ · ตรวจแล้วกดบันทึก`);
    }
  });
  box.addEventListener('input', (e) => {
    const inp = e.target.closest('.po-q'); if (!inp) return;
    const clean = inp.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    if (clean !== inp.value) inp.value = clean;
    const { m, s, k } = inp.dataset;
    setVal(m, s, k, Number(clean) || 0);
    markDirty();
    paintRow(m);
  });
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const inp = e.target.closest('.po-q'); if (!inp) return;
    e.preventDefault();
    const dir = e.shiftKey ? -1 : 1;
    if (inp.dataset.r != null) {
      $(`.po-q[data-r="${+inp.dataset.r + dir}"][data-c="${inp.dataset.c}"]`, box)?.select();
    } else {
      const all = $$(`.po-q[data-k="${inp.dataset.k}"]`, box);
      all[all.indexOf(inp) + dir]?.select();
    }
  });
}
function markDirty() {
  st.dirty = true;
  const s = $('[data-state]', root);
  if (s) { s.className = 'pill warn'; s.textContent = 'มีการแก้ไขที่ยังไม่บันทึก'; }
}
/** อัปเดตยอดของแถว / site / รวม โดยไม่วาดใหม่ (ไม่เสีย focus) */
function paintRow(medId) {
  const m = st.byId.get(medId), p = priceOf(m);
  paintTotals();
  if (st.view === 'site') {
    const c = cell(medId, st.site);
    const mo = $(`[data-money="${medId}"]`, root); if (mo) mo.textContent = c.buy && p.price ? baht(c.buy * p.price) : '–';
    $(`[data-row="${medId}"]`, root)?.classList.toggle('on', !!(c.buy || c.hq));
    const site = st.sites.find((s) => s.id === st.site);
    $('[data-sitesum]', root).textContent = siteSum(site, siteStat(site.id));
    const n = siteStat(st.site); $(`[data-badge="${st.site}"]`, root).textContent = n.buy + n.hq || '–';
  } else {
    const tb = totalBuy(st.v[medId]);
    $(`[data-tb="${medId}"]`, root).textContent = tb || '–';
    const sk = $(`[data-stock="${medId}"]`, root); if (sk) sk.innerHTML = String(stockCell(m));
    $(`[data-money="${medId}"]`, root).textContent = tb && p.price ? baht(tb * p.price) : '–';
    for (const s of st.sites) { const f = $(`[data-foot="${s.id}"]`, root); if (f) f.innerHTML = String(footCell(s)); }
    $('[data-ftotal]', root).textContent = baht(totals().total);
  }
}

/* ---------------- บันทึก / Export ---------------- */
async function save({ quiet = false } = {}) {
  const btn = $('[data-save]', root);
  busy(btn, true, 'กำลังบันทึก');
  try {
    await mt.saveOrderSheet(st.t.id, valuesToSave(st.v, st.hq.id), session.staff);
    st.dirty = false;
    if (!quiet) toast('บันทึกใบสั่งยาแล้ว', `ซื้อ/เบิก ${Object.keys(st.v).filter(anyFilled).length} รายการ`);
    await load();
    return true;
  } catch (e) {
    console.error(e); busy(btn, false);
    toast('บันทึกไม่สำเร็จ', e.code === 'closed' ? 'Card นี้ปิดงาน/ส่งไปแล้ว — รีเฟรชหน้า' : api.errorText(e), 'err');
    return false;
  }
}

/** ส่งให้ฝ่ายจัดซื้อ: บันทึกก่อน (ถ้ามีแก้) → ยืนยัน → Card เป็น "ส่งแล้ว" (ไม่แตะสต็อก) */
async function send() {
  const meds = st.groups.flatMap((g) => g.meds);
  const hqN = meds.filter((m) => cell(m.id, st.hq.id).buy).length;
  const others = st.sites.filter((s) => !s.hq && meds.some((m) => filled(m.id, s.id)));
  const wdN = meds.filter((m) => st.sites.some((s) => !s.hq && cell(m.id, s.id).hq)).length;
  if (!hqN && !others.length) { toast('ใบสั่งยายังว่าง', 'กรอกจำนวนอย่างน้อย 1 รายการก่อนส่ง', 'warn'); return; }
  const noPrice = meds.filter((m) => totalBuy(st.v[m.id]) && priceOf(m).price == null).length;
  const x = totals();
  const ok = await confirmDialog({
    title: 'ส่งใบสั่งยาให้ฝ่ายจัดซื้อ?',
    message: `HDQ ซื้อ ${hqN} รายการ · site อื่น ${others.length} site${wdN ? ` · เบิกจาก HDQ ${wdN} รายการ` : ''} · Grand Total ${baht(x.grand)}${noPrice ? ` · ยังไม่มีราคา ${noPrice} รายการ` : ''}\n\nหลังส่งแก้ใบสั่งยาไม่ได้ (Export Excel ได้) · ยังไม่ตัด/รับสต็อก — ทำตอน "รับยาเข้า" และ "จ่ายให้ site"${st.dirty ? '\nจะบันทึกจำนวนที่แก้ไว้ก่อนส่ง' : ''}`,
    okText: 'ยืนยัน ส่งแล้ว',
  });
  if (!ok) return;
  if (st.dirty && !(await save({ quiet: true }))) return;
  const btn = $('[data-send]', root);
  busy(btn, true, 'กำลังส่ง');
  try {
    const r = await mt.sendProcurement(st.t.id, null, session.staff);
    toast(r.done ? 'ส่งแล้ว · ปิดงาน' : 'ส่งให้ฝ่ายจัดซื้อแล้ว', r.done ? 'ไม่มียาต้องรับเข้าหรือส่ง site' : 'ต่อไป: รับยาเข้า และ จ่ายให้ site');
    await load();
  } catch (e) {
    console.error(e); busy(btn, false);
    toast('ส่งไม่สำเร็จ', e.code === 'need-sheet' || e.code === 'closed' ? e.message : api.errorText(e), 'err', 7000);
  }
}
async function doExport() {
  const btn = $('[data-export]', root);
  busy(btn, true, 'กำลังสร้างไฟล์');
  try {
    const model = orderSheetModel({ sites: st.sites, groups: st.groups, v: st.v, priceOf });
    await exportOrderSheet({ period: st.t.period, sites: st.sites, model });
    if (st.dirty) toast('Export แล้ว (รวมจำนวนที่ยังไม่บันทึก)', 'อย่าลืมกดบันทึก', 'warn');
  } catch (e) { console.error(e); toast('Export ไม่สำเร็จ', e.message, 'err'); }
  busy(btn, false);
}
