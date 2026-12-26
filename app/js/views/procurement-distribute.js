// หน้า "จ่ายให้ site" ของรอบจัดซื้อที่ส่งแล้ว — #/procurement-distribute?id=procurement_YYYY-MM&site=<siteId>
// ทุก site ในหน้าเดียว จัดกลุ่มตาม site · ส่งบางส่วนได้ · แถวที่ส่งครบแล้วล็อก
//   ยาที่ซื้อ (ส่งต่อ) : ติ๊กว่าส่งแล้ว ไม่แตะสต็อก
//   เบิกจาก HDQ        : ตัดสต็อก "Distribute to Other site" · Lot ตั้งต้น FEFO เปลี่ยนเป็น Lot เดียวได้
//                        Lot ที่ยังไม่หมดอายุไม่พอ → ใช้ Lot ที่ระบบบันทึกว่าหมดอายุ แล้วจึงติดลบ (เบิกได้ แต่เตือน)
// การแบ่ง Lot คิดต่อเนื่องทุกแถวที่ติ๊ก (ยาเดียวกันหลาย site ไม่นับสต็อกซ้ำ) แล้วส่ง Lot ที่คิดได้ไปตัดจริง
import { html, icon, $, emptyState, skelLines, toast, busy, confirmDialog } from '../core/ui.js';
import { session } from '../core/session.js';
import { href, setParams } from '../core/router.js';
import { num, dateShort, dateMedium, time, toDate } from '../core/format.js';
import { daysTo } from '../core/clinical.js';
import { EXPIRY_WARN_DAYS } from '../config.js';
import { isExpiredLot } from '../core/lots.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';
import { orderGroups } from '../core/procure-excel.js';
import { setActiveNav } from './shell.js';
import { openCloseWithRemark, remainingHtml } from './proc-close.js';

const thMonth = (period) => { const [y, m] = String(period).split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month: 'short', year: 'numeric' }); };
let root, st;

export default {
  async mount(el, params) {
    root = el;
    setActiveNav('tasks');
    st = { id: params.id || '', site: params.site || '', showDone: false, sel: {} };
    root.innerHTML = String(html`<div class="page po"><div class="card" style="padding:20px">${skelLines(3, 22)}</div><div class="card" style="padding:20px">${skelLines(6, 30)}</div></div>`);
    await load();
  },
  unmount() { st = null; },
};

async function load() {
  let t, meds;
  try {
    [t, meds] = await Promise.all([st.id ? mt.getTask(st.id) : null, api.listMedicines({ refresh: true })]);
  } catch (e) {
    console.error(e);
    if (st) root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'wifiOff', title: 'โหลดข้อมูลไม่สำเร็จ', err: true, action: html`<button class="btn" type="button" data-reload>${icon('refresh')}ลองอีกครั้ง</button>` })}</div>`);
    $('[data-reload]', root)?.addEventListener('click', load);
    return;
  }
  if (!st) return;
  if (!t || t.type !== 'procurement' || !t.sitesSnap) {
    root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'clipboardCheck', title: t ? 'ใบสั่งยานี้ยังไม่ได้ส่งให้ฝ่ายจัดซื้อ' : 'ไม่พบรอบจัดซื้อ', text: 'จ่ายให้ site ได้หลังกด "ส่งให้ฝ่ายจัดซื้อ" ในหน้าใบสั่งยา', action: t ? html`<a class="btn" href="${href('procurement', { id: t.id })}">${icon('list')}เปิดใบสั่งยา</a>` : html`<a class="btn" href="${href('tasks', { type: 'procurement' })}">${icon('arrowLeft')}ไป Task Center</a>` })}</div>`);
    return;
  }
  st.t = t; st.byId = new Map(meds.map((m) => [m.id, m]));
  st.open = t.status === mt.TASK_SENT;
  const { dist } = mt.procTargets(t);
  const sent = t.distributed || {};
  st.sites = t.sitesSnap.filter((s) => !s.hq && dist[s.id]);
  if (st.site && !st.sites.some((s) => s.id === st.site)) st.site = '';
  // ลำดับยาตามใบสั่งยา
  const ids = new Set(Object.values(dist).flatMap((x) => Object.keys(x)));
  const order = orderGroups(meds.filter((m) => ids.has(m.id)), ids).flatMap((g) => g.meds.map((m) => m.id));
  // แถว: 1 แถวต่อ site × ยา × ชนิด (buy = ซื้อส่งต่อ · hq = เบิกจาก HDQ)
  const old = st.sel;
  st.sel = {};
  st.rows = [];
  for (const s of st.sites) {
    for (const medId of order) {
      const need = dist[s.id][medId]; if (!need) continue;
      const got = sent[s.id]?.[medId] || {};
      for (const kind of ['buy', 'hq']) {
        if (!(need[kind] > 0)) continue;
        const left = Math.max(0, need[kind] - (Number(got[kind]) || 0));
        const key = `${s.id}|${medId}|${kind}`;
        st.rows.push({ key, site: s, medId, kind, need: need[kind], done: need[kind] - left, left });
        if (left && old[key] && !old[key].saved) st.sel[key] = old[key];
        else if (left) st.sel[key] = { on: false, qty: String(left), lot: '' };
      }
    }
  }
  render();
}

