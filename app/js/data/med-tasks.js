// งานยา (Task 2) ใน Task Center — collection ใหม่ `tasks` และ `taskMeta/alerts`
//   quarterly   : Quarterly Full Stock Inspection (id quarterly_YYYY-Qn) — ตรวจ Stock + Expiry ราย Lot ทุกรายการ
//   alert       : Alert-triggered Inspection — Low Stock / Near Expiry → Include in Next Procurement / Do Not Include
//   procurement : Medication Procurement Cycle (id procurement_YYYY-MM) — รวมรายการ แล้วติ๊ก "ส่งให้ฝ่ายจัดซื้อแล้ว"
// status: 'pending' | 'completed' · Card ที่ปิดแล้วแก้ไม่ได้ (ตรวจใน transaction)
// แอปไม่มี server ตั้งเวลา → สร้าง Card ตามรอบเมื่อมีผู้ใช้เปิดแอปในช่วงของรอบนั้น (doc id ตามรอบ กันสร้างซ้ำ)
import { fb } from '../core/firebase.js';
import { daysTo, medStatus } from '../core/clinical.js';
import { suggestQty } from '../core/safety-stock.js';
import { LOW_STOCK, EXPIRY_WARN_DAYS, QUARTERLY_INSPECTION_DAY, PROCUREMENT_MONTHS } from '../config.js';
import * as api from './api.js';

const db = () => fb().db;
const ts = (d) => fb().firebase.firestore.Timestamp.fromDate(d);
const col = () => db().collection('tasks');
const metaRef = () => db().collection('taskMeta').doc('alerts');
const pad = (n) => String(n).padStart(2, '0');
const nowIso = () => new Date().toISOString();
const fail = (code, msg) => Object.assign(new Error(msg), { code });
export const TASK_OPEN = 'pending';
const SYSTEM = 'ระบบ (อัตโนมัติ)';

/** ฟังงานยาทั้งหมดแบบ real-time (คลังยาเป็นคลังรวม ไม่แยก location) */
export function watchMedTasks(onData, onError) {
  return col().onSnapshot(
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (e) => { console.error('watchMedTasks', e); onError && onError(e); });
}

/* ---------------- รอบงาน ---------------- */
const lastDay = (y, m) => new Date(y, m, 0).getDate();
/** รอบ Quarterly ที่เปิดอยู่วันนี้ (วันที่ 23 – สิ้นเดือนของ มี.ค./มิ.ย./ก.ย./ธ.ค.) หรือ null */
export function quarterlyWindow(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth() + 1;
  if (m % 3 !== 0 || d.getDate() < QUARTERLY_INSPECTION_DAY) return null;
  return { id: `quarterly_${y}-Q${m / 3}`, period: `${y}-Q${m / 3}`, startDate: `${y}-${pad(m)}-${pad(QUARTERLY_INSPECTION_DAY)}`, dueDate: `${y}-${pad(m)}-${lastDay(y, m)}` };
}
/** รอบจัดซื้อที่เปิดอยู่วันนี้ (ทั้งเดือนของเดือนที่กำหนด) หรือ null */
export function procurementWindow(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth() + 1;
  if (!PROCUREMENT_MONTHS.includes(m)) return null;
  return { id: `procurement_${y}-${pad(m)}`, period: `${y}-${pad(m)}`, startDate: `${y}-${pad(m)}-01`, dueDate: `${y}-${pad(m)}-${lastDay(y, m)}` };
}

async function createOnce(win, build) {
  const ref = col().doc(win.id);
  if ((await ref.get()).exists) return false;
  const data = await build();
  return db().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    tx.set(ref, { ...data, period: win.period, startDate: win.startDate, dueDate: win.dueDate, status: TASK_OPEN, createdAt: ts(new Date()), createdBy: SYSTEM });
    return true;
  });
}

