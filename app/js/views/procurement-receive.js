// หน้า "รับยาเข้า" ของรอบจัดซื้อที่ส่งแล้ว — #/procurement-receive?id=procurement_YYYY-MM
// รับเฉพาะส่วนซื้อของ HDQ (จำนวนซื้อ × ขนาดบรรจุ = หน่วยสต็อก) · ต้องมี Lot No + วันหมดอายุ · รับบางส่วน / แยกหลาย Lot ได้
// ยาที่ซื้อให้ site อื่นไม่เข้าสต็อก (ส่งต่อที่หน้า "จ่ายให้ site")
import { html, icon, $, emptyState, skelLines, toast, busy, confirmDialog } from '../core/ui.js';
import { session } from '../core/session.js';
import { href } from '../core/router.js';
import { num, dateShort, time, toDate } from '../core/format.js';
import { todayYmd, nextLotNo } from '../core/lots.js';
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
    st = { id: params.id || '', showDone: false, rows: {} };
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
    root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'clipboardCheck', title: t ? 'ใบสั่งยานี้ยังไม่ได้ส่งให้ฝ่ายจัดซื้อ' : 'ไม่พบรอบจัดซื้อ', text: 'รับยาเข้าได้หลังกด "ส่งให้ฝ่ายจัดซื้อ" ในหน้าใบสั่งยา', action: t ? html`<a class="btn" href="${href('procurement', { id: t.id })}">${icon('list')}เปิดใบสั่งยา</a>` : html`<a class="btn" href="${href('tasks', { type: 'procurement' })}">${icon('arrowLeft')}ไป Task Center</a>` })}</div>`);
    return;
  }
  st.t = t; st.byId = new Map(meds.map((m) => [m.id, m]));
  st.open = t.status === mt.TASK_SENT;
  const { recv } = mt.procTargets(t);
  st.recv = recv;
  const got = t.received || {};
  // เรียงตามใบสั่งยา (หมวด / ลำดับ)
  const inCard = meds.filter((m) => m.id in recv);
  st.list = orderGroups(inCard, new Set(inCard.map((m) => m.id))).flatMap((g) => g.meds).map((m) => {
    const target = recv[m.id], done = Number(got[m.id]) || 0;
    return { m, target, done, left: Math.max(0, target - done) };
  });
  // แบบร่างที่กรอกค้างไว้ยังอยู่หลังบันทึก (เฉพาะยาที่ยังค้าง) · ยาใหม่ = 1 บรรทัด จำนวน = ที่ค้าง
  const rows = {};
  for (const x of st.list) {
    if (!x.left) continue;
    rows[x.m.id] = st.rows[x.m.id] && !st.rows[x.m.id].sent ? st.rows[x.m.id] : { on: false, lines: [{ qty: String(x.left), lotNo: '', expiry: '' }] };
  }
  st.rows = rows;
  render();
}

const P = (m) => st.t.priceSnap?.[m.id] || m.purchase || {};
const orderQty = (m) => (st.t.items || []).filter((i) => i.medId === m.id).reduce((s, i) => s + (Number(i.qty) || 0), 0);

function render() {
  const t = st.t;
  const pr = mt.procProgress(t);
  const left = st.list.filter((x) => x.left), done = st.list.filter((x) => !x.left);
  root.innerHTML = String(html`
    <div class="page po">
      <div class="card po-head">
        <div class="po-title">
          <a class="ps-back" href="${href('tasks', { type: 'procurement', id: t.id })}">${icon('arrowLeft', 'sm')}Task Center · Procurement</a>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h1>รับยาเข้า · รอบจัดซื้อ ${thMonth(t.period)}</h1>
            <span class="pill ${t.status === 'completed' ? 'ok' : 'info'}">${t.status === 'completed' ? 'ปิดงานแล้ว' : `ส่งฝ่ายจัดซื้อ ${dateShort(t.sentAt)}`}</span></div>
          <span class="small muted">รับเฉพาะส่วนซื้อของ HDQ เข้าสต็อก · ยาที่ซื้อให้ site อื่นส่งต่อที่ <a href="${href('procurement-distribute', { id: t.id })}">จ่ายให้ site</a></span>
        </div>
        <div class="po-sum">
          <div><span>รับครบแล้ว</span><b>${pr.recv.done}/${pr.recv.total} รายการ</b></div>
          <div><span>จ่ายให้ site</span><b style="font-weight:500">${pr.sites.done}/${pr.sites.total} site</b></div>
        </div>
        <div class="po-act"><a class="btn" href="${href('procurement', { id: t.id })}">${icon('list')}ดูใบสั่งยา</a>${st.open ? html`<button type="button" class="btn ghost" data-closeremark>${icon('edit')}Completed with Remark…</button>` : ''}</div>
      </div>
      ${st.open ? '' : html`<div class="ps-note" role="status">${icon('lock')}<span>Card นี้ปิดงานแล้ว · ดูประวัติการรับได้ด้านล่าง</span></div>`}
      ${t.closedWithRemark ? html`<div class="pc-done card">${icon('alertCircle', 'sm')}<div><b>Completed with Remark</b> · ${t.closeRemark || '-'} · ${t.closedBy || '-'} ${dateShort(t.closedAt)}${remainingHtml(t, t.closeRemaining || { recv: [], dist: [] }, (id) => st.byId.get(id))}</div></div>` : ''}
      ${!st.list.length ? html`<div class="card" style="padding:24px">${emptyState({ ic: 'pill', title: 'ไม่มีส่วนซื้อของ HDQ ในรอบนี้', text: 'ไม่มียาต้องรับเข้าสต็อก', cls: 'sm' })}</div>` : ''}
      ${left.length && st.open ? html`
        <section class="card po-list" aria-labelledby="rc-h">
          <div class="po-sh"><h2 id="rc-h">รอรับ ${left.length} รายการ</h2>
            <label class="po-only" style="margin-left:auto;color:inherit"><input type="checkbox" data-all${left.every((x) => st.rows[x.m.id].on) ? ' checked' : ''}>เลือกทั้งหมด</label></div>
          ${left.map((x) => rowHtml(x))}
        </section>` : ''}
      ${done.length ? html`
        <section class="card po-list">
          <button type="button" class="po-sh po-toggle" aria-expanded="${st.showDone}" data-showdone><h2>รับครบแล้ว ${done.length} รายการ</h2>${icon(st.showDone ? 'chevronDown' : 'chevronRight', 'sm')}</button>
          ${st.showDone ? done.map((x) => html`<div class="po-row on"><div class="po-name"><b>${x.m.name}</b><span class="small muted">สั่ง ${num(x.target)} ${x.m.unit || ''} · รับแล้ว ${num(x.done)} ${x.m.unit || ''}</span></div><span class="pill ok">${icon('check', 'sm')}รับครบ</span></div>`) : ''}
        </section>` : ''}
      ${logHtml()}
      ${left.length && st.open ? html`<div class="savebar" data-bar><span data-barmsg></span><span style="flex:1"></span><button type="button" class="btn primary" data-confirm>${icon('check')}ยืนยันรับยาเข้า</button></div>` : ''}
    </div>`);
  bind();
  paintBar();
}

/** Lot No ที่จะรันให้บรรทัด k (เฉพาะบรรทัดที่เว้นว่าง นับต่อกันในยาเดียวกัน) */
const autoLot = (m, lines, k) => nextLotNo(m.lots || [], lines.slice(0, k).filter((l) => !l.lotNo.trim()).length);

function rowHtml(x) {
  const m = x.m, p = P(m), r = st.rows[m.id], u = m.unit || '';
  return html`<div class="po-row rc${r.on ? ' on' : ''}" data-med="${m.id}">
    <label class="rc-pick"><input type="checkbox" data-on${r.on ? ' checked' : ''} aria-label="รับ ${m.name}"></label>
    <div class="po-name"><b>${m.name}</b>
      <span class="small muted">สั่ง ${num(orderQty(m))} ${p.packUnit || u}${(p.packSize || 1) > 1 ? ` × ${p.packSize}` : ''} = ${num(x.target)} ${u} · รับแล้ว ${num(x.done)} · <b class="c-wait">ค้าง ${num(x.left)} ${u}</b> · คงเหลือตอนนี้ ${num(m.qty)} ${u}</span></div>
    <div class="rc-lines">
      ${r.lines.map((l, k) => html`<div class="rc-line" data-k="${k}">
        <label class="po-f">จำนวน <input class="po-q" type="text" inputmode="numeric" value="${l.qty}" data-f="qty" aria-label="จำนวนรับ ${m.name} Lot ที่ ${k + 1} (${u})"><span class="u">${u}</span></label>
        <input class="input rc-lot" value="${l.lotNo}" placeholder="อัตโนมัติ: ${autoLot(m, r.lines, k)}" title="เว้นว่าง = รันเลข Lot อัตโนมัติ" data-f="lotNo" aria-label="Lot No. ${m.name} Lot ที่ ${k + 1}">
        <input class="input rc-exp" type="date" value="${l.expiry}" data-f="expiry" aria-label="วันหมดอายุ ${m.name} Lot ที่ ${k + 1}">
        ${r.lines.length > 1 ? html`<button type="button" class="btn icon sm ghost" aria-label="ลบ Lot ที่ ${k + 1}" data-del="${k}">${icon('x', 'sm')}</button>` : ''}
      </div>`)}
      <button type="button" class="linkbtn small" style="align-self:flex-start" data-addlot>+ แยก Lot</button>
    </div>
  </div>`;
}

function logHtml() {
  const log = [...(st.t.receiveLog || [])].reverse();
  if (!log.length) return '';
  return html`<section class="card" aria-labelledby="rc-log"><div class="ps-h"><h2 id="rc-log">ประวัติการรับ</h2><span class="small muted">${log.length} ครั้ง</span></div>
    <div class="scroll-x"><table class="table ps-t"><thead><tr><th>เวลา</th><th>ยา</th><th class="r">จำนวน</th><th>Lot</th><th>หมดอายุ</th><th>ผู้รับ</th></tr></thead>
    <tbody>${log.map((l) => { const m = st.byId.get(l.medId); return html`<tr><td class="small">${dateShort(toDate(l.at))} ${time(toDate(l.at))}</td><td>${m?.name || l.medId}</td><td class="r">${num(l.qty)} ${m?.unit || ''}</td><td>${l.lotNo}</td><td class="small">${l.expiry}</td><td class="small">${l.by}</td></tr>`; })}</tbody></table></div></section>`;
}

/** ตรวจแถวที่เลือก → { lines, errs: [ข้อความ], over: [ชื่อยาที่รับเกิน] } */
function collect() {
  const lines = [], errs = [], over = [];
  const today = todayYmd();
  for (const x of st.list) {
    const r = st.rows[x.m.id];
    if (!r?.on) continue;
    let sum = 0;
    r.lines.forEach((l, k) => {
      const tag = `${x.m.name}${r.lines.length > 1 ? ` (Lot ที่ ${k + 1})` : ''}`;
      const q = Number(l.qty);
      if (!(Number.isInteger(q) && q > 0)) errs.push(`${tag}: จำนวนต้องเป็นจำนวนเต็มมากกว่า 0`);
      if (!l.expiry) errs.push(`${tag}: ยังไม่กรอกวันหมดอายุ`);
      else if (l.expiry <= today) errs.push(`${tag}: วันหมดอายุต้องหลังวันนี้`);
      sum += q || 0;
      lines.push({ medId: x.m.id, qty: q, lotNo: l.lotNo.trim(), auto: l.lotNo.trim() ? '' : autoLot(x.m, r.lines, k), expiry: l.expiry });
    });
    if (sum > x.left) over.push(`${x.m.name} (${num(sum)} / ค้าง ${num(x.left)})`);
  }
  return { lines, errs, over };
}

function paintBar() {
  const bar = $('[data-bar]', root); if (!bar) return;
  const n = st.list.filter((x) => st.rows[x.m.id]?.on).length;
  const { errs } = collect();
  $('[data-barmsg]', root).textContent = n ? `เลือก ${n} รายการ${errs.length ? ` · ยังกรอกไม่ครบ ${errs.length} จุด` : ''}` : 'ติ๊กยาที่มาถึงแล้ว กรอก Lot No. และวันหมดอายุ';
  $('[data-confirm]', root).disabled = !n;
}

function bind() {
  root.querySelector('[data-showdone]')?.addEventListener('click', () => { st.showDone = !st.showDone; render(); });
  root.querySelector('[data-all]')?.addEventListener('change', (e) => { for (const x of st.list) if (st.rows[x.m.id]) st.rows[x.m.id].on = e.target.checked; render(); });
  const page = $('.page', root);
  page.addEventListener('input', (e) => {
    const f = e.target.dataset.f, rowEl = e.target.closest('[data-med]');
    if (!f || !rowEl) return;
    const r = st.rows[rowEl.dataset.med], k = +e.target.closest('[data-k]').dataset.k;
    if (f === 'qty') e.target.value = e.target.value.replace(/\D/g, '');
    r.lines[k][f] = e.target.value;
    // เริ่มกรอก = เลือกแถวนั้นให้อัตโนมัติ
    if (!r.on && (f === 'lotNo' || f === 'expiry')) { r.on = true; rowEl.classList.add('on'); $('[data-on]', rowEl).checked = true; }
    paintBar();
  });
  page.addEventListener('change', (e) => {
    if (e.target.matches('[data-on]')) { const rowEl = e.target.closest('[data-med]'); st.rows[rowEl.dataset.med].on = e.target.checked; rowEl.classList.toggle('on', e.target.checked); paintBar(); }
  });
  page.addEventListener('click', (e) => {
    const rowEl = e.target.closest('[data-med]');
    if (rowEl && e.target.closest('[data-addlot]')) {
      const r = st.rows[rowEl.dataset.med]; r.on = true;
      r.lines.push({ qty: '', lotNo: '', expiry: '' }); render();
      root.querySelector(`[data-med="${rowEl.dataset.med}"] [data-k="${r.lines.length - 1}"] [data-f="qty"]`)?.focus();
    }
    const del = e.target.closest('[data-del]');
    if (rowEl && del) { st.rows[rowEl.dataset.med].lines.splice(+del.dataset.del, 1); render(); }
  });
  $('[data-confirm]', root)?.addEventListener('click', confirm);
  $('[data-closeremark]', root)?.addEventListener('click', () => openCloseWithRemark(st.t, (id) => st.byId.get(id), load));
}

async function confirm() {
  const { lines, errs, over } = collect();
  if (errs.length) { toast('กรอกข้อมูลไม่ครบ', errs.slice(0, 3).join(' · ') + (errs.length > 3 ? ` (+${errs.length - 3})` : ''), 'err', 8000); return; }
  const medN = new Set(lines.map((l) => l.medId)).size;
  const ok = await confirmDialog({
    title: `รับยาเข้าสต็อก HDQ ${medN} รายการ?`,
    message: lines.map((l) => { const m = st.byId.get(l.medId); return `• ${m.name} ${num(l.qty)} ${m.unit || ''} · Lot ${l.lotNo || `${l.auto} (อัตโนมัติ)`} · หมดอายุ ${l.expiry}`; }).join('\n') + (over.length ? `\n\nรับเกินที่ค้าง: ${over.join(', ')}` : ''),
    okText: 'ยืนยัน รับเข้าสต็อก',
  });
  if (!ok) return;
  const btn = $('[data-confirm]', root);
  busy(btn, true, 'กำลังรับเข้า');
  try {
    const r = await mt.receiveProcurement(st.t.id, lines, session.staff);
    // ส่วนที่รับแล้วไม่ต้องกรอกซ้ำ
    for (const id of new Set(lines.map((l) => l.medId))) if (!r.failed.some((f) => f.medId === id)) delete st.rows[id];
    if (r.failed.length) toast(`รับเข้า ${r.saved} บรรทัด · ไม่สำเร็จ ${r.failed.length}`, r.failed.map((f) => `${st.byId.get(f.medId)?.name}: ${f.error}`).slice(0, 3).join(' · '), 'err', 9000);
    else toast(r.done ? 'รับยาเข้าแล้ว · ปิดงาน' : 'รับยาเข้าสต็อกแล้ว', r.done ? 'รับยาเข้าและจ่ายให้ site ครบแล้ว Card ปิดเป็น Completed' : `${r.saved} บรรทัด`);
  } catch (e) {
    console.error(e);
    if (e.code === 'card-not-updated') toast('สต็อกเพิ่มแล้ว แต่บันทึกลง Card ไม่สำเร็จ', 'อย่ารับซ้ำ — ตรวจที่คลังยาแล้วแจ้งผู้ดูแลระบบ', 'err', 15000);
    else toast('รับยาเข้าไม่สำเร็จ', e.code === 'invalid' || e.code === 'not-sent' ? e.message : api.errorText(e), 'err', 8000);
  }
  mt.refreshMedTasks({ force: true }); // สต็อกเปลี่ยน → ปรับ Inventory Alert
  await load();
}