const M = (id) => st.byId.get(id);
const P = (id) => st.t.priceSnap?.[id] || M(id)?.purchase || {};
/** จำนวนเบิก (หน่วยสต็อก) → " (= 3 แผง)" เมื่อใบสั่งเบิกเป็นหน่วยสั่งและขนาดบรรจุ > 1 */
const packEq = (id, n) => { const p = P(id), size = p.packSize || 1; return st.t.hqUnit === 'pack' && size > 1 && p.packUnit ? ` (= ${num(n / size)} ${p.packUnit})` : ''; };
const byExp = (a, b) => String(a.expiry || '9999').localeCompare(String(b.expiry || '9999'));
/** Lot ที่จ่ายได้ (มีของ ไม่หมดอายุ) เรียงหมดอายุก่อน */
const freshLots = (m) => (m?.lots || []).filter((l) => l.qty > 0 && !isExpiredLot(l)).sort(byExp);
/** Lot ที่มีของแต่ระบบบันทึกว่าหมดอายุแล้ว — ใช้เมื่อ Lot ที่ยังไม่หมดอายุไม่พอ */
const oldLots = (m) => (m?.lots || []).filter((l) => l.qty > 0 && isExpiredLot(l)).sort(byExp);

/**
 * คิด Lot ของแถวเบิก HDQ ที่ติ๊กทั้งหมด (เรียงตามหน้าจอ) → { [key]: { take: [{ lotId, lotNo, expiry, qty, expired?, short? }], err, warn: [], before, after } }
 * FEFO: Lot ที่ยังไม่หมดอายุก่อน → Lot ที่ระบบบันทึกว่าหมดอายุ (เตือนให้ตรวจของจริง) → ยังไม่พอ = ติดลบ (lotId '' · เตือน)
 */