/** สร้าง Card ตามรอบ (ถ้ายังไม่มี) — เรียกตอนเปิดแอป */
export async function ensureScheduledTasks() {
  const q = quarterlyWindow(), p = procurementWindow();
  if (q) {
    await createOnce(q, async () => {
      // Fixed Inspection List = ยาทุกรายการที่ใช้งาน (ไม่รวม Inactive) ใน HQ Inventory ณ วันที่สร้าง Card
      const meds = await api.listMedicines({ refresh: true });
      return { type: 'quarterly', items: meds.filter((m) => m.active).map((m) => ({ medId: m.id, name: m.name || '', unit: m.unit || '', medType: m.type || '', stock: null, expiry: null, skipped: false })) };
    });
  }
  if (p) await createOnce(p, async () => ({ type: 'procurement', items: [], sent: false }));
}

/* ---------------- Alert-triggered Inspection ---------------- */
/** Alert ปัจจุบันจากคลังยา (คงเหลือ ≤ จุดสั่งซื้อ หรือหมด, Lot หมดอายุภายใน EXPIRY_WARN_DAYS วัน) */
export function currentAlerts(meds) {
  const out = [];
  for (const m of meds) {
    if (!m.active) continue; // ยา Inactive ไม่สร้าง Alert
    const st = medStatus(m);
    if (st.out || st.low) out.push({ key: `low:${m.id}`, kind: 'low', medId: m.id, name: m.name || '', unit: m.unit || '', qty: m.qty, rop: m.reorder?.rop ?? LOW_STOCK });
    for (const l of m.lots || []) {
      if (!(l.qty > 0) || !l.expiry) continue;
      const d = daysTo(l.expiry);
      if (d !== null && d <= EXPIRY_WARN_DAYS) out.push({ key: `exp:${m.id}:${l.id}`, kind: 'exp', medId: m.id, name: m.name || '', unit: m.unit || '', qty: l.qty, lotId: l.id, lotNo: l.lotNo || '', expiry: l.expiry });
    }
  }
  return out;
}

let syncing = null;
/**
 * ตรวจ Alert แล้วสร้าง/เพิ่มรายการใน Card — กันซ้ำด้วย taskMeta/alerts.keys (Alert ที่สร้างงานแล้ว)
 * Alert ที่หายไป (เติมยา/ตัดยาออกแล้ว) ถูกลบจาก keys → ถ้ากลับมาเข้าเกณฑ์ใหม่จะสร้างงานใหม่
 * มี Card ที่ยังไม่ปิด → เพิ่มรายการเข้าใบเดิม · ไม่มี → สร้างใบใหม่
 */
export function syncAlerts() {
  if (!syncing) syncing = doSyncAlerts().finally(() => { syncing = null; });
  return syncing;
}
async function doSyncAlerts() {
  const meds = await api.listMedicines({ refresh: true });
  const alerts = currentAlerts(meds);
  const usable = new Set(meds.filter((m) => m.active).map((m) => m.id));
  return db().runTransaction(async (tx) => {
    const meta = (await tx.get(metaRef())).data() || {};
    const keys = { ...(meta.keys || {}) };
    let openId = meta.openCardId || null;
    let open = null;
    if (openId) {
      const s = await tx.get(col().doc(openId));
      open = s.exists && s.data().status === TASK_OPEN ? s.data() : null;
    }
    const live = new Set(alerts.map((a) => a.key));
    let changed = false;
    for (const k of Object.keys(keys)) if (!live.has(k)) { delete keys[k]; changed = true; }
    const fresh = alerts.filter((a) => !keys[a.key]);
    // ยาที่ถูกตั้ง Inactive/ลบ → เอาออกจาก Card ที่เปิดอยู่ (ยกเว้นที่เข้ารอบจัดซื้อแล้ว) · ไม่เหลือรายการ = ปิด Card
    if (open) {
      const kept = open.items.filter((i) => i.procId || usable.has(i.medId));
      if (kept.length !== open.items.length) {
        const now = new Date();
        open = { ...open, items: kept };
        if (!kept.length && !fresh.length) {
          tx.update(col().doc(openId), { items: kept, status: 'completed', closedAt: ts(now), closedBy: SYSTEM, updatedAt: ts(now) });
          open = null;
        } else if (!fresh.length) {
          const done = kept.every((i) => i.decision);
          tx.update(col().doc(openId), { items: kept, updatedAt: ts(now), ...(done ? { status: 'completed', closedAt: ts(now), closedBy: SYSTEM } : {}) });
        }
      }
    }
    if (fresh.length) {
      const now = new Date();
      const items = fresh.map((a) => ({ ...a, decision: null, note: '', at: null, by: '', procId: null }));
      if (open) {
        const have = new Set(open.items.filter((i) => !i.decision).map((i) => i.key));
        tx.update(col().doc(openId), { items: [...open.items, ...items.filter((i) => !have.has(i.key))], updatedAt: ts(now) });
      } else {
        openId = `alert_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${Date.now().toString(36)}`;
        tx.set(col().doc(openId), { type: 'alert', status: TASK_OPEN, items, createdAt: ts(now), createdBy: SYSTEM, updatedAt: ts(now) });
      }
      fresh.forEach((a) => { keys[a.key] = openId; });
      changed = true;
    }
    if (changed || (meta.openCardId || null) !== openId) tx.set(metaRef(), { keys, openCardId: openId, updatedAt: ts(new Date()) });
    return fresh.length;
  });
}

