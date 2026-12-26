// Task Center — งานยา (Task 2): card + panel ของ Stock Inspection / Inventory Alert / Procurement
import { html, icon, $, toast, busy, confirmDialog, openLayer, skelLines } from '../core/ui.js';
import { session } from '../core/session.js';
import { href } from '../core/router.js';
import { dateShort, dateChip, time, toDate, num } from '../core/format.js';
import { isExpiredLot } from '../core/lots.js';
import { suggestQty } from '../core/safety-stock.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';
import { openCloseWithRemark, remainingHtml } from './proc-close.js';

export const MED_KINDS = ['quarterly', 'alert', 'procurement'];
export const KIND_LABEL = { quarterly: 'Stock Inspection', alert: 'Inventory Alert', procurement: 'Procurement' };

const thMonth = (period, month = 'long') => { const [y, m] = String(period).split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month, year: 'numeric' }); };
const quarterLabel = (period) => { const [y, q] = String(period).split('-Q'); return `Q${q}/${Number(y) + 543}`; };
export function medTitle(t) {
  // Card เดิมรายไตรมาส (period YYYY-Qn) ยังแสดงชื่อเดิม
  if (t.kind === 'quarterly') return String(t.period).includes('-Q') ? `Quarterly Inspection ${quarterLabel(t.period)}` : `Monthly Inspection ${thMonth(t.period, 'short')}`;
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
  } else if (t.rawStatus === 'sent') {
    const pr = mt.procProgress(t);
    lines = [['ฝ่ายจัดซื้อ', `ส่งแล้ว ${dateShort(t.sentAt)}`, 'c-ok'], ['รับยาเข้า', pr.recv.total ? `${pr.recv.done}/${pr.recv.total} รายการ` : 'ไม่มี', pr.recv.done === pr.recv.total ? 'c-ok' : 'c-wait'], ['จ่ายให้ site', pr.sites.total ? `${pr.sites.done}/${pr.sites.total} site` : 'ไม่มี', pr.sites.done === pr.sites.total ? 'c-ok' : 'c-wait']];
    foot = ['รับยาเข้า + จ่ายให้ site ครบ → ปิดงานอัตโนมัติ', 'c-mute'];
  } else {
    const it = t.items || [];
    lines = [['รายการ', `${it.length} รายการ${it.some((i) => i.source === 'alert') ? ` · จาก Alert ${it.filter((i) => i.source === 'alert').length}` : ''}`, it.length ? '' : 'c-wait'], ['ฝ่ายจัดซื้อ', t.sent ? `ส่งแล้ว ${dateShort(t.sentAt)}` : 'ยังไม่ส่ง', t.sent ? 'c-ok' : 'c-wait']];
    foot = [t.sent ? `ส่งโดย ${t.sentBy || '-'}` : 'เปิดใบสั่งยา กรอก แล้วส่งให้ฝ่ายจัดซื้อ', 'c-mute'];
  }
  if (closed) foot = [`ปิด ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}`, 'c-mute'];
  const due = closed ? html`<span class="due ${t.closedWithRemark ? 'c-wait' : 'c-ok'}">${t.closedWithRemark ? 'Completed with Remark' : 'Completed'}</span>`
    : t.rawStatus === 'sent' ? html`<span class="due c-info">ส่งแล้ว</span>`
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
/** ใช้ข้อมูลคลังยาล่าสุดเสมอ (cache ใน api ถูกล้างเมื่อสต็อกเปลี่ยน) — วาดใหม่เฉพาะเมื่อข้อมูลเปลี่ยน */
function freshMeds(body, draw) {
  const old = meds;
  loadMeds(false).then((m) => { if (m !== old && body.isConnected) draw(); }).catch(() => {});
}
const medById = (id) => meds?.find((m) => m.id === id);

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
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tk-type ${t.kind}">${KIND_LABEL[t.kind]}</span><span class="small ${closed ? 'c-ok' : t.rawStatus === 'sent' ? 'c-info' : 'c-mute'}" style="font-weight:500">${closed ? (t.closedWithRemark ? 'Completed with Remark' : 'Completed') : t.rawStatus === 'sent' ? 'ส่งฝ่ายจัดซื้อแล้ว' : 'Pending'}</span></div>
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