function allocate() {
  const work = new Map(); // medId → { fresh, old } (สำเนา)
  const out = {};
  const sum = (ls) => ls.reduce((a, l) => a + l.qty, 0);
  const pick = (l, qty, extra = {}) => ({ lotId: l.id, lotNo: l.lotNo, expiry: l.expiry, qty, ...extra });
  for (const r of st.rows) {
    if (r.kind !== 'hq' || !r.left) continue;
    const s = st.sel[r.key];
    if (!s?.on) continue;
    const m = M(r.medId);
    if (!work.has(r.medId)) work.set(r.medId, { fresh: freshLots(m).map((l) => ({ ...l })), old: oldLots(m).map((l) => ({ ...l })) });
    const { fresh, old } = work.get(r.medId);
    const before = sum(fresh) + sum(old);
    const q = Number(s.qty);
    const res = { take: [], err: '', warn: [], before, after: before };
    if (!(Number.isInteger(q) && q > 0)) res.err = 'จำนวนไม่ถูกต้อง';
    else if (s.lot) {
      const lot = fresh.find((l) => l.id === s.lot);
      if (!lot || lot.qty < q) res.err = `Lot ${lot?.lotNo || '-'} เหลือ ${num(lot?.qty || 0)} ไม่พอ — เลือก FEFO อัตโนมัติเพื่อเบิกจากหลาย Lot`;
      else { lot.qty -= q; res.take.push(pick(lot, q)); }
    } else if (!(m?.lots || []).length) res.err = 'ยานี้ยังไม่มี Lot ในระบบ — รับยาเข้าหรือเพิ่ม Lot ที่คลังยาก่อน';
    else {
      let need = q;
      for (const [ls, expired] of [[fresh, false], [old, true]]) {
        for (const l of ls) { if (!need) break; const x = Math.min(l.qty, need); if (!x) continue; l.qty -= x; need -= x; res.take.push(pick(l, x, expired ? { expired: true } : {})); }
      }
      if (need) res.take.push({ lotId: '', lotNo: '', expiry: '', qty: need, short: true });
      const ex = res.take.filter((x) => x.expired);
      if (ex.length) res.warn.push(`ใช้ Lot ที่ระบบบันทึกว่าหมดอายุแล้ว (${ex.map(exp).join(', ')}) — ตรวจของจริงว่ายังไม่หมดอายุ`);
      if (need) res.warn.push(`สต็อกในระบบไม่พอ ขาด ${num(need)} ${m?.unit || ''} — คงเหลือจะติดลบ ให้รับยาเข้า/ปรับยอดภายหลัง`);
    }
    // ใกล้หมดอายุ (ภายใน EXPIRY_WARN_DAYS วัน) — ใช้ได้ แต่เตือนพร้อมวันหมดอายุของ Lot
    const near = res.take.filter((x) => !x.expired && !x.short && x.expiry && daysTo(x.expiry + 'T00:00') <= EXPIRY_WARN_DAYS);
    if (near.length) res.warn.unshift(`ใกล้หมดอายุ: ${near.map((x) => `${exp(x)} (อีก ${daysTo(x.expiry + 'T00:00')} วัน)`).join(', ')}`);
    res.after = sum(fresh) + sum(old) - (res.take.find((x) => x.short)?.qty || 0);
    out[r.key] = res;
  }
  return out;
}
const exp = (x) => `Lot ${x.lotNo || '-'} หมดอายุ ${dateMedium(x.expiry + 'T00:00')}`;
const takeText = (a) => a.take.map((x) => (x.short ? `ติดลบ ×${num(x.qty)}` : `Lot ${x.lotNo || '-'}${x.expired ? ' (หมดอายุ)' : ''} ×${num(x.qty)}`)).join(' + ');

function siteDone(s) { return st.rows.filter((r) => r.site.id === s.id).every((r) => !r.left); }