/* ---------------- การ Completed ---------------- */
export const quarterlyItemDone = (i) => i.skipped || (!!i.stock && !!i.expiry);
function isComplete(type, items) {
  if (type === 'quarterly') return items.length > 0 && items.every(quarterlyItemDone);
  if (type === 'alert') return items.length > 0 && items.every((i) => i.decision);
  return false; // procurement ปิดเมื่อติ๊กส่งแล้วเท่านั้น
}

/** แก้รายการใน Card (transaction) แล้วปิด Card อัตโนมัติเมื่อครบเงื่อนไข */
async function updateItems(taskId, fn, staff) {
  const ref = col().doc(taskId);
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    const t = s.data();
    if (t.status !== TASK_OPEN) throw fail('closed', 'Card นี้ปิดงานแล้ว');
    const items = fn(t.items.map((i) => ({ ...i })), t);
    const now = new Date();
    const done = isComplete(t.type, items);
    tx.update(ref, { items, updatedAt: ts(now), updatedBy: staff.name, ...(done ? { status: 'completed', closedAt: ts(now), closedBy: staff.name } : {}) });
    return { done };
  });
}
async function assertOpen(taskId) {
  const s = await col().doc(taskId).get();
  if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
  if (s.data().status !== TASK_OPEN) throw fail('closed', 'Card นี้ปิดงานแล้ว');
  return s.data();
}

/* ---------------- Quarterly: บันทึกผลตรวจ ---------------- */
/**
 * ผลตรวจ Stock ของยา 1 รายการ — lots: [{ lotId, lotNo, expiry, sys, ok, actual }]
 * found: Lot ที่พบจริงแต่ไม่มีในระบบ [{ lotNo, expiry, qty }]
 * จำนวนไม่ตรง → ปรับ Lot ในคลังยาเป็นจำนวนจริง (Correction Amount = จริง − ระบบ) แล้วบันทึกผลใน Card
 */
export async function saveStockCheck(taskId, medId, { lots, found = [] }, staff) {
  const t = await assertOpen(taskId);
  if (t.items.find((i) => i.medId === medId)?.stock) throw fail('done', 'ตรวจ Stock รายการนี้แล้ว');
  const rows = lots.map((l) => {
    const actual = l.ok ? l.sys : Number(l.actual);
    return { lotId: l.lotId, lotNo: l.lotNo || '', expiry: l.expiry || '', sys: l.sys, actual, diff: actual - l.sys };
  });
  for (const r of rows) if (r.diff) await api.updateLot(medId, r.lotId, { qty: r.actual }, staff, 'Quarterly Inspection');
  const added = [];
  for (const f of found) {
    const { lotId } = await api.addLot(medId, { lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) }, staff, 'Quarterly Inspection');
    added.push({ lotId, lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) });
  }
  const stock = { at: nowIso(), by: staff.name, lots: rows, found: added, discrepancy: rows.some((r) => r.diff) || added.length > 0 };
  return updateItems(taskId, (items) => items.map((i) => (i.medId === medId ? { ...i, stock } : i)), staff);
}

