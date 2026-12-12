// Task Center — งานยา (Task 2): card + panel ของ Quarterly Inspection / Inventory Alert / Procurement
import { html, icon, $, toast, busy, confirmDialog, openLayer, skelLines } from '../core/ui.js';
import { session } from '../core/session.js';
import { dateShort, dateChip, time, toDate, num } from '../core/format.js';
import { isExpiredLot } from '../core/lots.js';
import { medStatus } from '../core/clinical.js';
import { suggestQty } from '../core/safety-stock.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';

export const MED_KINDS = ['quarterly', 'alert', 'procurement'];
export const KIND_LABEL = { quarterly: 'Stock Inspection', alert: 'Inventory Alert', procurement: 'Procurement' };

const thMonth = (period) => { const [y, m] = String(period).split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' }); };
const quarterLabel = (period) => { const [y, q] = String(period).split('-Q'); return `Q${q}/${Number(y) + 543}`; };
export function medTitle(t) {
  if (t.kind === 'quarterly') return `Quarterly Inspection ${quarterLabel(t.period)}`;
  if (t.kind === 'procurement') return `รอบจัดซื้อยา ${thMonth(t.period)}`;
  const c = alertCounts(t);
  return [c.low && `Low Stock ${c.low}`, c.exp && `Near Expiry ${c.exp}`].filter(Boolean).join(' · ') || 'Inventory Alert';
}
const lotLabel = (l) => (l.lotNo ? `Lot ${l.lotNo}` : 'Lot ไม่ระบุเลข');
const errMsg = (e) => (e.code === 'closed' ? 'Card นี้ปิดงานไปแล้ว' : e.code === 'locked' ? e.message : e.code === 'done' ? e.message : api.errorText(e));

function alertCounts(t) {
  const it = t.items || [];
  return {
    low: it.filter((i) => i.kind === 'low').length, exp: it.filter((i) => i.kind === 'exp').length,
    decided: it.filter((i) => i.decision).length, include: it.filter((i) => i.decision === 'include').length, total: it.length,
  };
}

/* ================= card ================= */
export function medCardHtml(t, { selected, late }) {
  const closed = t.status !== 'pending';
  let lines = [], foot;
  if (t.kind === 'quarterly') {
    const s = mt.quarterlyStats(t);
    lines = [['ตรวจครบ', `${s.done}/${s.total} รายการ · ${s.rate}%`, s.done === s.total ? 'c-ok' : 'c-wait'], ['ตรวจแล้ว', `Stock ${s.stockDone} · Expiry ${s.expiryDone}`, '']];
    foot = s.stockDisc + s.expiryDisc ? [`พบคลาดเคลื่อน Stock ${s.stockDisc} · Expiry ${s.expiryDisc}`, 'c-warn'] : [s.done ? 'ยังไม่พบความคลาดเคลื่อน' : 'ยังไม่ได้เริ่มตรวจ', 'c-mute'];
  } else if (t.kind === 'alert') {
    const c = alertCounts(t);
    lines = [['ตัดสินใจแล้ว', `${c.decided}/${c.total} รายการ`, c.decided === c.total ? 'c-ok' : 'c-wait'], ['Include', `${c.include} รายการ → รอบจัดซื้อ`, '']];
    foot = [c.total - c.decided ? `รอตรวจสอบ ${c.total - c.decided} รายการ` : 'ตัดสินใจครบแล้ว', c.total - c.decided ? 'c-mute' : 'c-ok'];
  } else {
    const it = t.items || [];
    lines = [['รายการ', `${it.length} รายการ${it.some((i) => i.source === 'alert') ? ` · จาก Alert ${it.filter((i) => i.source === 'alert').length}` : ''}`, it.length ? '' : 'c-wait'], ['ฝ่ายจัดซื้อ', t.sent ? `ส่งแล้ว ${dateShort(t.sentAt)}` : 'ยังไม่ส่ง', t.sent ? 'c-ok' : 'c-wait']];
    foot = [t.sent ? `ส่งโดย ${t.sentBy || '-'}` : 'ติ๊ก “ส่งให้ฝ่ายจัดซื้อแล้ว” เพื่อปิดงาน', 'c-mute'];
  }
  if (closed) foot = [`ปิด ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}`, 'c-mute'];
  const due = closed ? html`<span class="due c-ok">Completed</span>`
    : t.dueDate ? html`<span class="due${late ? ' late' : ''}" title="Due Date">${icon('calendar')}${dateChip(t.dueDate + 'T00:00')}</span>`
      : html`<span class="due" title="วันที่แจ้งเตือน">${icon('alert')}${dateChip(t.createdAt)}</span>`;
  return html`<button type="button" class="tk-card${!closed && late ? ' late' : ''}${selected ? ' on' : ''}" data-id="${t.id}" aria-pressed="${selected}">
    <span class="top-r"><span class="tk-type ${t.kind}">${KIND_LABEL[t.kind]}</span>${due}</span>
    <span class="ttl one">${medTitle(t)}</span>
    ${lines.map(([k, v, c]) => html`<span class="ln"><span>${k}</span><span class="one ${c}">${v}</span></span>`)}
    <span class="ft ${foot[1]}">${foot[0]}</span>
  </button>`;
}

/* ================= panel ================= */
let meds = null; // รายการยาล่าสุด (Lot ปัจจุบัน) สำหรับ panel/การตรวจ
async function loadMeds(refresh = true) { meds = await api.listMedicines({ refresh }); return meds; }
const medById = (id) => meds?.find((m) => m.id === id);
const ui = { procDraft: null, procFor: null };

/** ctx: { close(), getTask(id), rerender() } */
export function renderMedPanel(box, t, ctx) {
  const closed = t.status !== 'pending';
  const facts = [];
  if (t.dueDate) facts.push(['Due Date', dateChip(t.dueDate + 'T00:00')]);
  facts.push([t.kind === 'alert' ? 'แจ้งเตือนเมื่อ' : 'สร้างเมื่อ', `${dateShort(t.createdAt)} ${time(t.createdAt)}`]);
  if (t.kind === 'quarterly') { const s = mt.quarterlyStats(t); facts.push(['Completion Rate', `${s.rate}% (${s.done}/${s.total})`], ['คลาดเคลื่อน', `Stock ${s.stockDisc} · Expiry ${s.expiryDisc}`]); }
  if (t.kind === 'alert') { const c = alertCounts(t); facts.push(['ตัดสินใจแล้ว', `${c.decided}/${c.total}`]); }
  box.innerHTML = String(html`
    <aside class="tk-panel" aria-label="รายละเอียดงาน">
      <div class="ph">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tk-type ${t.kind}">${KIND_LABEL[t.kind]}</span><span class="small ${closed ? 'c-ok' : 'c-mute'}" style="font-weight:500">${closed ? 'Completed' : 'Pending'}</span></div>
          <h2 style="margin-top:4px">${medTitle(t)}</h2>
        </div>
        <button type="button" class="btn icon ghost" aria-label="ปิดรายละเอียด" data-x>${icon('x')}</button>
      </div>
      <div class="facts">${facts.map(([k, v]) => html`<div><div class="k">${k}</div><div class="v num">${v}</div></div>`)}</div>
      <div data-body></div>
    </aside>`);
  const aside = $('.tk-panel', box);
  $('[data-x]', aside).onclick = ctx.close;
  const body = $('[data-body]', aside);
  if (t.kind === 'quarterly') quarterlyBody(body, t, ctx);
  else if (t.kind === 'alert') alertBody(body, t, ctx);
  else procurementBody(body, t, ctx);
}

/* ---------------- Quarterly ---------------- */
const stateOf = (i) => (i.skipped ? 'skip' : i.stock && i.expiry ? 'done' : i.stock || i.expiry ? 'part' : 'todo');
function quarterlyBody(body, t, ctx) {
  const closed = t.status !== 'pending';
  const s = mt.quarterlyStats(t);
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  const items = t.items || [];
  body.innerHTML = String(html`
    <div class="pb" style="gap:12px">
      <div class="q-prog"><span style="width:${pct}%"></span></div>
      <div class="small muted num">ตรวจครบ ${s.done}/${s.total} · Stock ${s.stockDone} · Expiry ${s.expiryDone}</div>
      <button type="button" class="btn ${closed ? '' : 'primary'}" data-open-table style="justify-content:center">${icon('clipboardCheck')}${closed ? 'ดูผลตรวจทั้งหมด' : s.done ? 'ตรวจต่อในตาราง' : 'เริ่มตรวจในตาราง'}</button>
      <div class="qlist" data-qlist>${items.map((i) => {
        const st2 = stateOf(i);
        const mark = (r, label) => (r ? html`<span class="qi-m ${r.discrepancy ? 'warn' : 'ok'}">${icon(r.discrepancy ? 'alertCircle' : 'check', 'sm')}${label}</span>` : html`<span class="qi-m">${label}</span>`);
        return html`<button type="button" class="qi" data-med="${i.medId}"><span class="one" style="flex:1;min-width:0">${i.name}${st2 === 'skip' ? html` <span class="small muted">· ข้าม</span>` : ''}</span>${st2 === 'skip' ? '' : html`${mark(i.stock, 'Stock')}${mark(i.expiry, 'Expiry')}`}</button>`;
      })}</div>
    </div>
    ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}</div>` : ''}`);
  $('[data-open-table]', body).onclick = () => openInspectTable(t.id, ctx);
  $('[data-qlist]', body).addEventListener('click', (e) => { const b = e.target.closest('[data-med]'); if (b) openInspectTable(t.id, ctx, { focus: b.dataset.med }); });
}

/* ตารางตรวจ: ยาทุกรายการ × Lot ในตารางเดียว — Stock (ระบบ / ตรง / จริง) + Expiry (ระบบ / ตรง / จริง)
 * กรอกค้างไว้ได้ (เก็บร่างในเครื่อง) · กด “บันทึก” ครั้งเดียว = บันทึกทุกยาที่กรอกครบ */
const draftKey = (id) => `pgfa-insp:${id}`;
function openInspectTable(taskId, ctx, { focus = '' } = {}) {
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(draftKey(taskId)) || '{}'); } catch { draft = {}; }
  const keep = () => { try { localStorage.setItem(draftKey(taskId), JSON.stringify(draft)); } catch { /* เต็ม */ } };
  const D = (medId) => (draft[medId] ||= { s: {}, e: {}, found: [], none: false });
  const view = { q: '', filter: focus ? 'all' : 'todo', type: '' };
  let saving = false;
  const task = () => ctx.getTask(taskId);

  /* ---- สถานะของยา 1 รายการ ---- */
  const lotsOf = (m) => (m ? m.lots.filter((l) => l.qty > 0) : []);
  const foundOk = (d) => d.found.every((f) => f.expiry && Number(f.qty) > 0);
  function readiness(it) {
    const m = medById(it.medId), d = D(it.medId), lots = lotsOf(m);
    if (it.skipped) return { stock: false, exp: false, state: 'skip' };
    if (!m) return { stock: false, exp: false, state: it.stock && it.expiry ? 'done' : 'gone' };
    const stockReady = !it.stock && foundOk(d) && (lots.length ? lots.every((l) => d.s[l.id]?.ok || (d.s[l.id]?.v ?? '') !== '') : d.none || d.found.length > 0);
    const expReady = !it.expiry && (lots.length ? lots.every((l) => d.e[l.id]?.ok || d.e[l.id]?.v) : stockReady || !!it.stock);
    const touched = Object.keys(d.s).length || Object.keys(d.e).length || d.found.length || d.none;
    const state = it.stock && it.expiry ? 'done' : stockReady || expReady ? 'ready' : touched || it.stock || it.expiry ? 'part' : 'todo';
    return { stock: stockReady, exp: expReady, state };
  }
  const STATE = { done: ['ok', 'ตรวจครบแล้ว'], ready: ['info', 'พร้อมบันทึก'], part: ['warn', 'ยังกรอกไม่ครบ'], todo: ['', 'ยังไม่ตรวจ'], skip: ['', 'ข้าม'], gone: ['danger', 'ยาถูกลบจากคลัง'] };

  /* ---- วาดแถวของยา 1 รายการ (tbody ต่อยา: ชื่อยา/สถานะ rowspan ทุก Lot) ---- */
  function group(it, closed) {
    const m = medById(it.medId), d = D(it.medId), lots = lotsOf(m);
    const r = readiness(it);
    const unit = it.unit || m?.unit || '';
    const sDone = it.stock, eDone = it.expiry;
    const lock = closed || !m;
    // Lot ที่แสดง = Lot ที่มีผลตรวจแล้ว + Lot ที่ยังมีของในคลัง
    const saved = new Map();
    [...(sDone?.lots || []), ...(eDone?.lots || [])].forEach((l) => { if (!saved.has(l.lotId)) saved.set(l.lotId, { id: l.lotId, lotNo: l.lotNo, expiry: l.expiry || l.sys }); });
    const list = [...new Map([...saved.values(), ...lots].map((l) => [l.id, l])).values()];
    const rows = [];
    for (const l of list) {
      const cur = lots.find((x) => x.id === l.id);
      const sr = sDone?.lots?.find((x) => x.lotId === l.id), er = eDone?.lots?.find((x) => x.lotId === l.id);
      const ds = d.s[l.id] || {}, de = d.e[l.id] || {};
      const stockCells = sDone
        ? html`<td class="r gs">${sr ? num(sr.sys) : '-'}</td><td class="c">${sr && !sr.diff ? html`<span class="c-ok">${icon('check', 'sm')}</span>` : ''}</td><td class="${sr?.diff ? 'c-warn' : ''}">${sr ? html`<b>${num(sr.actual)}</b> ${unit}${sr.diff ? ` (${sr.diff > 0 ? '+' : ''}${sr.diff})` : ''}` : '-'}</td>`
        : !cur ? html`<td class="r gs muted">-</td><td></td><td></td>`
          : html`<td class="r gs"><b>${num(cur.qty)}</b></td>
            <td class="c"><input type="checkbox" class="okx" data-s-ok="${it.medId}|${l.id}" ${ds.ok ? 'checked' : ''} ${lock ? 'disabled' : ''} aria-label="Stock ${lotLabel(l)} ตรง"></td>
            <td><span class="unit-input mini"><input type="text" inputmode="numeric" data-s-v="${it.medId}|${l.id}" value="${ds.ok ? '' : ds.v ?? ''}" placeholder="ถ้าไม่ตรง" ${ds.ok || lock ? 'disabled' : ''}><span>${unit}</span></span></td>`;
      const expCells = eDone
        ? html`<td class="ge">${er?.sys ? dateShort(er.sys) : '-'}</td><td class="c">${er && !er.changed ? html`<span class="c-ok">${icon('check', 'sm')}</span>` : ''}</td><td class="${er?.changed ? 'c-warn' : ''}">${er ? html`<b>${er.actual ? dateShort(er.actual) : '-'}</b>${er.changed ? ' (แก้แล้ว)' : ''}` : '-'}</td>`
        : !cur ? html`<td class="ge muted">-</td><td></td><td></td>`
          : html`<td class="ge" style="${isExpiredLot(cur) ? 'color:var(--expired);font-weight:500' : ''}">${cur.expiry ? dateShort(cur.expiry) : '-'}</td>
            <td class="c"><input type="checkbox" class="okx" data-e-ok="${it.medId}|${l.id}" ${de.ok ? 'checked' : ''} ${lock ? 'disabled' : ''} aria-label="Expiry ${lotLabel(l)} ตรง"></td>
            <td><input class="input num mini" type="date" data-e-v="${it.medId}|${l.id}" value="${de.ok ? '' : de.v || ''}" ${de.ok || lock ? 'disabled' : ''} aria-label="วันหมดอายุจริง ${lotLabel(l)}"></td>`;
      rows.push({ cls: '', cells: html`<td>${lotLabel(l)}</td>${stockCells}${expCells}` });
    }
    if (!list.length && !sDone) {
      rows.push({ cls: '', cells: html`<td colspan="7" class="muted"><label class="okc"><input type="checkbox" class="okx" data-none="${it.medId}" ${d.none ? 'checked' : ''} ${lock ? 'disabled' : ''}>ระบบไม่มียาคงเหลือ — ตรวจแล้วไม่มียาจริง</label></td>` });
    }
    if (!sDone && !lock) {
      d.found.forEach((f, k) => rows.push({ cls: 'found', cells: html`
        <td><input class="input mini" placeholder="Lot No ที่พบเพิ่ม" value="${f.lotNo}" data-f="${it.medId}|${k}|lotNo" aria-label="Lot No ที่พบเพิ่ม"></td>
        <td class="r gs muted">ไม่มี</td><td></td>
        <td><span class="unit-input mini"><input type="text" inputmode="numeric" placeholder="จำนวน" value="${f.qty}" data-f="${it.medId}|${k}|qty"><span>${unit}</span></span></td>
        <td class="ge muted">ไม่มี</td><td></td>
        <td><span style="display:flex;gap:4px;align-items:center"><input class="input num mini" type="date" value="${f.expiry}" data-f="${it.medId}|${k}|expiry" aria-label="วันหมดอายุ Lot ที่พบเพิ่ม"><button type="button" class="btn icon ghost sm" aria-label="ลบ Lot ที่เพิ่ม" data-fx="${it.medId}|${k}">${icon('x', 'sm')}</button></span></td>` }));
    }
    (sDone?.found || []).forEach((f) => rows.push({ cls: 'found', cells: html`<td>${lotLabel(f)}</td><td class="r gs muted">ไม่มี</td><td></td><td class="c-warn"><b>${num(f.qty)}</b> ${unit} (พบเพิ่ม)</td><td class="ge" colspan="3">${dateShort(f.expiry)}</td>` }));
    if (!rows.length) rows.push({ cls: '', cells: html`<td colspan="7" class="muted">-</td>` });
    const n = rows.length;
    const [cls, label] = STATE[r.state];
    const nameCell = html`<td rowspan="${n}" class="mname"><div class="nm">${it.name}</div><div class="small muted">${it.medType || ''}</div>
      ${!lock && !(sDone && eDone) ? html`<div class="macts"><button type="button" class="btn ghost sm" data-allok="${it.medId}" title="ติ๊ก “ตรง” ทุกช่องที่ยังไม่ได้ตรวจของยานี้">${icon('check', 'sm')}ตรงทั้งหมด</button>${sDone ? '' : html`<button type="button" class="btn ghost sm" data-addf="${it.medId}">${icon('plus', 'sm')}พบ Lot เพิ่ม</button>`}</div>` : ''}
      ${!m && !it.skipped && !closed && !(sDone && eDone) ? html`<button type="button" class="btn ghost sm" data-skip="${it.medId}">ข้ามรายการ (ยาถูกลบ)</button>` : ''}</td>`;
    const stCell = html`<td rowspan="${n}" class="mst"><span class="pill ${cls}" data-st="${it.medId}">${label}</span></td>`;
    return html`<tbody class="mg ${r.state}" data-mg="${it.medId}">${rows.map((row, k) => html`<tr class="${row.cls}">${k === 0 ? nameCell : ''}${row.cells}${k === 0 ? stCell : ''}</tr>`)}</tbody>`;
  }

  openLayer({
    size: 'xl',
    content: html`
      <div class="modal-h"><div><h2 data-h>ตารางตรวจคลังยา</h2><div class="small muted" data-sub></div></div><button type="button" class="btn icon ghost" aria-label="ปิด" data-close>${icon('x')}</button></div>
      <div class="ins-tools">
        <label class="search" style="flex:0 1 260px">${icon('search')}<input type="text" placeholder="ค้นหาชื่อยา" data-q></label>
        <select class="input" data-type style="width:220px"></select>
        <div class="seg" data-filt>${[['todo', 'ยังไม่ครบ'], ['ready', 'พร้อมบันทึก'], ['done', 'ตรวจแล้ว'], ['all', 'ทั้งหมด']].map(([k, l]) => html`<button type="button" data-k="${k}">${l}</button>`)}</div>
        <span class="small muted" style="margin-left:auto">ติ๊ก “ตรง” หรือใส่ค่าจริงเฉพาะช่องที่ไม่ตรง · Tab เลื่อนช่องถัดไป</span>
      </div>
      <div class="modal-b ins-body" data-b>${skelLines(6, 24)}</div>
      <div class="modal-f"><span class="small muted" style="margin-right:auto" data-foot></span><button type="button" class="btn ghost" data-close>ปิด (ร่างยังอยู่)</button><button type="button" class="btn primary" data-save>${icon('check')}<span data-save-l>บันทึก</span></button></div>`,
    async onMount(box, close) {
      const b = $('[data-b]', box);
      try { await loadMeds(); } catch { b.innerHTML = String(html`<p class="hint err">${icon('alertCircle')}โหลดคลังยาไม่สำเร็จ</p>`); return; }
      const t0 = task();
      if (!t0) return close();
      $('[data-h]', box).textContent = `ตารางตรวจ · ${medTitle(t0)}`;
      const types = [...new Set((t0.items || []).map((i) => i.medType).filter(Boolean))].sort();
      $('[data-type]', box).innerHTML = String(html`<option value="">ทุกประเภท</option>${types.map((x) => html`<option>${x}</option>`)}`);
      if (focus) view.q = (t0.items.find((i) => i.medId === focus)?.name || '');
      $('[data-q]', box).value = view.q;

      const visible = (t) => (t.items || []).filter((it) => {
        if (view.q && !it.name.toLowerCase().includes(view.q.toLowerCase())) return false;
        if (view.type && it.medType !== view.type) return false;
        const s = readiness(it).state;
        if (view.filter === 'todo') return s !== 'done' && s !== 'skip';
        if (view.filter === 'ready') return s === 'ready';
        if (view.filter === 'done') return s === 'done' || s === 'skip';
        return true;
      });
      const foot = () => {
        const t = task(); if (!t) return;
        const ready = (t.items || []).filter((it) => { const r = readiness(it); return r.stock || r.exp; });
        const s = mt.quarterlyStats(t);
        $('[data-sub]', box).textContent = `ตรวจครบ ${s.done}/${s.total} รายการ · Stock ${s.stockDone} · Expiry ${s.expiryDone}`;
        $('[data-foot]', box).textContent = ready.length ? `พร้อมบันทึก ${ready.length} รายการ` : 'กรอกให้ครบทุก Lot ของยาแต่ละตัวแล้วกดบันทึก';
        $('[data-save-l]', box).textContent = ready.length ? `บันทึก ${ready.length} รายการ` : 'บันทึก';
        $('[data-save]', box).disabled = !ready.length || t.status !== 'pending';
      };
      const draw = () => {
        const t = task(); if (!t) return close();
        const closed = t.status !== 'pending';
        box.querySelectorAll('[data-filt] [data-k]').forEach((x) => x.classList.toggle('on', x.dataset.k === view.filter));
        const list = visible(t);
        b.innerHTML = String(list.length ? html`<table class="table insx num">
          <thead><tr><th rowspan="2">ยา</th><th rowspan="2">Lot</th><th colspan="3" class="gs band s">${icon('bars', 'sm')}ตรวจ Stock</th><th colspan="3" class="ge band e">${icon('calendar', 'sm')}ตรวจ Expiry</th><th rowspan="2">สถานะ</th></tr>
          <tr><th class="r gs s">ในระบบ</th><th class="c s">ตรง</th><th class="s">จำนวนจริง (ถ้าไม่ตรง)</th><th class="ge e">ในระบบ</th><th class="c e">ตรง</th><th class="e">วันหมดอายุจริง (ถ้าไม่ตรง)</th></tr></thead>
          ${list.map((it) => group(it, closed))}</table>`
          : html`<p class="muted" style="padding:24px;text-align:center">${view.filter === 'todo' ? 'ตรวจครบทุกรายการแล้ว' : 'ไม่พบรายการ'}</p>`);
        paint(b);
        foot();
      };
      const redrawGroup = (medId) => {
        const t = task(); const it = t?.items.find((i) => i.medId === medId); const g = b.querySelector(`[data-mg="${medId}"]`);
        if (!it || !g) return draw();
        g.outerHTML = String(group(it, t.status !== 'pending'));
        paint(b.querySelector(`[data-mg="${medId}"]`));
        foot();
      };
      const status = (medId) => {
        const it = task()?.items.find((i) => i.medId === medId); const p = b.querySelector(`[data-st="${medId}"]`);
        if (!it || !p) return;
        const st2 = readiness(it).state; const [cls, label] = STATE[st2];
        p.className = `pill ${cls}`; p.textContent = label; p.closest('tbody').className = `mg ${st2}`;
        foot();
      };
      const split = (v) => v.split('|');
      // สีช่อง: คอลัมน์ Stock/Expiry · ติ๊กตรง = เขียว · ใส่ค่าจริง (ไม่ตรง) = ส้ม
      const tint = (tr, sec) => {
        const ok = tr.querySelector(`[data-${sec}-ok]`)?.checked, val = tr.querySelector(`[data-${sec}-v]`)?.value;
        tr.querySelectorAll(`td.${sec}`).forEach((td) => { td.classList.toggle('okd', !!ok); td.classList.toggle('diffd', !ok && !!val); });
      };
      function paint(scope) {
        if (!scope) return;
        scope.querySelectorAll('tbody.mg tr, tr').forEach((tr) => {
          const tds = [...tr.children];
          const si = tds.findIndex((td) => td.classList.contains('gs')), ei = tds.findIndex((td) => td.classList.contains('ge'));
          if (si >= 0) tds.slice(si, si + (tds[si].colSpan > 1 ? 1 : 3)).forEach((td) => td.classList.add('s'));
          if (ei >= 0) tds.slice(ei, ei + (tds[ei].colSpan > 1 ? 1 : 3)).forEach((td) => td.classList.add('e'));
          if (tr.closest('tbody')) { tint(tr, 's'); tint(tr, 'e'); }
        });
      }

      b.addEventListener('change', (e) => {
        const x = e.target;
        if (x.dataset.sOk || x.dataset.eOk) {
          const sec = x.dataset.sOk ? 's' : 'e'; const [medId, lotId] = split(x.dataset.sOk || x.dataset.eOk);
          const row = (D(medId)[sec][lotId] ||= {}); row.ok = x.checked;
          const inp = b.querySelector(`[data-${sec}-v="${medId}|${lotId}"]`); if (inp) { inp.disabled = x.checked; if (x.checked) inp.value = ''; }
          keep(); status(medId); tint(x.closest('tr'), sec);
        } else if (x.dataset.none) { D(x.dataset.none).none = x.checked; keep(); status(x.dataset.none); }
        else if (x.dataset.eV) { const [medId, lotId] = split(x.dataset.eV); (D(medId).e[lotId] ||= {}).v = x.value; keep(); status(medId); tint(x.closest('tr'), 'e'); }
        else if (x.dataset.f) { const [medId, k, key] = split(x.dataset.f); D(medId).found[k][key] = x.value; keep(); status(medId); }
      });
      b.addEventListener('input', (e) => {
        const x = e.target;
        if (x.dataset.sV) { x.value = x.value.replace(/\D/g, ''); const [medId, lotId] = split(x.dataset.sV); (D(medId).s[lotId] ||= {}).v = x.value; keep(); status(medId); tint(x.closest('tr'), 's'); }
        else if (x.dataset.f) { const [medId, k, key] = split(x.dataset.f); if (key === 'qty') x.value = x.value.replace(/\D/g, ''); D(medId).found[k][key] = x.value; keep(); status(medId); }
      });
      b.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-allok],[data-addf],[data-fx],[data-skip]'); if (!a) return;
        if (a.dataset.allok) {
          const medId = a.dataset.allok, d = D(medId);
          lotsOf(medById(medId)).forEach((l) => { (d.s[l.id] ||= {}).ok = true; (d.e[l.id] ||= {}).ok = true; });
          if (!lotsOf(medById(medId)).length) d.none = true;
          keep(); redrawGroup(medId);
        } else if (a.dataset.addf) { D(a.dataset.addf).found.push({ lotNo: '', expiry: '', qty: '' }); keep(); redrawGroup(a.dataset.addf); }
        else if (a.dataset.fx) { const [medId, k] = split(a.dataset.fx); D(medId).found.splice(+k, 1); keep(); redrawGroup(medId); }
        else if (a.dataset.skip) {
          busy(a, true, '...');
          try { await mt.saveInspectionBatch(taskId, [{ medId: a.dataset.skip, skip: true }], session.staff); setTimeout(draw, 400); }
          catch (err) { busy(a, false); toast('บันทึกไม่สำเร็จ', errMsg(err), 'err'); }
        }
      });
      $('[data-q]', box).addEventListener('input', (e) => { view.q = e.target.value.trim(); draw(); });
      $('[data-type]', box).onchange = (e) => { view.type = e.target.value; draw(); };
      $('[data-filt]', box).addEventListener('click', (e) => { const k = e.target.closest('[data-k]'); if (k) { view.filter = k.dataset.k; draw(); } });
      const saveBtn = $('[data-save]', box);
      saveBtn.onclick = async () => {
        if (saving) return;
        const t = task();
        const entries = [];
        for (const it of t.items || []) {
          const r = readiness(it); if (!r.stock && !r.exp) continue;
          const m = medById(it.medId), d = D(it.medId), lots = lotsOf(m);
          entries.push({
            medId: it.medId,
            ...(r.stock ? { stock: { lots: lots.map((l) => ({ lotId: l.id, lotNo: l.lotNo, expiry: l.expiry, sys: l.qty, ok: !!d.s[l.id]?.ok, actual: d.s[l.id]?.v })), found: d.found } } : {}),
            ...(r.exp ? { expiry: { lots: lots.map((l) => ({ lotId: l.id, lotNo: l.lotNo, sys: l.expiry, ok: !!d.e[l.id]?.ok, actual: d.e[l.id]?.v })) } } : {}),
          });
        }
        if (!entries.length) return;
        saving = true;
        busy(saveBtn, true, `กำลังบันทึก ${entries.length} รายการ...`);
        try {
          const r = await mt.saveInspectionBatch(taskId, entries, session.staff);
          entries.forEach((en) => { if (!r.failed.includes(en.medId)) delete draft[en.medId]; });
          keep();
          await loadMeds();
          toast(`บันทึกผลตรวจ ${r.saved} รายการ`, r.done ? 'ตรวจครบทุกรายการ — ปิด Card เป็น Completed แล้ว' : r.failed.length ? `ไม่สำเร็จ ${r.failed.length} รายการ ลองบันทึกอีกครั้ง` : 'ปรับคลังยาตามผลตรวจแล้ว', r.failed.length ? 'err' : 'ok', 5000);
          mt.refreshMedTasks({ force: true });
        } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ', errMsg(err), 'err', 6000); }
        saving = false;
        busy(saveBtn, false);
        setTimeout(() => { if (box.isConnected) draw(); }, 400); // รอ snapshot ของ Card
      };
      draw();
      if (focus) b.querySelector(`[data-mg="${focus}"] input:not([disabled])`)?.focus();
    },
  });
}

/* ---------------- Alert ---------------- */
function alertBody(body, t, ctx) {
  const closed = t.status !== 'pending';
  const items = t.items || [];
  const sec = (kind, title, ic) => {
    const list = items.filter((i) => i.kind === kind);
    if (!list.length) return '';
    return html`<div class="al-sec"><h3>${icon(ic, 'sm')}${title} <span class="muted">${list.length}</span></h3>${list.map((i) => html`
      <div class="al-row">
        <div style="min-width:0">
          <div style="font-weight:500">${i.name}</div>
          <div class="small muted num">${kind === 'low' ? `คงเหลือ ${num(i.qty)} ${i.unit} (ตอนแจ้งเตือน)${i.rop != null ? ` · จุดสั่งซื้อ ${num(i.rop)}` : ''}` : `${lotLabel(i)} · หมดอายุ ${dateShort(i.expiry)} · ${num(i.qty)} ${i.unit}`}</div>
          ${i.decision ? html`<div class="small muted">${i.by} · ${dateShort(i.at)} ${time(i.at)}${i.procId ? ' · อยู่ในรอบจัดซื้อแล้ว' : ''}</div>` : ''}
        </div>
        ${closed || i.procId
          ? html`<span class="pill ${i.decision === 'include' ? 'info' : ''}">${i.decision === 'include' ? 'Include in Next Procurement' : 'Do Not Include'}</span>`
          : html`<div class="tk-seg two" role="radiogroup" aria-label="Decision ${i.name}">
              <button type="button" role="radio" data-dec="include" data-key="${i.key}" class="${i.decision === 'include' ? 'on' : ''}" aria-checked="${i.decision === 'include'}">Include in Next Procurement</button>
              <button type="button" role="radio" data-dec="exclude" data-key="${i.key}" class="${i.decision === 'exclude' ? 'on' : ''}" aria-checked="${i.decision === 'exclude'}">Do Not Include</button></div>`}
      </div>`)}</div>`;
  };
  body.innerHTML = String(html`
    <div class="pb al-list">
      ${closed ? '' : html`<span class="hint">ตรวจ Stock / Lot จริงแล้วเลือก Decision ทีละรายการ — ระบบบันทึกทันที · ครบทุกรายการ Card ปิดเป็น Completed อัตโนมัติ</span>`}
      ${sec('low', 'Low Stock', 'bars')}
      ${sec('exp', 'Near Expiry', 'calendar')}
    </div>
    ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}</div>` : ''}`);
  let saving = false;
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dec]'); if (!b || saving) return;
    const it = items.find((i) => i.key === b.dataset.key);
    if (it?.decision === b.dataset.dec) return;
    saving = true;
    b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    try {
      const r = await mt.decideAlert(t.id, b.dataset.key, b.dataset.dec, session.staff);
      if (r.done) toast('ตัดสินใจครบทุกรายการ', 'ปิด Card เป็น Completed แล้ว');
    } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ', errMsg(err), 'err', 6000); ctx.rerender(); }
    saving = false;
  });
}