function render() {
  const t = st.t, pr = mt.procProgress(t);
  const shown = st.sites.filter((s) => !st.site || s.id === st.site);
  root.innerHTML = String(html`
    <div class="page po">
      <div class="card po-head">
        <div class="po-title">
          <a class="ps-back" href="${href('tasks', { type: 'procurement', id: t.id })}">${icon('arrowLeft', 'sm')}Task Center · Procurement</a>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>จ่ายให้ site · รอบจัดซื้อ ${thMonth(t.period)}</h1>
            <span class="pill ${t.status === 'completed' ? 'ok' : 'info'}">${t.status === 'completed' ? 'ปิดงานแล้ว' : `ส่งฝ่ายจัดซื้อ ${dateShort(t.sentAt)}`}</span></div>
          <span class="small muted">ยาที่ซื้อ = ส่งต่อ ไม่แตะสต็อก · เบิกจาก HDQ = ตัดสต็อกตอนยืนยัน · ส่วนซื้อของ HDQ รับเข้าที่ <a href="${href('procurement-receive', { id: t.id })}">รับยาเข้า</a></span>
        </div>
        <div class="po-sum">
          <div><span>ส่งครบแล้ว</span><b>${pr.sites.done}/${pr.sites.total} site</b></div>
          <div><span>รับยาเข้า</span><b style="font-weight:500">${pr.recv.done}/${pr.recv.total} รายการ</b></div>
        </div>
        <div class="po-act"><a class="btn" href="${href('procurement', { id: t.id })}">${icon('list')}ดูใบสั่งยา</a>${st.open ? html`<button type="button" class="btn ghost" data-closeremark>${icon('edit')}Completed with Remark…</button>` : ''}</div>
      </div>
      ${st.open ? '' : html`<div class="ps-note" role="status">${icon('lock')}<span>Card นี้ปิดงานแล้ว · ดูประวัติการส่งได้ด้านล่าง</span></div>`}
      ${t.closedWithRemark ? html`<div class="pc-done card">${icon('alertCircle', 'sm')}<div><b>Completed with Remark</b> · ${t.closeRemark || '-'} · ${t.closedBy || '-'} ${dateShort(t.closedAt)}${remainingHtml(t, t.closeRemaining || { recv: [], dist: [] }, (id) => st.byId.get(id))}</div></div>` : ''}
      ${st.sites.length ? html`
        <div class="po-tools">
          <div style="display:flex;gap:8px;flex-wrap:wrap" role="group" aria-label="เลือก site" data-chips>
            <button type="button" class="fchip${st.site ? '' : ' on'}" aria-pressed="${!st.site}" data-site="">ทุก site <b>${st.sites.length}</b></button>
            ${st.sites.map((s) => html`<button type="button" class="fchip${st.site === s.id ? ' on' : ''}" aria-pressed="${st.site === s.id}" data-site="${s.id}">${siteDone(s) ? icon('check', 'sm') : ''}${s.name}</button>`)}
          </div>
          ${st.open ? html`<label class="po-only" style="margin-left:auto"><input type="checkbox" data-allsites>เลือกทั้งหมด (ที่ยังไม่ส่ง)</label>` : ''}
          <span class="po-legend"><span><i></i>ยาที่ซื้อ (ส่งต่อ)</span><span><i class="wd"></i>เบิกจาก HDQ (ตัดสต็อก)</span></span>
        </div>
        ${shown.map((s) => siteHtml(s))}` : html`<div class="card" style="padding:24px">${emptyState({ ic: 'pill', title: 'ไม่มีของต้องส่งให้ site ในรอบนี้', cls: 'sm' })}</div>`}
      ${logHtml()}
      ${st.open && st.rows.some((r) => r.left) ? html`<div class="savebar" data-bar><span data-barmsg></span><span style="flex:1"></span><button type="button" class="btn primary" data-confirm>${icon('check')}ยืนยันจ่ายให้ site</button></div>` : ''}
    </div>`);
  bind();
  paint();
}

function siteHtml(s) {
  const rows = st.rows.filter((r) => r.site.id === s.id);
  const left = rows.filter((r) => r.left), done = rows.filter((r) => !r.left);
  const buy = left.filter((r) => r.kind === 'buy'), hq = left.filter((r) => r.kind === 'hq');
  return html`<section class="card po-list" aria-labelledby="ds-${s.id}">
    <div class="po-sh"><h2 id="ds-${s.id}">${s.name}</h2>
      <span class="small">${left.length ? `ค้างส่ง ${left.length} รายการ` : 'ส่งครบแล้ว'}${done.length && left.length ? ` · ส่งแล้ว ${done.length}` : ''}</span>
      ${left.length && st.open ? html`<label class="po-only" style="margin-left:auto;color:inherit"><input type="checkbox" data-allsite="${s.id}">เลือกทั้ง site</label>` : ''}</div>
    ${buy.length ? html`<div class="po-cat">ยาที่ซื้อ (ส่งต่อ · ไม่ตัดสต็อก)</div>${buy.map(rowHtml)}` : ''}
    ${hq.length ? html`<div class="po-cat wd">เบิกจาก HDQ (ตัดสต็อก)</div>${hq.map(rowHtml)}` : ''}
    ${done.length ? html`<div class="po-cat">ส่งแล้ว</div>${done.map((r) => { const m = M(r.medId); const u = r.kind === 'buy' ? P(r.medId).packUnit || m?.unit : m?.unit; return html`<div class="po-row"><div class="po-name"><b>${m?.name || r.medId}</b><span class="small muted">${r.kind === 'buy' ? 'ซื้อ ส่งต่อ' : 'เบิกจาก HDQ'} ${num(r.need)} ${u || ''}</span></div><span class="pill ok">${icon('check', 'sm')}ส่งแล้ว</span></div>`; })}` : ''}
  </section>`;
}