/**
 * ผลตรวจ Expiry ราย Lot — lots: [{ lotId, lotNo, sys, ok, actual }]
 * ไม่ตรง → แก้วันหมดอายุของ Lot นั้นในคลังยา แล้วบันทึกผลใน Card
 */
export async function saveExpiryCheck(taskId, medId, { lots }, staff) {
  const t = await assertOpen(taskId);
  if (t.items.find((i) => i.medId === medId)?.expiry) throw fail('done', 'ตรวจ Expiry รายการนี้แล้ว');
  const rows = lots.map((l) => {
    const actual = l.ok ? l.sys : l.actual;
    return { lotId: l.lotId, lotNo: l.lotNo || '', sys: l.sys || '', actual: actual || '', changed: !l.ok && actual !== l.sys };
  });
  for (const r of rows) if (r.changed) await api.updateLot(medId, r.lotId, { expiry: r.actual }, staff, 'Quarterly Inspection');
  const expiry = { at: nowIso(), by: staff.name, lots: rows, discrepancy: rows.some((r) => r.changed) };
  return updateItems(taskId, (items) => items.map((i) => (i.medId === medId ? { ...i, expiry } : i)), staff);
}

/**
 * บันทึกผลตรวจหลายรายการพร้อมกัน (ตารางตรวจ) — entries: [{ medId, stock?, expiry?, skip? }]
 *   stock : { lots: [{ lotId, lotNo, expiry, sys, ok, actual }], found: [{ lotNo, expiry, qty }] }
 *   expiry: { lots: [{ lotId, lotNo, sys, ok, actual }] }
 * ปรับคลังยาทีละ Lot (จำนวน + วันหมดอายุใน transaction เดียว) แล้วเขียนผลลง Card ครั้งเดียว
 * คืน { done, saved, failed: [medId] }
 */
export async function saveInspectionBatch(taskId, entries, staff) {
  const t = await assertOpen(taskId);
  const results = {};
  const failed = [];
  for (const e of entries) {
    const it = t.items.find((i) => i.medId === e.medId);
    if (!it) continue;
    if (e.skip) { results[e.medId] = { skipped: true, skippedAt: nowIso(), skippedBy: staff.name }; continue; }
    try {
      const at = nowIso();
      const sRows = e.stock && !it.stock ? e.stock.lots.map((l) => {
        const actual = l.ok ? l.sys : Number(l.actual);
        return { lotId: l.lotId, lotNo: l.lotNo || '', expiry: l.expiry || '', sys: l.sys, actual, diff: actual - l.sys };
      }) : null;
      const eRows = e.expiry && !it.expiry ? e.expiry.lots.map((l) => {
        const actual = l.ok ? l.sys : l.actual;
        return { lotId: l.lotId, lotNo: l.lotNo || '', sys: l.sys || '', actual: actual || '', changed: !l.ok && actual !== l.sys };
      }) : null;
      const ids = new Set([...(sRows || []).filter((r) => r.diff).map((r) => r.lotId), ...(eRows || []).filter((r) => r.changed).map((r) => r.lotId)]);
      for (const lotId of ids) {
        const s = sRows?.find((r) => r.lotId === lotId && r.diff);
        const x = eRows?.find((r) => r.lotId === lotId && r.changed);
        await api.updateLot(e.medId, lotId, { ...(s ? { qty: s.actual } : {}), ...(x ? { expiry: x.actual } : {}) }, staff, 'Quarterly Inspection');
      }
      const added = [];
      if (sRows) {
        for (const f of e.stock.found || []) {
          const { lotId } = await api.addLot(e.medId, { lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) }, staff, 'Quarterly Inspection');
          added.push({ lotId, lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) });
        }
      }
      results[e.medId] = {
        ...(sRows ? { stock: { at, by: staff.name, lots: sRows, found: added, discrepancy: sRows.some((r) => r.diff) || added.length > 0 } } : {}),
        ...(eRows ? { expiry: { at, by: staff.name, lots: eRows, discrepancy: eRows.some((r) => r.changed) } } : {}),
      };
    } catch (err) { console.error('inspection', e.medId, err); failed.push(e.medId); }
  }
  const saved = Object.keys(results).length;
  if (!saved) return { done: false, saved, failed };
  const r = await updateItems(taskId, (items) => items.map((i) => (results[i.medId] ? { ...i, ...results[i.medId] } : i)), staff);
  return { ...r, saved, failed };
}