/* ---------------- Stock Inspection ---------------- */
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
 * ร่างจำค่าในระบบตอนที่ติ๊ก/กรอก (sys) — ค่าล่าสุดเปลี่ยนไปแล้ว = ล้างช่องนั้นให้นับใหม่ (reconcile)
 * แก้ไขผลที่บันทึกแล้วได้จนกว่า Card จะปิด (draft.edit) — กรอกเฉพาะ Lot ที่จะแก้ ผลเดิมอยู่จนกว่าจะบันทึก
 * กรอกค้างไว้ได้ (เก็บร่างในเครื่อง) · กด “บันทึก” ครั้งเดียว = บันทึกทุกยาที่กรอกครบ */
const draftKey = (id) => `pgfa-insp:${id}`;
function openInspectTable(taskId, ctx, { focus = '' } = {}) {
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(draftKey(taskId)) || '{}'); } catch { draft = {}; }
  const keep = () => { try { localStorage.setItem(draftKey(taskId), JSON.stringify(draft)); } catch { /* เต็ม */ } };
  const D = (medId) => (draft[medId] ||= { s: {}, e: {}, found: [], none: false });
  const view = { q: '', filter: focus ? 'all' : 'todo', type: '' };
  let saving = false, body0 = null;
  const task = () => ctx.getTask(taskId);

  /* ---- สถานะของยา 1 รายการ ---- */
  const lotsOf = (m) => (m ? m.lots.filter((l) => l.qty > 0) : []);
  const touched = (row) => !!row && (!!row.ok || (row.v ?? '') !== '');
  const editing = (it, d) => !!d?.edit && !it.skipped && !!(it.stock || it.expiry);
  /** Lot ที่กรอกได้ · ตอนแก้ไขรวม Lot ที่เคยนับได้ 0 (อาจถูกตัดออกจากคลังแล้ว) */
  function lotsFor(it, m, d) {
    if (!m || !editing(it, d)) return lotsOf(m);
    const prev = [...(it.stock?.lots || []), ...(it.stock?.found || [])];
    const ids = new Set(prev.map((l) => l.lotId));
    const cur = m.lots.filter((l) => l.qty > 0 || ids.has(l.id));
    const gone = prev.filter((p) => !m.lots.some((l) => l.id === p.lotId))
      .map((p) => ({ id: p.lotId, lotNo: p.lotNo, expiry: it.expiry?.lots.find((x) => x.lotId === p.lotId)?.actual || p.expiry, qty: 0 }));
    return [...cur, ...gone];
  }
  const sysOf = (l, sec) => (sec === 's' ? l.qty : l.expiry || '');
  /** บันทึกร่าง 1 ช่อง พร้อมค่าในระบบที่ผู้ตรวจเห็นตอนนั้น */
  function setDraft(medId, sec, lotId, patch) {
    const row = Object.assign((D(medId)[sec][lotId] ||= {}), patch);
    const it = task()?.items.find((i) => i.medId === medId);
    const l = it && lotsFor(it, medById(medId), D(medId)).find((x) => x.id === lotId);
    if (l) row.sys = sysOf(l, sec);
    delete row.was;
    body0?.querySelector(`[data-was="${sec}|${medId}|${lotId}"]`)?.remove();
  }
  /** เทียบร่างกับคลังยาล่าสุด: ค่าในระบบเปลี่ยนหลังกรอก → ล้างช่อง เก็บ was = ค่าเดิมไว้แจ้ง (null = ร่างรุ่นเก่า ไม่รู้ค่าเดิม) · คืน medId ที่ต้องนับใหม่ */
  function reconcile() {
    const out = new Set();
    for (const it of task()?.items || []) {
      const d = draft[it.medId], m = medById(it.medId);
      if (!d || !m) continue;
      for (const sec of ['s', 'e']) {
        if ((sec === 's' ? it.stock : it.expiry) && !editing(it, d)) continue;
        for (const l of lotsFor(it, m, d)) {
          const row = d[sec][l.id];
          if (!touched(row) || row.sys === sysOf(l, sec)) continue;
          d[sec][l.id] = { was: row.sys ?? null };
          out.add(it.medId);
        }
      }
    }
    if (out.size) keep();
    return out;
  }
  const wasNote = (row, sec, medId, l) => (row.was === undefined ? '' : html`<div class="small c-warn" data-was="${sec}|${medId}|${l.id}">${row.was === null ? 'ร่างเดิม กรุณาตรวจอีกครั้ง'
    : sec === 's' ? `สต็อกเปลี่ยน ${num(row.was)} → ${num(l.qty)} กรุณานับใหม่` : `วันหมดอายุเปลี่ยนจาก ${row.was ? dateShort(row.was) : '-'} กรุณาตรวจใหม่`}</div>`);
  const foundOk = (d) => d.found.every((f) => f.expiry && Number(f.qty) > 0);
  function readiness(it) {
    const m = medById(it.medId), d = D(it.medId), lots = lotsOf(m);
    if (it.skipped) return { stock: false, exp: false, state: 'skip' };
    if (!m) return { stock: false, exp: false, state: it.stock && it.expiry ? 'done' : 'gone' };
    const ed = editing(it, d), all = lotsFor(it, m, d);
    const stockReady = it.stock ? ed && foundOk(d) && (d.found.length > 0 || all.some((l) => touched(d.s[l.id]))) : foundOk(d) && (lots.length ? lots.every((l) => d.s[l.id]?.ok || (d.s[l.id]?.v ?? '') !== '') : d.none || d.found.length > 0);
    const expReady = it.expiry ? ed && all.some((l) => l.qty > 0 && touched(d.e[l.id])) : (lots.length ? lots.every((l) => d.e[l.id]?.ok || d.e[l.id]?.v) : stockReady || !!it.stock);
    const some = Object.keys(d.s).length || Object.keys(d.e).length || d.found.length || d.none;
    const state = it.stock && it.expiry && !ed ? 'done' : stockReady || expReady ? 'ready' : [d.s, d.e].some((x) => Object.values(x).some((r) => r.was !== undefined)) ? 'stale' : ed ? 'edit' : some || it.stock || it.expiry ? 'part' : 'todo';
    return { stock: stockReady, exp: expReady, state };
  }
  const STATE = { done: ['ok', 'ตรวจครบแล้ว'], ready: ['info', 'พร้อมบันทึก'], part: ['warn', 'ยังกรอกไม่ครบ'], stale: ['warn', 'ข้อมูลเปลี่ยน · ตรวจใหม่'], edit: ['warn', 'กำลังแก้ไข'], todo: ['', 'ยังไม่ตรวจ'], skip: ['', 'ข้าม'], gone: ['danger', 'ยาถูกลบจากคลัง'] };

  /* ---- วาดแถวของยา 1 รายการ (tbody ต่อยา: ชื่อยา/สถานะ rowspan ทุก Lot) ---- */
  function group(it, closed) {
    const m = medById(it.medId), d = D(it.medId), ed = !closed && !!m && editing(it, d), lots = ed ? lotsFor(it, m, d) : lotsOf(m);
    const r = readiness(it);
    const unit = it.unit || m?.unit || '';
    const sDone = ed ? null : it.stock, eDone = ed ? null : it.expiry;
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
            <td><span class="unit-input mini"><input type="text" inputmode="numeric" data-s-v="${it.medId}|${l.id}" value="${ds.ok ? '' : ds.v ?? ''}" placeholder="ถ้าไม่ตรง" ${ds.ok || lock ? 'disabled' : ''}><span>${unit}</span></span>${wasNote(ds, 's', it.medId, cur)}</td>`;
      const expCells = eDone
        ? html`<td class="ge">${er?.sys ? dateShort(er.sys) : '-'}</td><td class="c">${er && !er.changed ? html`<span class="c-ok">${icon('check', 'sm')}</span>` : ''}</td><td class="${er?.changed ? 'c-warn' : ''}">${er ? html`<b>${er.actual ? dateShort(er.actual) : '-'}</b>${er.changed ? ' (แก้แล้ว)' : ''}` : '-'}</td>`
        : !(cur?.qty > 0) ? html`<td class="ge muted">-</td><td></td><td></td>`
          : html`<td class="ge" style="${isExpiredLot(cur) ? 'color:var(--expired);font-weight:500' : ''}">${cur.expiry ? dateShort(cur.expiry) : '-'}</td>
            <td class="c"><input type="checkbox" class="okx" data-e-ok="${it.medId}|${l.id}" ${de.ok ? 'checked' : ''} ${lock ? 'disabled' : ''} aria-label="Expiry ${lotLabel(l)} ตรง"></td>
            <td><input class="input num mini" type="date" data-e-v="${it.medId}|${l.id}" value="${de.ok ? '' : de.v || ''}" ${de.ok || lock ? 'disabled' : ''} aria-label="วันหมดอายุจริง ${lotLabel(l)}">${wasNote(de, 'e', it.medId, cur)}</td>`;
      rows.push({ cls: '', cells: html`<td>${lotLabel(l)}</td>${stockCells}${expCells}` });
    }
    if (!list.length && ed) rows.push({ cls: '', cells: html`<td colspan="7" class="muted">ระบบไม่มียาคงเหลือ — ถ้าพบยาจริงกด “พบ Lot เพิ่ม”</td>` });
    else if (!list.length && !sDone) {
      rows.push({ cls: '', cells: html`<td colspan="7" class="muted"><label class="okc"><input type="checkbox" class="okx" data-none="${it.medId}" ${d.none ? 'checked' : ''} ${lock ? 'disabled' : ''}>ระบบไม่มียาคงเหลือ — ตรวจแล้วไม่มียาจริง</label></td>` });
    }
    if (!sDone && !lock) {
      d.found.forEach((f, k) => rows.push({ cls: 'found', cells: html`
        <td><input class="input mini" placeholder="Lot No (ว่าง = รันเลข)" value="${f.lotNo}" data-f="${it.medId}|${k}|lotNo" aria-label="Lot No ที่พบเพิ่ม"></td>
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
      ${ed ? html`<div class="small muted">กรอกเฉพาะ Lot ที่จะแก้</div><button type="button" class="btn ghost sm" data-unedit="${it.medId}">${icon('x', 'sm')}ยกเลิกแก้ไข</button>`
        : !lock && !it.skipped && (sDone || eDone) ? html`<button type="button" class="btn ghost sm" data-edit="${it.medId}" title="แก้ไขผลที่บันทึกแล้ว (ได้จนกว่า Card จะปิด)">${icon('edit', 'sm')}แก้ไข</button>` : ''}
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
      body0 = b;
      reconcile();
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
        if (view.filter === 'done') return s === 'done' || s === 'skip' || editing(it, D(it.medId));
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
          setDraft(medId, sec, lotId, { ok: x.checked, ...(x.checked ? { v: '' } : {}) });
          const inp = b.querySelector(`[data-${sec}-v="${medId}|${lotId}"]`); if (inp) { inp.disabled = x.checked; if (x.checked) inp.value = ''; }
          keep(); status(medId); tint(x.closest('tr'), sec);
        } else if (x.dataset.none) { D(x.dataset.none).none = x.checked; keep(); status(x.dataset.none); }
        else if (x.dataset.eV) { const [medId, lotId] = split(x.dataset.eV); setDraft(medId, 'e', lotId, { v: x.value }); keep(); status(medId); tint(x.closest('tr'), 'e'); }
        else if (x.dataset.f) { const [medId, k, key] = split(x.dataset.f); D(medId).found[k][key] = x.value; keep(); status(medId); }
      });
      b.addEventListener('input', (e) => {
        const x = e.target;
        if (x.dataset.sV) { x.value = x.value.replace(/\D/g, ''); const [medId, lotId] = split(x.dataset.sV); setDraft(medId, 's', lotId, { v: x.value }); keep(); status(medId); tint(x.closest('tr'), 's'); }
        else if (x.dataset.f) { const [medId, k, key] = split(x.dataset.f); if (key === 'qty') x.value = x.value.replace(/\D/g, ''); D(medId).found[k][key] = x.value; keep(); status(medId); }
      });
      b.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-allok],[data-addf],[data-fx],[data-skip],[data-edit],[data-unedit]'); if (!a || saving) return;
        if (a.dataset.edit) { D(a.dataset.edit).edit = true; keep(); redrawGroup(a.dataset.edit); return; }
        if (a.dataset.unedit) {
          const medId = a.dataset.unedit, d = D(medId), it = task()?.items.find((i) => i.medId === medId);
          d.edit = false;
          if (it?.stock) Object.assign(d, { s: {}, found: [], none: false });
          if (it?.expiry) d.e = {};
          keep(); redrawGroup(medId); return;
        }
        if (a.dataset.allok) {
          const medId = a.dataset.allok, d = D(medId);
          lotsOf(medById(medId)).forEach((l) => { setDraft(medId, 's', l.id, { ok: true, v: '' }); setDraft(medId, 'e', l.id, { ok: true, v: '' }); });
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
        saving = true;
        busy(saveBtn, true, 'กำลังตรวจสต็อกล่าสุด...');
        const end = () => { saving = false; busy(saveBtn, false); };
        // มีการจ่าย/รับยาหลังจากที่นับ → ยานั้นไม่บันทึก ให้นับใหม่ (ยาอื่นบันทึกต่อ)
        let stale;
        try { await loadMeds(); stale = reconcile(); }
        catch (err) { console.error(err); end(); toast('บันทึกไม่สำเร็จ', 'โหลดสต็อกล่าสุดไม่ได้ — ร่างยังอยู่ ลองอีกครั้ง', 'err', 6000); return; }
        const showStale = () => {
          view.filter = 'todo'; view.q = ''; view.type = '';
          $('[data-q]', box).value = ''; $('[data-type]', box).value = '';
          const names = [...stale].map((id) => medById(id)?.name).filter(Boolean);
          toast(`ข้อมูลเปลี่ยนหลังตรวจ ${stale.size} รายการ — ยังไม่บันทึก`, `กรุณาตรวจใหม่: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` (+${names.length - 3})` : ''}`, 'err', 9000);
        };
        const t = task();
        if (!t || t.status !== 'pending') { end(); draw(); return; }
        const entries = [];
        for (const it of t.items || []) {
          const r = readiness(it); if (!r.stock && !r.exp) continue;
          const m = medById(it.medId), d = D(it.medId), ed = editing(it, d);
          // ผลที่บันทึกแล้ว → ส่งเฉพาะ Lot ที่แก้
          const pick = (saved, sec) => (saved ? lotsFor(it, m, d).filter((l) => touched(d[sec][l.id]) && (sec === 's' || l.qty > 0)) : lotsOf(m));
          entries.push({
            medId: it.medId, edit: ed,
            ...(r.stock ? { stock: { lots: pick(it.stock, 's').map((l) => ({ lotId: l.id, lotNo: l.lotNo, expiry: l.expiry, sys: l.qty, ok: !!d.s[l.id]?.ok, actual: d.s[l.id]?.v })), found: d.found } } : {}),
            ...(r.exp ? { expiry: { lots: pick(it.expiry, 'e').map((l) => ({ lotId: l.id, lotNo: l.lotNo, sys: l.expiry, ok: !!d.e[l.id]?.ok, actual: d.e[l.id]?.v })) } } : {}),
          });
        }
        if (!entries.length) { end(); if (stale.size) showStale(); draw(); return; }
        busy(saveBtn, false); busy(saveBtn, true, `กำลังบันทึก ${entries.length} รายการ...`);
        try {
          const r = await mt.saveInspectionBatch(taskId, entries, session.staff);
          // ล้างร่างเฉพาะส่วนที่บันทึกแล้ว (อีกส่วนที่ยังกรอกไม่ครบ/ต้องนับใหม่ยังอยู่)
          entries.forEach((en) => {
            if (r.failed.includes(en.medId)) return;
            const d = D(en.medId);
            if (en.stock) Object.assign(d, { s: {}, found: [], none: false });
            if (en.expiry) d.e = {};
            // ยังมีช่องที่ต้องตรวจใหม่ (ข้อมูลเปลี่ยน) → อยู่ในโหมดแก้ไขต่อ
            d.edit = !!en.edit && [d.s, d.e].some((x) => Object.values(x).some((r2) => r2.was !== undefined));
          });
          keep();
          await loadMeds();
          reconcile().forEach((id) => stale.add(id));
          r.stale.forEach((id) => stale.add(id));
          const failN = r.failed.filter((id) => !stale.has(id)).length;
          if (r.saved || failN) toast(`บันทึกผลตรวจ ${r.saved} รายการ`, r.done ? 'ตรวจครบทุกรายการ — ปิด Card เป็น Completed แล้ว' : failN ? `ไม่สำเร็จ ${failN} รายการ ลองบันทึกอีกครั้ง` : 'ปรับคลังยาตามผลตรวจแล้ว', failN ? 'err' : 'ok', 5000);
          if (stale.size) showStale();
          mt.refreshMedTasks({ force: true });
        } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ', errMsg(err), 'err', 6000); }
        end();
        setTimeout(() => { if (box.isConnected) draw(); }, 400); // รอ snapshot ของ Card
      };
      draw();
      if (focus) b.querySelector(`[data-mg="${focus}"] input:not([disabled])`)?.focus();
    },
  });
}