function rowHtml(r) {
  const m = M(r.medId), s = st.sel[r.key], wd = r.kind === 'hq';
  const u = wd ? m?.unit || '' : P(r.medId).packUnit || m?.unit || '';
  const lots = wd ? freshLots(m) : [];
  return html`<div class="po-row ds${s.on ? ' on' : ''}${wd ? ' wdrow' : ''}" data-key="${r.key}">
    ${st.open ? html`<label class="rc-pick"><input type="checkbox" data-on${s.on ? ' checked' : ''} aria-label="ส่ง ${m?.name} ให้ ${r.site.name}"></label>` : ''}
    <div class="po-name"><b>${m?.name || r.medId}</b>
      <span class="small muted">${wd ? 'เบิกจาก HDQ' : 'ซื้อ'} ${num(r.need)} ${u}${wd ? packEq(r.medId, r.need) : ''}${r.done ? ` · ส่งแล้ว ${num(r.done)}` : ''}${wd ? ` · HDQ คงเหลือ ${num(m?.qty)} ${u}` : ''}</span></div>
    <label class="po-f${wd ? ' wd' : ''}">ส่ง <input class="po-q${wd ? ' wd' : ''}" type="text" inputmode="numeric" value="${s.qty}" data-qty aria-label="จำนวนส่ง ${m?.name} (${u})"${st.open ? '' : ' disabled'}><span class="u">${u}</span></label>
    ${wd ? html`<div class="ds-lot">
      <select class="input" data-lot aria-label="Lot ที่ตัด ${m?.name}">
        <option value="">FEFO อัตโนมัติ</option>
        ${lots.map((l) => html`<option value="${l.id}"${s.lot === l.id ? ' selected' : ''}>Lot ${l.lotNo || '-'} · หมดอายุ ${l.expiry || '-'} · เหลือ ${num(l.qty)}</option>`)}
      </select>
      <span class="small" data-alloc></span>
    </div>` : html`<span class="small muted ds-note">ไม่ตัดสต็อก</span>`}
  </div>`;
}

function logHtml() {
  const log = [...(st.t.distributeLog || [])].reverse();
  if (!log.length) return '';
  const siteName = (id) => st.t.sitesSnap.find((s) => s.id === id)?.name || id;
  return html`<section class="card" aria-labelledby="ds-log"><div class="ps-h"><h2 id="ds-log">ประวัติการส่ง</h2><span class="small muted">${log.length} รายการ</span></div>
    <div class="scroll-x"><table class="table ps-t"><thead><tr><th>เวลา</th><th>site</th><th>ยา</th><th class="r">ซื้อ ส่งต่อ</th><th class="r">เบิก HDQ</th><th>Lot ที่ตัด</th><th>ผู้ส่ง</th></tr></thead>
    <tbody>${log.map((l) => { const m = M(l.medId); return html`<tr><td class="small">${dateShort(toDate(l.at))} ${time(toDate(l.at))}</td><td>${siteName(l.siteId)}</td><td>${m?.name || l.medId}</td><td class="r">${l.buy ? `${num(l.buy)} ${P(l.medId).packUnit || ''}` : '–'}</td><td class="r">${l.hq ? `${num(l.hq)} ${m?.unit || ''}` : '–'}</td><td class="small">${(l.lots || []).map((x) => `${x.lotNo || '-'} ×${x.qty}`).join(', ') || '–'}</td><td class="small">${l.by}</td></tr>`; })}</tbody></table></div></section>`;
}