/** ยาที่ถูกลบออกจากคลังแล้ว → ข้ามรายการ (ไม่นับใน Completion Rate) */
export function skipQuarterlyItem(taskId, medId, staff) {
  return updateItems(taskId, (items) => items.map((i) => (i.medId === medId ? { ...i, skipped: true, skippedAt: nowIso(), skippedBy: staff.name } : i)), staff);
}

/** KPI สำหรับ QA & RM: Inspection Completion Rate + Discrepancy (Stock / Expiry Date) */
export function quarterlyStats(t) {
  const items = (t.items || []).filter((i) => !i.skipped);
  const done = items.filter(quarterlyItemDone).length;
  return {
    total: items.length, done,
    stockDone: items.filter((i) => i.stock).length, expiryDone: items.filter((i) => i.expiry).length,
    rate: items.length ? Math.round((done / items.length) * 1000) / 10 : 0,
    stockDisc: items.filter((i) => i.stock?.discrepancy).length,
    expiryDisc: items.filter((i) => i.expiry?.discrepancy).length,
  };
}

/* ---------------- Alert: Decision ---------------- */
/** decision: 'include' | 'exclude' — รายการที่ถูกดึงไปรอบจัดซื้อแล้วเปลี่ยนไม่ได้ */
export async function decideAlert(taskId, key, decision, staff) {
  const r = await updateItems(taskId, (items) => items.map((i) => {
    if (i.key !== key) return i;
    if (i.procId) throw fail('locked', 'รายการนี้อยู่ในรอบจัดซื้อแล้ว');
    return { ...i, decision, at: nowIso(), by: staff.name };
  }), staff);
  if (decision === 'include') await pullIncludes().catch((e) => console.error('pullIncludes', e));
  return r;
}

/* ---------------- Procurement ---------------- */
const REASON = { low: 'Low Stock', exp: 'Near Expiry' };
/**
 * ดึงรายการที่เลือก Include in Next Procurement (ยังไม่เข้ารอบใด) ไปไว้ใน Card จัดซื้อที่เปิดอยู่ล่าสุด
 * ยาเดียวกันรวมเป็นแถวเดียว (เก็บเหตุผลทุก Alert) · ไม่มีรอบที่เปิดอยู่ → รอรอบถัดไป
 */
export async function pullIncludes() {
  const [procSnap, alertSnap] = await Promise.all([
    col().where('type', '==', 'procurement').where('status', '==', TASK_OPEN).get(),
    col().where('type', '==', 'alert').get(),
  ]);
  const proc = procSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
  const srcIds = alertSnap.docs.filter((d) => (d.data().items || []).some((i) => i.decision === 'include' && !i.procId)).map((d) => d.id);
  if (!proc || !srcIds.length) return 0;
  const meds = await api.listMedicines().catch(() => []);
  const procRef = col().doc(proc.id);
  return db().runTransaction(async (tx) => {
    const ps = await tx.get(procRef);
    const srcs = await Promise.all(srcIds.map((id) => tx.get(col().doc(id))));
    if (!ps.exists || ps.data().status !== TASK_OPEN) return 0;
    const items = (ps.data().items || []).map((i) => ({ ...i, reasons: [...(i.reasons || [])] }));
    let n = 0;
    const writes = [];
    for (const s of srcs) {
      const a = s.data();
      let touched = false;
      const aItems = (a.items || []).map((i) => {
        if (i.decision !== 'include' || i.procId) return i;
        touched = true; n++;
        const reason = REASON[i.kind] + (i.kind === 'exp' ? ` (Lot ${i.lotNo || '-'} หมดอายุ ${i.expiry})` : ` (คงเหลือ ${i.qty} ${i.unit}${i.rop != null ? ` · จุดสั่งซื้อ ${i.rop}` : ''})`);
        const row = items.find((x) => x.medId === i.medId);
        if (row) { if (!row.reasons.includes(reason)) row.reasons.push(reason); row.alertKeys = [...(row.alertKeys || []), i.key]; }
        // จำนวนเริ่มต้น = ระดับเป้าหมาย − คงเหลือ (แก้ได้ในรอบจัดซื้อ)
        else items.push({ id: `p_${i.medId}`, medId: i.medId, name: i.name, unit: i.unit, qty: suggestQty(meds.find((m) => m.id === i.medId)) || null, note: '', reasons: [reason], source: 'alert', alertKeys: [i.key] });
        return { ...i, procId: proc.id };
      });
      if (touched) writes.push([col().doc(s.id), { items: aItems }]);
    }
    if (!n) return 0;
    tx.update(procRef, { items, updatedAt: ts(new Date()) });
    writes.forEach(([ref, d]) => tx.update(ref, d));
    return n;
  });
}