/* ---------------- Procurement ---------------- */
/** บรรทัดค่าแนะนำใต้ชื่อยาในรอบจัดซื้อ */
function sugLine(i) {
  const m = medById(i.medId);
  if (!m?.reorder) return '';
  const r = m.reorder;
  if (!r.target) return html`<div class="small muted">ไม่มีการจ่ายใน 52 สัปดาห์ · คงเหลือ ${num(m.qty)}</div>`;
  return html`<div class="small pr-sug"><span title="เป้าหมาย ${num(r.target)} − คงเหลือ ${num(m.qty)}">แนะนำ <b>${num(suggestQty(m))}</b></span> · ใช้ ~${r.avgWk.toFixed(1)}/สัปดาห์ · ROP ${num(r.rop)}</div>`;
}

function procurementBody(body, t, ctx) {
  const closed = t.status !== 'pending';
  // แบบร่างในหน้าจอ (ยังไม่บันทึก) — เริ่มใหม่เมื่อเปลี่ยน Card หรือมีรายการจาก Alert เพิ่มเข้ามา
  const sig = JSON.stringify((t.items || []).map((i) => i.id));
  if (ui.procFor !== t.id || ui.procSig !== sig) { ui.procDraft = (t.items || []).map((i) => ({ ...i, qty: i.qty ?? '' })); ui.procFor = t.id; ui.procSig = sig; ui.procDirty = false; }
  const d = ui.procDraft;
  const draw = () => {
    body.innerHTML = String(html`
      <div class="pb">
        ${d.length ? html`<div class="pr-list">${d.map((i, k) => html`<div class="pr-row">
          <div style="min-width:0;flex:1">
            <div style="font-weight:500">${i.name}</div>
            ${(i.reasons || []).length ? html`<div class="small muted">${i.source === 'alert' ? 'จาก Alert: ' : ''}${i.reasons.join(' · ')}</div>` : html`<div class="small muted">${i.source === 'rop' ? 'ถึงจุดสั่งซื้อ' : 'เพิ่มเอง'}</div>`}
            ${sugLine(i)}
          </div>
          ${closed ? html`<span class="num">${i.qty !== null && i.qty !== '' ? `${num(i.qty)} ${i.unit}` : '-'}</span>`
            : html`<span class="unit-input" style="height:36px;width:130px"><input type="text" inputmode="numeric" placeholder="จำนวน" value="${i.qty}" data-pq="${k}" aria-label="จำนวนที่ต้องการ ${i.name}"><span>${i.unit}</span></span>
              <button type="button" class="btn icon ghost" aria-label="เอา ${i.name} ออก" data-px="${k}">${icon('x')}</button>`}
        </div>`)}</div>` : html`<p class="small muted">ยังไม่มีรายการ — รายการที่เลือก “Include in Next Procurement” จาก Inventory Alert จะเข้ามาอัตโนมัติ${closed ? '' : ' หรือเพิ่มเองด้านล่าง'}</p>`}
        ${closed ? '' : html`<div style="display:flex;gap:8px;flex-wrap:wrap"><select class="input" data-padd style="flex:1;min-width:200px"><option value="">+ เพิ่มยา...</option></select><button type="button" class="btn" data-prop hidden></button></div>`}
        ${closed ? html`<div class="tk-sug done">${icon('checkCircle', 'sm')} ส่งรายการให้ฝ่ายจัดซื้อแล้ว · ${t.sentBy || '-'} · ${dateShort(t.sentAt)} ${time(t.sentAt)}</div>`
          : html`<label class="sent-c"><input type="checkbox" data-sent><span><b>ส่งรายการให้ฝ่ายจัดซื้อแล้ว</b><br><span class="small muted">ติ๊กแล้ว Card ปิดเป็น Completed ทันที (ไม่ต้องรอสั่งซื้อ/รับยา)</span></span></label>`}
      </div>
      ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}</div>`
        : html`<div class="pf"><span class="small muted" style="margin-right:auto;align-self:center" data-dirty>${ui.procDirty ? 'มีการแก้ไขที่ยังไม่บันทึก' : ''}</span><button type="button" class="btn" data-psave>บันทึกรายการ</button></div>`}`);
    if (closed) return;
    const sel = $('[data-padd]', body);
    const hadMeds = !!meds;
    const row = (m, source) => ({ id: `m_${m.id}`, medId: m.id, name: m.name, unit: m.unit || '', qty: String(suggestQty(m) || ''), note: '', reasons: [], source, alertKeys: [] });
    loadMeds(false).then((list) => {
      if (!body.isConnected) return;
      const have = new Set(d.map((i) => i.medId));
      sel.insertAdjacentHTML('beforeend', String(html`${list.filter((m) => m.active && !have.has(m.id)).map((m) => html`<option value="${m.id}">${m.name} · คงเหลือ ${m.qty} ${m.unit || ''}${m.reorder ? ` · แนะนำสั่ง ${suggestQty(m)}` : ''}</option>`)}`));
      // เติมจำนวนแนะนำให้รายการที่ยังว่าง
      let filled = 0;
      d.forEach((i) => { if (i.qty === '' || i.qty == null) { const q = suggestQty(medById(i.medId)); if (q) { i.qty = String(q); filled++; } } });
      if (filled) ui.procDirty = true;
      if (filled || !hadMeds) return draw(); // วาดใหม่ให้เห็นค่าแนะนำ (ครั้งเดียว)
      // ยาที่ถึงจุดสั่งซื้อแต่ยังไม่อยู่ในรอบนี้
      const due = list.filter((m) => m.active && !have.has(m.id) && (medStatus(m).low || medStatus(m).out) && suggestQty(m) > 0);
      const b = $('[data-prop]', body);
      if (due.length) {
        b.hidden = false; b.innerHTML = String(html`${icon('plus', 'sm')}เพิ่มยาที่ถึงจุดสั่งซื้อ (${due.length})`);
        b.onclick = () => { due.forEach((m) => d.push(row(m, 'rop'))); ui.procDirty = true; draw(); };
      }
    }).catch(() => {});
    sel.onchange = () => {
      const m = medById(sel.value); if (!m) return;
      d.push(row(m, 'manual'));
      ui.procDirty = true; draw();
    };
    body.querySelectorAll('[data-pq]').forEach((inp) => inp.addEventListener('input', () => {
      inp.value = inp.value.replace(/\D/g, ''); d[+inp.dataset.pq].qty = inp.value; ui.procDirty = true;
      $('[data-dirty]', body).textContent = 'มีการแก้ไขที่ยังไม่บันทึก';
    }));
    body.querySelectorAll('[data-px]').forEach((b) => (b.onclick = () => { d.splice(+b.dataset.px, 1); ui.procDirty = true; draw(); }));
    const saveBtn = $('[data-psave]', body);
    saveBtn.onclick = async () => {
      busy(saveBtn, true, 'กำลังบันทึก...');
      try { await mt.saveProcurement(t.id, d, false, session.staff); ui.procDirty = false; toast('บันทึกรายการจัดซื้อแล้ว', `${d.length} รายการ`); }
      catch (e) { console.error(e); toast('บันทึกไม่สำเร็จ', errMsg(e), 'err'); }
      busy(saveBtn, false);
      $('[data-dirty]', body) && ($('[data-dirty]', body).textContent = ui.procDirty ? 'มีการแก้ไขที่ยังไม่บันทึก' : '');
    };
    const sent = $('[data-sent]', body);
    sent.onchange = async () => {
      if (!sent.checked) return;
      const ok = await confirmDialog({
        title: 'ส่งรายการให้ฝ่ายจัดซื้อแล้ว?',
        message: `${medTitle(t)} · ${d.length} รายการ — Card จะปิดเป็น Completed และแก้ไขรายการไม่ได้อีก`,
        okText: 'ยืนยัน ส่งแล้ว',
      });
      if (!ok) { sent.checked = false; return; }
      try { await mt.saveProcurement(t.id, d, true, session.staff); ui.procFor = null; toast('ปิดงานแล้ว', `${medTitle(t)} · ส่งให้ฝ่ายจัดซื้อแล้ว`); ctx.close(); }
      catch (e) { console.error(e); sent.checked = false; toast('บันทึกไม่สำเร็จ', errMsg(e), 'err'); }
    };
  };
  draw();
}

export const medSortDate = (t) => toDate(t.createdAt) || new Date(0);