/** อัปเดตข้อความ Lot / คงเหลือ / แถบยืนยัน โดยไม่วาดใหม่ */
function paint() {
  const alloc = allocate();
  for (const r of st.rows) {
    if (r.kind !== 'hq' || !r.left) continue;
    const el = root.querySelector(`[data-key="${r.key}"] [data-alloc]`); if (!el) continue;
    const a = alloc[r.key], u = M(r.medId)?.unit || '';
    el.className = 'small' + (a?.err ? ' c-danger' : a?.warn.length ? ' c-warn' : ' muted');
    el.textContent = !a ? 'ติ๊กเพื่อคิด Lot' : a.err ? a.err : `${takeText(a)} · คงเหลือ ${num(a.before)} → ${num(a.after)} ${u}${a.warn.length ? ` · ⚠ ${a.warn.join(' · ')}` : ''}`;
  }
  const bar = $('[data-bar]', root); if (!bar) return;
  const on = st.rows.filter((r) => r.left && st.sel[r.key]?.on);
  const bad = on.filter((r) => (r.kind === 'hq' ? alloc[r.key]?.err : !(Number.isInteger(Number(st.sel[r.key].qty)) && Number(st.sel[r.key].qty) > 0)));
  const siteN = new Set(on.map((r) => r.site.id)).size, cut = on.filter((r) => r.kind === 'hq').length;
  const warnN = on.filter((r) => r.kind === 'hq' && alloc[r.key]?.warn?.length).length;
  $('[data-barmsg]', root).textContent = on.length ? `เลือก ${on.length} รายการ · ${siteN} site${cut ? ` · ตัดสต็อก ${cut} รายการ` : ''}${warnN ? ` · ⚠ เตือน ${warnN} รายการ` : ''}${bad.length ? ` · มีปัญหา ${bad.length} รายการ` : ''}` : 'ติ๊กรายการที่จะส่งของจริง';
  $('[data-confirm]', root).disabled = !on.length || bad.length > 0;
  // ช่องเลือกทั้ง site / ทั้งหมด
  for (const box of root.querySelectorAll('[data-allsite]')) { const rs = st.rows.filter((r) => r.left && r.site.id === box.dataset.allsite); box.checked = rs.length > 0 && rs.every((r) => st.sel[r.key].on); }
  const all = $('[data-allsites]', root); if (all) { const rs = st.rows.filter((r) => r.left && (!st.site || r.site.id === st.site)); all.checked = rs.length > 0 && rs.every((r) => st.sel[r.key].on); }
}

function setOn(keys, on) {
  for (const k of keys) {
    st.sel[k].on = on;
    const el = root.querySelector(`[data-key="${k}"]`);
    if (el) { el.classList.toggle('on', on); const c = el.querySelector('[data-on]'); if (c) c.checked = on; }
  }
  paint();
}

function bind() {
  $('[data-chips]', root)?.addEventListener('click', (e) => { const b = e.target.closest('[data-site]'); if (!b) return; st.site = b.dataset.site; setParams({ id: st.id, site: st.site }); render(); });
  const page = $('.page', root);
  page.addEventListener('change', (e) => {
    const rowEl = e.target.closest('[data-key]');
    if (e.target.matches('[data-on]') && rowEl) return setOn([rowEl.dataset.key], e.target.checked);
    if (e.target.matches('[data-lot]') && rowEl) { st.sel[rowEl.dataset.key].lot = e.target.value; if (!st.sel[rowEl.dataset.key].on) return setOn([rowEl.dataset.key], true); return paint(); }
    if (e.target.matches('[data-allsite]')) return setOn(st.rows.filter((r) => r.left && r.site.id === e.target.dataset.allsite).map((r) => r.key), e.target.checked);
    if (e.target.matches('[data-allsites]')) return setOn(st.rows.filter((r) => r.left && (!st.site || r.site.id === st.site)).map((r) => r.key), e.target.checked);
  });
  page.addEventListener('input', (e) => {
    if (!e.target.matches('[data-qty]')) return;
    e.target.value = e.target.value.replace(/\D/g, '');
    const key = e.target.closest('[data-key]').dataset.key;
    st.sel[key].qty = e.target.value;
    if (!st.sel[key].on) return setOn([key], true);
    paint();
  });
  $('[data-confirm]', root)?.addEventListener('click', confirm);
  $('[data-closeremark]', root)?.addEventListener('click', () => openCloseWithRemark(st.t, (id) => st.byId.get(id), load));
}