/**
 * บันทึกรายการจัดซื้อ — items: [{ id, medId, name, unit, qty, note, reasons, source, alertKeys }]
 * sent = true → ติ๊ก "ส่งรายการให้ฝ่ายจัดซื้อแล้ว" → Completed ทันที (ไม่ต้องรอสั่งซื้อ/รับยา)
 */
export async function saveProcurement(taskId, items, sent, staff) {
  const ref = col().doc(taskId);
  const clean = items.map((i) => ({
    id: i.id, medId: i.medId || '', name: i.name || '', unit: i.unit || '',
    qty: i.qty === '' || i.qty === null || i.qty === undefined ? null : Number(i.qty),
    note: i.note || '', reasons: i.reasons || [], source: i.source || 'manual', alertKeys: i.alertKeys || [],
  }));
  await db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    if (s.data().status !== TASK_OPEN) throw fail('closed', 'Card นี้ปิดงานแล้ว');
    const now = new Date();
    tx.update(ref, {
      items: clean, updatedAt: ts(now), updatedBy: staff.name,
      ...(sent ? { sent: true, sentAt: ts(now), sentBy: staff.name, status: 'completed', closedAt: ts(now), closedBy: staff.name } : {}),
    });
  });
}

/**
 * เอายา Inactive ออกจาก Quarterly Inspection ที่ยังเปิดอยู่ (เก็บไว้เฉพาะรายการที่บันทึกผลตรวจไปแล้ว)
 * เหลือแต่รายการที่ตรวจครบ → ปิด Card เป็น Completed
 */
export async function pruneInactiveFromInspections() {
  const [meds, snap] = await Promise.all([api.listMedicines(), col().where('type', '==', 'quarterly').where('status', '==', TASK_OPEN).get()]);
  const inactive = new Set(meds.filter((m) => !m.active).map((m) => m.id));
  if (!inactive.size) return 0;
  let n = 0;
  for (const d of snap.docs) {
    if (!(d.data().items || []).some((i) => inactive.has(i.medId) && !i.stock && !i.expiry)) continue;
    await db().runTransaction(async (tx) => {
      const s = await tx.get(d.ref);
      if (!s.exists || s.data().status !== TASK_OPEN) return;
      const items = s.data().items.filter((i) => !inactive.has(i.medId) || i.stock || i.expiry);
      n += s.data().items.length - items.length;
      const now = new Date();
      const done = isComplete('quarterly', items);
      tx.update(d.ref, { items, updatedAt: ts(now), ...(done ? { status: 'completed', closedAt: ts(now), closedBy: SYSTEM } : {}) });
    });
  }
  return n;
}

/** งานตามรอบ + Alert — เรียกตอนเปิดแอปและหลังสต็อกเปลี่ยน (รับยา/จ่ายยา/บันทึกการรักษา) */
let lastRun = 0;
export async function refreshMedTasks({ force = false } = {}) {
  if (!force && Date.now() - lastRun < 5000) return;
  lastRun = Date.now();
  try { await ensureScheduledTasks(); } catch (e) { console.error('ensureScheduledTasks', e); }
  try { await syncAlerts(); } catch (e) { console.error('syncAlerts', e); }
  try { await pruneInactiveFromInspections(); } catch (e) { console.error('pruneInactive', e); }
  try { await pullIncludes(); } catch (e) { console.error('pullIncludes', e); }
}