/* ---------------- Alert ---------------- */
/** จุดสั่งซื้อของรายการ Near Expiry — Card เก่าไม่ได้เก็บไว้ จึงอ่านจากข้อมูลยาปัจจุบัน */
const expRop = (i) => i.rop ?? medById(i.medId)?.reorder?.rop ?? null;
/** รายละเอียด Near Expiry ของยา 1 ตัว (lots = รายการทุก Lot ของยานั้น): 1 Lot 1 บรรทัด · คงเหลือรวม · หักทุก Lot แล้วเทียบจุดสั่งซื้อ */
function expLine(lots) {
  const i = lots[0], total = i.total ?? medById(i.medId)?.qty, rop = expRop(i);
  const lotLines = lots.map((l) => html`<span style="color:var(--warn);font-weight:600">${lotLabel(l)} · หมดอายุ ${dateShort(l.expiry)} · จำนวน ${num(l.qty)} ${l.unit}${l.decision ? ' (ตอนตัดสินใจ)' : ''}</span>`);
  const parts = [];
  if (total != null) parts.push(`คงเหลือ ${num(total)} ${i.unit}`);
  if (rop != null) parts.push(`จุดสั่งซื้อ ${num(rop)}`);
  const line = html`${lotLines.map((l, k) => (k ? html`<br>${l}` : l))}${parts.length ? html`<br>${parts.join(' · ')}` : ''}`;
  if (total == null || rop == null) return line;
  const expQty = lots.reduce((s, l) => s + (l.qty || 0), 0);
  const left = Math.max(0, total - expQty), below = left <= rop;
  return html`${line}<br>หักที่หมดอายุแล้วเหลือ ${num(left)} ${i.unit} <span class="pill ${below ? 'warn' : 'ok'}">${below ? 'ต่ำกว่าจุดสั่งซื้อ' : 'สูงกว่าจุดสั่งซื้อ'}</span>`;
}
/** รวมรายการ Near Expiry ของยาเดียวกันเป็นแถวเดียว (Low Stock มีแถวเดียวต่อยาอยู่แล้ว) */
function alertRows(list, kind) {
  if (kind !== 'exp') return list.map((i) => ({ ...i, keys: [i.key], lots: [i] }));
  const by = new Map();
  list.forEach((i) => { if (!by.has(i.medId)) by.set(i.medId, []); by.get(i.medId).push(i); });
  return [...by.values()].map((lots) => {
    const decs = new Set(lots.map((l) => l.decision || ''));
    const last = lots.filter((l) => l.at).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    return { ...lots[0], keys: lots.map((l) => l.key), lots,
      decision: decs.size === 1 ? lots[0].decision : undefined,
      by: last?.by, at: last?.at, procId: lots.find((l) => l.procId)?.procId };
  });
}
function alertBody(body, t, ctx) {
  const closed = t.status !== 'pending';
  const items = t.items || [];
  const sec = (kind, title, ic) => {
    const list = items.filter((i) => i.kind === kind);
    if (!list.length) return '';
    const rows = alertRows(list, kind);
    return html`<div class="al-sec"><h3>${icon(ic, 'sm')}${title} <span class="muted">${rows.length}</span></h3>${rows.map((i) => html`
      <div class="al-row">
        <div style="min-width:0">
          <div style="font-weight:500">${i.name}</div>
          <div class="small muted num">${kind === 'low' ? `คงเหลือ ${num(i.qty)} ${i.unit}${i.decision ? ' (ตอนตัดสินใจ)' : ''}${i.rop != null ? ` · จุดสั่งซื้อ ${num(i.rop)}` : ''}` : expLine(i.lots)}</div>
          ${i.decision ? html`<div class="small muted">${i.by} · ${dateShort(i.at)} ${time(i.at)}${i.procId ? ' · อยู่ในรอบจัดซื้อแล้ว' : ''}</div>` : ''}
        </div>
        ${closed || i.procId
          ? html`<span class="pill ${i.decision === 'include' ? 'info' : ''}">${i.decision === 'include' ? 'Include in Next Procurement' : 'Do Not Include'}</span>`
          : html`<div class="tk-seg two" role="radiogroup" aria-label="Decision ${i.name}">
              <button type="button" role="radio" data-dec="include" data-key="${i.keys.join('|')}" class="${i.decision === 'include' ? 'on' : ''}" aria-checked="${i.decision === 'include'}">Include in Next Procurement</button>
              <button type="button" role="radio" data-dec="exclude" data-key="${i.keys.join('|')}" class="${i.decision === 'exclude' ? 'on' : ''}" aria-checked="${i.decision === 'exclude'}">Do Not Include</button></div>`}
      </div>`)}</div>`;
  };
  const draw = () => { body.innerHTML = String(html`
    <div class="pb al-list">
      ${closed ? '' : html`<span class="hint">ตรวจ Stock / Lot จริงแล้วเลือก Decision ทีละรายการ — ระบบบันทึกทันที · ครบทุกรายการ Card ปิดเป็น Completed อัตโนมัติ</span>`}
      ${items.length ? '' : html`<p class="small muted" style="margin:0">ทุกรายการพ้นเกณฑ์แจ้งเตือนแล้ว (สต็อกเปลี่ยน หรือยาถูกปิดใช้งาน) — ระบบปิด Card ให้อัตโนมัติ</p>`}
      ${sec('low', 'Low Stock', 'bars')}
      ${sec('exp', 'Near Expiry', 'calendar')}
    </div>
    ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}</div>` : ''}`); };
  draw();
  // Card เก่าไม่มีคงเหลือรวม / จุดสั่งซื้อ → อ่านจากคลังยา
  freshMeds(body, draw);
  let saving = false;
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dec]'); if (!b || saving) return;
    const keys = b.dataset.key.split('|');
    if (keys.every((k) => items.find((i) => i.key === k)?.decision === b.dataset.dec)) return;
    saving = true;
    b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    try {
      const r = await mt.decideAlert(t.id, keys, b.dataset.dec, session.staff);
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
  // แนะนำเป็นหน่วยสั่ง (ปัดขึ้นตามขนาดบรรจุ) ให้ตรงกับจำนวนในใบสั่งยา
  const p = m.purchase || {}, size = p.packSize || 1, q = suggestQty(m);
  const sug = size > 1 ? `${num(Math.ceil(q / size))} ${p.packUnit || ''}` : `${num(q)} ${m.unit || ''}`;
  return html`<div class="small pr-sug"><span title="เป้าหมาย ${num(r.target)} − คงเหลือ ${num(m.qty)} ${m.unit || ''}">แนะนำ <b>${sug.trim()}</b></span> · ใช้ ~${r.avgWk.toFixed(1)} ${m.unit || ''}/สัปดาห์ · ROP ${num(r.rop)}</div>`;
}

function procurementBody(body, t, ctx) {
  const closed = t.status !== 'pending', sent = t.rawStatus === 'sent';
  const it = t.items || [];
  // qty ของ Card ที่บันทึกจากหน้าใบสั่งยา (orderSheet) เป็นหน่วยสั่ง · Card เดิมเป็นหน่วยสต็อก
  const unitOf = (i) => (t.orderSheet ? t.priceSnap?.[i.medId]?.packUnit || medById(i.medId)?.purchase?.packUnit || i.unit : i.unit);
  const siteN = new Set(it.flatMap((i) => Object.keys(i.sites || {}))).size;
  const pr = sent || (closed && t.sitesSnap) ? mt.procProgress(t) : null;
  const draw = () => {
    body.innerHTML = String(html`
      <div class="pb">
        ${sent ? html`
          <div class="pr-prog">
            <a class="pr-step${pr.recv.done === pr.recv.total ? ' ok' : ''}" href="${href('procurement-receive', { id: t.id })}">${icon('download')}<span><b>รับยาเข้า</b><small>${pr.recv.total ? `${pr.recv.done}/${pr.recv.total} รายการ (ส่วนซื้อของ HDQ)` : 'ไม่มีส่วนซื้อของ HDQ'}</small></span>${icon('chevronRight', 'sm')}</a>
            <a class="pr-step${pr.sites.done === pr.sites.total ? ' ok' : ''}" href="${href('procurement-distribute', { id: t.id })}">${icon('upload')}<span><b>จ่ายให้ site</b><small>${pr.sites.total ? `${pr.sites.done}/${pr.sites.total} site` : 'ไม่มีของต้องส่ง site'}</small></span>${icon('chevronRight', 'sm')}</a>
          </div>
          <p class="small muted" style="margin:0">ทำอันไหนก่อนก็ได้ · ครบทั้งสองอย่าง Card ปิดเป็น Completed อัตโนมัติ</p>
          <button type="button" class="btn ghost sm" style="align-self:flex-start" data-closeremark>${icon('edit', 'sm')}ปิดงาน · Completed with Remark…</button>` : ''}
        ${t.closedWithRemark ? html`<div class="pc-done">${icon('alertCircle', 'sm')}<div><b>Completed with Remark</b> · ${t.closeRemark || '-'}${remainingHtml(t, t.closeRemaining || { recv: [], dist: [] }, medById)}</div></div>` : ''}
        <a class="btn ${sent ? '' : 'primary'}" style="align-self:flex-start" href="${href('procurement', { id: t.id })}">${icon('list')}${closed || sent ? 'ดูใบสั่งยา' : 'เปิดใบสั่งยา'}</a>
        ${closed || sent ? '' : html`<p class="small muted" style="margin:0">กรอกจำนวนซื้อ / เบิกจาก HDQ ของทุก site แล้วกด "ส่งให้ฝ่ายจัดซื้อ" ในหน้าใบสั่งยา</p>`}
        ${it.length ? html`<div class="pr-list">${it.map((i) => html`<div class="pr-row">
          <div style="min-width:0;flex:1">
            <div style="font-weight:500">${i.name}</div>
            ${(i.reasons || []).length ? html`<div class="small muted">${i.source === 'alert' ? 'จาก Alert: ' : ''}${i.reasons.join(' · ')}</div>` : html`<div class="small muted">${i.source === 'rop' ? 'ถึงจุดสั่งซื้อ' : 'เพิ่มเอง'}</div>`}
            ${closed || sent ? '' : sugLine(i)}
          </div>
          <span class="num" style="text-align:right">${i.qty ? `HDQ ${num(i.qty)} ${unitOf(i)}` : html`<span class="muted">HDQ –</span>`}${Object.keys(i.sites || {}).length ? html`<br><span class="small muted">+ ${Object.keys(i.sites).length} site</span>` : ''}</span>
        </div>`)}</div>` : html`<p class="small muted">ยังไม่มีรายการ — รายการที่เลือก “Include in Next Procurement” จาก Inventory Alert จะเข้ามาอัตโนมัติ${closed ? '' : ' หรือกรอกในใบสั่งยา'}</p>`}
        ${it.length ? html`<p class="small muted" style="margin:0">${it.length} รายการ${siteN ? ` · มีจำนวนของ site อื่น ${siteN} site` : ''}</p>` : ''}
        ${closed || sent ? html`<div class="tk-sug done">${icon('checkCircle', 'sm')} ส่งรายการให้ฝ่ายจัดซื้อแล้ว · ${t.sentBy || '-'} · ${dateShort(t.sentAt)} ${time(t.sentAt)}</div>` : ''}
      </div>
      ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}</div>` : ''}`);
  };
  body.addEventListener('click', (e) => { if (e.target.closest('[data-closeremark]')) openCloseWithRemark(t, medById, () => ctx.close()); });
  draw();
  // ค่าแนะนำ / หน่วยสั่ง ต้องใช้ข้อมูลยา
  freshMeds(body, draw);
}

export const medSortDate = (t) => toDate(t.createdAt) || new Date(0);