async function confirm() {
  const alloc = allocate();
  const on = st.rows.filter((r) => r.left && st.sel[r.key]?.on);
  if (!on.length || on.some((r) => r.kind === 'hq' && alloc[r.key]?.err)) return;
  const over = on.filter((r) => Number(st.sel[r.key].qty) > r.left);
  const bySite = new Map();
  for (const r of on) { if (!bySite.has(r.site.id)) bySite.set(r.site.id, []); bySite.get(r.site.id).push(r); }
  const lineText = (r) => { const m = M(r.medId), q = Number(st.sel[r.key].qty); return r.kind === 'hq' ? `  เบิก ${m.name} ${num(q)} ${m.unit || ''} (${takeText(alloc[r.key])})${alloc[r.key].warn.map((w) => `\n    ⚠ ${w}`).join('')}` : `  ซื้อ ${m.name} ${num(q)} ${P(r.medId).packUnit || m.unit || ''}`; };
  const ok = await confirmDialog({
    title: `จ่ายให้ ${bySite.size} site · ${on.length} รายการ?`,
    message: [...bySite.values()].map((rs) => `${rs[0].site.name}\n${rs.map(lineText).join('\n')}`).join('\n') + (over.length ? `\n\nส่งเกินที่ค้าง ${over.length} รายการ` : '') + (on.some((r) => r.kind === 'hq') ? '\n\nรายการเบิกจาก HDQ จะตัดสต็อกทันที' : ''),
    okText: on.some((r) => alloc[r.key]?.warn?.length) ? 'รับทราบ ยืนยันส่งของแล้ว' : 'ยืนยัน ส่งของแล้ว',
  });
  if (!ok) return;
  const lines = on.map((r) => {
    const q = Number(st.sel[r.key].qty);
    return r.kind === 'hq' ? { siteId: r.site.id, medId: r.medId, hq: q, lots: alloc[r.key].take.map((x) => ({ lotId: x.lotId, qty: x.qty })) } : { siteId: r.site.id, medId: r.medId, buy: q };
  });
  const btn = $('[data-confirm]', root);
  busy(btn, true, 'กำลังบันทึก');
  try {
    const r = await mt.distributeProcurement(st.t.id, lines, session.staff);
    const failedKeys = new Set(r.failed.map((f) => `${f.siteId}|${f.medId}`));
    for (const x of on) if (!failedKeys.has(`${x.site.id}|${x.medId}`)) st.sel[x.key].saved = true;
    if (r.failed.length) toast(`ส่งแล้ว ${r.saved} รายการ · ไม่สำเร็จ ${r.failed.length}`, r.failed.map((f) => `${M(f.medId)?.name}: ${f.error}`).slice(0, 3).join(' · '), 'err', 9000);
    else toast(r.done ? 'จ่ายให้ site แล้ว · ปิดงาน' : 'จ่ายให้ site แล้ว', r.done ? 'รับยาเข้าและจ่ายให้ site ครบแล้ว Card ปิดเป็น Completed' : `${r.saved} รายการ`);
  } catch (e) {
    console.error(e);
    if (e.code === 'card-not-updated') toast('ตัดสต็อกแล้ว แต่บันทึกลง Card ไม่สำเร็จ', 'อย่าส่งซ้ำ — ตรวจที่คลังยาแล้วแจ้งผู้ดูแลระบบ', 'err', 15000);
    else toast('บันทึกไม่สำเร็จ', e.code === 'invalid' || e.code === 'not-sent' ? e.message : api.errorText(e), 'err', 8000);
  }
  mt.refreshMedTasks({ force: true }); // สต็อกเปลี่ยน → ปรับ Inventory Alert
  await load();
}
