// งานยา (Task 2) ใน Task Center — collection ใหม่ `tasks` และ `taskMeta/alerts`
//   quarterly   : Monthly Full Stock Inspection (id inspection_YYYY-MM) — ตรวจ Stock + Expiry ราย Lot ทุกรายการ
//                 เดิมตรวจรายไตรมาส (id quarterly_YYYY-Qn) — คง type 'quarterly' ไว้ให้ใช้กับประวัติ/Dashboard เดิมได้
//   alert       : Alert-triggered Inspection — Low Stock / Near Expiry → Include in Next Procurement / Do Not Include
//   procurement : Medication Procurement Cycle (id procurement_YYYY-MM) — รวมรายการ แล้วติ๊ก "ส่งให้ฝ่ายจัดซื้อแล้ว"
//                 ใบสั่งยาหลาย site: ส่งแล้วเป็น 'sent' → รับยาเข้า + จ่ายให้ site ครบ → 'completed' (ดู Procurement หลาย site)
// status: 'pending' | 'sent' (procurement เท่านั้น) | 'completed' · Card ที่ปิดแล้วแก้ไม่ได้ (ตรวจใน transaction)
// แอปไม่มี server ตั้งเวลา → สร้าง Card ตามรอบเมื่อมีผู้ใช้เปิดแอปในช่วงของรอบนั้น (doc id ตามรอบ กันสร้างซ้ำ)
import { fb } from '../core/firebase.js';
import { daysTo, medStatus } from '../core/clinical.js';
import { suggestQty } from '../core/safety-stock.js';
import { LOW_STOCK, EXPIRY_WARN_DAYS, QUARTERLY_INSPECTION_DAY, PROCUREMENT_MONTHS, PROC_DEFAULT_SITES } from '../config.js';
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
/** รอบตรวจคลังยาที่เปิดอยู่วันนี้ (วันที่ 23 – สิ้นเดือน ทุกเดือน) หรือ null · legacyId = Card รายไตรมาสเดิมของเดือนเดียวกัน (มีแล้วไม่สร้างซ้ำ) */
export function inspectionWindow(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth() + 1;
  if (d.getDate() < QUARTERLY_INSPECTION_DAY) return null;
  return { id: `inspection_${y}-${pad(m)}`, period: `${y}-${pad(m)}`, legacyId: m % 3 === 0 ? `quarterly_${y}-Q${m / 3}` : '', startDate: `${y}-${pad(m)}-${pad(QUARTERLY_INSPECTION_DAY)}`, dueDate: `${y}-${pad(m)}-${lastDay(y, m)}` };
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
  if (win.legacyId && (await col().doc(win.legacyId).get()).exists) return false;
  const data = await build();
  return db().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    tx.set(ref, { ...data, period: win.period, startDate: win.startDate, dueDate: win.dueDate, status: TASK_OPEN, createdAt: ts(new Date()), createdBy: SYSTEM });
    return true;
  });
}

/** สร้าง Card ตามรอบ (ถ้ายังไม่มี) — เรียกตอนเปิดแอป */
export async function ensureScheduledTasks() {
  const q = inspectionWindow(), p = procurementWindow();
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
      if (d !== null && d <= EXPIRY_WARN_DAYS) out.push({ key: `exp:${m.id}:${l.id}`, kind: 'exp', medId: m.id, name: m.name || '', unit: m.unit || '', qty: l.qty, total: m.qty, lotId: l.id, lotNo: l.lotNo || '', expiry: l.expiry, rop: m.reorder?.rop ?? LOW_STOCK });
    }
  }
  return out;
}

let syncing = null, syncAgain = null;
/**
 * ตรวจ Alert แล้วสร้าง/เพิ่มรายการใน Card — กันซ้ำด้วย taskMeta/alerts.keys (Alert ที่สร้างงานแล้ว)
 * Alert ที่หายไป (เติมยา/ตัดยาออกแล้ว) ถูกลบจาก keys → ถ้ากลับมาเข้าเกณฑ์ใหม่จะสร้างงานใหม่
 * มี Card ที่ยังไม่ปิด → เพิ่มรายการเข้าใบเดิม · ไม่มี → สร้างใบใหม่
 * รายการใน Card ที่ยังไม่ตัดสินใจ → ปรับตัวเลขตามสต็อกล่าสุด · พ้นเกณฑ์แล้ว = เอาออก (ที่ตัดสินใจแล้วคงค่าเดิมไว้เป็นหลักฐาน)
 * เรียกซ้ำระหว่างที่กำลังตรวจ → ตรวจใหม่อีกรอบหลังจบ (รอบแรกอาจอ่านสต็อกก่อนเปลี่ยน)
 */
export function syncAlerts() {
  if (!syncing) { syncing = doSyncAlerts().finally(() => { syncing = null; }); return syncing; }
  if (!syncAgain) syncAgain = syncing.catch(() => {}).then(() => { syncAgain = null; return syncAlerts(); });
  return syncAgain;
}
async function doSyncAlerts() {
  const meds = await api.listMedicines({ refresh: true });
  const alerts = currentAlerts(meds);
  const usable = new Set(meds.filter((m) => m.active).map((m) => m.id));
  const byKey = new Map(alerts.map((a) => [a.key, a]));
  // คำนวณจุดสั่งซื้อไม่ได้ (โหลดยอดใช้ไม่สำเร็จ) → ยังสรุปไม่ได้ว่า Low Stock พ้นเกณฑ์ ไม่แตะรายการนั้น
  const noRop = new Set(meds.filter((m) => !m.reorder).map((m) => m.id));
  const LIVE = ['name', 'unit', 'qty', 'total', 'rop', 'lotNo', 'expiry'];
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
    // ยาที่ถูกตั้ง Inactive/ลบ หรือพ้นเกณฑ์แล้ว → เอาออกจาก Card ที่เปิดอยู่ (ยกเว้นที่เข้ารอบจัดซื้อแล้ว) · ไม่เหลือรายการ = ปิด Card
    if (open) {
      let updated = false;
      const kept = open.items.filter((i) => i.procId || (usable.has(i.medId) && (i.decision || byKey.has(i.key) || (i.kind === 'low' && noRop.has(i.medId))))).map((i) => {
        const a = byKey.get(i.key);
        if (i.decision || !a || (i.kind === 'low' && noRop.has(i.medId)) || LIVE.every((f) => a[f] === i[f])) return i;
        updated = true;
        return { ...i, ...a };
      });
      if (updated || kept.length !== open.items.length) {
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

/* ---------------- Stock Inspection: บันทึกผลตรวจ ---------------- */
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
  for (const r of rows) if (r.diff) await api.updateLot(medId, r.lotId, { qty: r.actual }, staff, 'Stock Inspection');
  const added = [];
  for (const f of found) {
    const { lotId, lotNo } = await api.addLot(medId, { lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) }, staff, 'Stock Inspection');
    added.push({ lotId, lotNo, expiry: f.expiry, qty: Number(f.qty) });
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
  for (const r of rows) if (r.changed) await api.updateLot(medId, r.lotId, { expiry: r.actual }, staff, 'Stock Inspection');
  const expiry = { at: nowIso(), by: staff.name, lots: rows, discrepancy: rows.some((r) => r.changed) };
  return updateItems(taskId, (items) => items.map((i) => (i.medId === medId ? { ...i, expiry } : i)), staff);
}

/* แก้ไขผลตรวจที่บันทึกแล้ว: rows = เฉพาะ Lot ที่แก้ · ids = { [lotId เดิม]: lotId ใหม่ } (Lot ที่เคยนับได้ 0 แล้วถูกตัดออก → เพิ่มกลับ)
 * ยอดระบบตอนแก้ถูกปรับตามผลเดิมไปแล้ว → sys = ยอดตอนแก้ − ส่วนต่างเดิม เพื่อให้ diff เทียบกับยอดก่อนตรวจเสมอ */
function mergeStock(prev, rows, added, ids, meta) {
  let found = (prev.found || []).map((f) => ({ ...f }));
  const lots = (prev.lots || []).map((l) => ({ ...l }));
  for (const r of rows) {
    const lotId = ids[r.lotId] || r.lotId;
    const f = found.find((x) => x.lotId === r.lotId), p = lots.find((x) => x.lotId === r.lotId);
    if (f) { f.qty += r.diff; f.lotId = lotId; }
    else if (p) { const sys = r.sys - (p.diff || 0); Object.assign(p, { lotId, sys, actual: r.actual, diff: r.actual - sys }); }
    else lots.push(r);
  }
  found = found.filter((f) => f.qty > 0).concat(added);
  return { ...meta, lots, found, discrepancy: lots.some((l) => l.diff) || found.length > 0 };
}
function mergeExpiry(prev, rows, meta) {
  const lots = (prev.lots || []).map((l) => ({ ...l }));
  for (const r of rows) {
    const p = lots.find((x) => x.lotId === r.lotId);
    if (p) Object.assign(p, { actual: r.actual, changed: r.actual !== p.sys });
    else lots.push(r);
  }
  return { ...meta, lots, discrepancy: lots.some((l) => l.changed) };
}

/**
 * บันทึกผลตรวจหลายรายการพร้อมกัน (ตารางตรวจ) — entries: [{ medId, stock?, expiry?, skip?, edit? }]
 *   stock : { lots: [{ lotId, lotNo, expiry, sys, ok, actual }], found: [{ lotNo, expiry, qty }] }
 *   expiry: { lots: [{ lotId, lotNo, sys, ok, actual }] }
 *   edit  : แก้ไขผลที่บันทึกแล้ว (Card ยังไม่ปิด) — lots ส่งเฉพาะ Lot ที่แก้ ที่เหลือคงผลเดิม
 * ปรับคลังยาทีละ Lot (จำนวน + วันหมดอายุใน transaction เดียว) แล้วเขียนผลลง Card ครั้งเดียว
 * สต็อก/วันหมดอายุล่าสุดไม่ตรงกับ sys ที่ผู้ตรวจเห็น (มีการจ่าย/รับยาหลังนับ) → ไม่บันทึกยานั้น ต้องนับใหม่
 * คืน { done, saved, failed: [medId], stale: [medId] } (stale เป็นส่วนหนึ่งของ failed)
 */
export async function saveInspectionBatch(taskId, entries, staff) {
  const t = await assertOpen(taskId);
  const results = {};
  const failed = [], stale = [];
  for (const e of entries) {
    const it = t.items.find((i) => i.medId === e.medId);
    if (!it) continue;
    if (e.skip) { results[e.medId] = { skipped: true, skippedAt: nowIso(), skippedBy: staff.name }; continue; }
    try {
      const at = nowIso();
      const sEdit = !!(e.edit && it.stock), eEdit = !!(e.edit && it.expiry);
      const sRows = e.stock && (!it.stock || sEdit) ? e.stock.lots.map((l) => {
        const actual = l.ok ? l.sys : Number(l.actual);
        return { lotId: l.lotId, lotNo: l.lotNo || '', expiry: l.expiry || '', sys: l.sys, actual, diff: actual - l.sys };
      }) : null;
      const eRows = e.expiry && (!it.expiry || eEdit) ? e.expiry.lots.map((l) => {
        const actual = l.ok ? l.sys : l.actual;
        return { lotId: l.lotId, lotNo: l.lotNo || '', sys: l.sys || '', actual: actual || '', changed: !l.ok && actual !== l.sys };
      }) : null;
      const cur = await api.getMedicine(e.medId);
      if (!cur) throw fail('not-found', 'ไม่พบรายการยา');
      const now = new Map(cur.lots.map((l) => [l.id, l]));
      const changed = (sRows || []).some((r) => (now.get(r.lotId)?.qty ?? (sEdit ? 0 : null)) !== r.sys)
        || (eRows || []).some((r) => !now.has(r.lotId) || (now.get(r.lotId).expiry || '') !== r.sys)
        || cur.lots.some((l) => l.qty > 0 && [!sEdit && sRows, !eEdit && eRows].some((rows) => rows && !rows.some((r) => r.lotId === l.id))); // มี Lot ใหม่ที่ยังไม่ได้ตรวจ
      if (changed) throw fail('stale', 'สต็อกเปลี่ยนหลังนับ');
      const ids = new Set([...(sRows || []).filter((r) => r.diff).map((r) => r.lotId), ...(eRows || []).filter((r) => r.changed).map((r) => r.lotId)]);
      const newIds = {};
      for (const lotId of ids) {
        const s = sRows?.find((r) => r.lotId === lotId && r.diff);
        if (!now.has(lotId)) { newIds[lotId] = (await api.addLot(e.medId, { lotNo: s.lotNo, expiry: s.expiry, qty: s.actual }, staff, 'Stock Inspection')).lotId; continue; }
        const x = eRows?.find((r) => r.lotId === lotId && r.changed);
        await api.updateLot(e.medId, lotId, { ...(s ? { qty: s.actual } : {}), ...(x ? { expiry: x.actual } : {}) }, staff, 'Stock Inspection', { ...(s ? { qty: s.sys } : {}), ...(x ? { expiry: x.sys } : {}) });
      }
      const added = [];
      if (sRows) {
        for (const f of e.stock.found || []) {
          const { lotId, lotNo } = await api.addLot(e.medId, { lotNo: f.lotNo || '', expiry: f.expiry, qty: Number(f.qty) }, staff, 'Stock Inspection');
          added.push({ lotId, lotNo, expiry: f.expiry, qty: Number(f.qty) });
        }
      }
      if (sEdit || eEdit) {
        const meta = { at, by: staff.name };
        results[e.medId] = (i) => {
          const out = {};
          if (sRows) out.stock = i.stock ? mergeStock(i.stock, sRows, added, newIds, meta) : { ...meta, lots: sRows, found: added, discrepancy: sRows.some((r) => r.diff) || added.length > 0 };
          if (eRows) out.expiry = i.expiry ? mergeExpiry(i.expiry, eRows, meta) : { ...meta, lots: eRows, discrepancy: eRows.some((r) => r.changed) };
          // Lot ที่เพิ่มกลับได้ id ใหม่ → ผลตรวจ Expiry อ้าง id เดียวกัน · Lot ที่พบเพิ่ม → วันหมดอายุตามที่แก้
          const x = out.expiry || i.expiry, st = out.stock || i.stock;
          if (x && Object.keys(newIds).length) out.expiry = { ...x, lots: x.lots.map((l) => ({ ...l, lotId: newIds[l.lotId] || l.lotId })) };
          if (st && eRows) out.stock = { ...st, found: (st.found || []).map((f) => ({ ...f, expiry: eRows.find((r) => r.lotId === f.lotId)?.actual || f.expiry })) };
          return out;
        };
        continue;
      }
      results[e.medId] = {
        ...(sRows ? { stock: { at, by: staff.name, lots: sRows, found: added, discrepancy: sRows.some((r) => r.diff) || added.length > 0 } } : {}),
        ...(eRows ? { expiry: { at, by: staff.name, lots: eRows, discrepancy: eRows.some((r) => r.changed) } } : {}),
      };
    } catch (err) { console.error('inspection', e.medId, err); failed.push(e.medId); if (err.code === 'stale') stale.push(e.medId); }
  }
  const saved = Object.keys(results).length;
  if (!saved) return { done: false, saved, failed, stale };
  const r = await updateItems(taskId, (items) => items.map((i) => {
    const r = results[i.medId];
    return r ? { ...i, ...(typeof r === 'function' ? r(i) : r) } : i;
  }), staff);
  return { ...r, saved, failed, stale };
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
  const keys = new Set([].concat(key)); // key เดียว หรือหลาย key (Near Expiry หลาย Lot ของยาเดียวกัน)
  const r = await updateItems(taskId, (items) => items.map((i) => {
    if (!keys.has(i.key)) return i;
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

/** แถวของใบสั่งยาที่เขียนลง Card — sites ดู cleanItemSites */
function cleanProcItems(items) {
  return items.map((i) => ({
    id: i.id, medId: i.medId || '', name: i.name || '', unit: i.unit || '',
    qty: i.qty === '' || i.qty === null || i.qty === undefined ? null : Number(i.qty),
    note: i.note || '', reasons: i.reasons || [], source: i.source || 'manual', alertKeys: i.alertKeys || [],
    sites: cleanItemSites(i.sites),
  }));
}

/**
 * บันทึกรายการจัดซื้อ — items: [{ id, medId, name, unit, qty, sites, note, reasons, source, alertKeys }]
 * sent = true → ติ๊ก "ส่งรายการให้ฝ่ายจัดซื้อแล้ว" → Completed ทันที (แบบเดิม: ไม่ต้องรอสั่งซื้อ/รับยา)
 *   ใบสั่งยาหลาย site ใช้ sendProcurement() แทน (Card เป็น 'sent' แล้วปิดเมื่อรับยา + จ่ายให้ site ครบ)
 */
export async function saveProcurement(taskId, items, sent, staff) {
  const ref = col().doc(taskId);
  const clean = cleanProcItems(items);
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

/* ---------------- Procurement หลาย site ----------------
 * taskMeta/procurement = { sites: [{ id, name, hq }] } · ไม่มีเอกสาร = PROC_DEFAULT_SITES
 * Card (เพิ่มจากแบบเดิม)
 *   items[].qty    = จำนวนซื้อของ HDQ (หน่วยสั่ง) เหมือนเดิม
 *   items[].sites  = { [siteId]: { buy (หน่วยสั่ง), hq (เบิกจาก HDQ) } } ของ site อื่น (ไม่มี HDQ)
 *   hqUnit 'pack'  = hq เป็นหน่วยสั่ง (ตั้งตอนบันทึกใบสั่งยา) → ตัดสต็อก hq × packSize · ไม่มี = Card ทดสอบรุ่นแรก hq เป็นหน่วยสต็อก
 *   ส่งแล้ว: status 'sent' + sitesSnap (รายชื่อ site ณ ตอนส่ง), priceSnap { [medId]: purchase ณ ตอนส่ง }
 *   received    = { [medId]: qty } รับเข้าสต็อก HDQ แล้ว (หน่วยสต็อก) · เป้า = qty × packSize
 *   distributed = { [siteId]: { [medId]: { buy, hq } } } ส่งให้ site แล้ว · buy ไม่แตะสต็อก · hq ตัดสต็อกแล้ว
 *   receiveLog / distributeLog = ประวัติแต่ละครั้ง
 * รับยาเข้า กับ จ่ายให้ site ทำอันไหนก่อนก็ได้ · ครบทั้งสองอย่าง → completed อัตโนมัติ
 */
export const TASK_SENT = 'sent';
const procMetaRef = () => db().collection('taskMeta').doc('procurement');
const SITE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const pos = (v) => (v === '' || v == null || !(Number(v) > 0) ? null : Number(v));

/** ตรวจรายชื่อ site: id ไม่ซ้ำและเป็น a-z 0-9 - · ชื่อไม่ว่าง · site หลัก (hq) 1 site */
export function cleanSites(sites) {
  const bad = (msg) => fail('invalid', msg);
  if (!Array.isArray(sites) || !sites.length) throw bad('ต้องมีอย่างน้อย 1 site');
  const out = sites.map((s) => ({ id: String(s.id || '').trim(), name: String(s.name || '').trim(), hq: !!s.hq }));
  const ids = new Set();
  for (const s of out) {
    if (!SITE_ID.test(s.id)) throw bad(`รหัส site "${s.id}" ใช้ได้เฉพาะ a-z 0-9 และ -`);
    if (ids.has(s.id)) throw bad(`รหัส site "${s.id}" ซ้ำ`);
    if (!s.name) throw bad(`site "${s.id}" ยังไม่มีชื่อ`);
    ids.add(s.id);
  }
  if (out.filter((s) => s.hq).length !== 1) throw bad('ต้องมี site หลัก (HDQ) 1 site');
  return out;
}
/** รายชื่อ site ของใบสั่งยา (เรียงตามที่ตั้งไว้) */
export async function getProcSites() {
  const s = await procMetaRef().get();
  const list = s.exists && Array.isArray(s.data().sites) && s.data().sites.length ? s.data().sites : PROC_DEFAULT_SITES;
  return list.map((x) => ({ id: x.id, name: x.name, hq: !!x.hq }));
}
export async function saveProcSites(sites, staff) {
  const clean = cleanSites(sites);
  await procMetaRef().set({ sites: clean, updatedAt: ts(new Date()), updatedBy: staff.name }, { merge: true });
  return clean;
}

/** จำนวนต่อ site ของยา 1 แถว: เก็บเฉพาะ site ที่มีจำนวน > 0 */
function cleanItemSites(sites) {
  const out = {};
  for (const [id, v] of Object.entries(sites || {})) {
    if (!SITE_ID.test(id) || !v) continue;
    const buy = pos(v.buy), hq = pos(v.hq);
    if (buy || hq) out[id] = { buy, hq };
  }
  return out;
}

/** จำนวนเบิกจาก HDQ ที่ต้องตัดสต็อก (หน่วยสต็อก) ของค่า hq ใน Card */
export const hqStockQty = (t, medId, hq) => (Number(hq) || 0) * (t.hqUnit === 'pack' ? t.priceSnap?.[medId]?.packSize || 1 : 1);

/**
 * เป้าของ Card ที่ส่งแล้ว
 *   recv: { [medId]: หน่วยสต็อกที่ต้องรับเข้า HDQ } = qty × packSize (priceSnap)
 *   dist: { [siteId]: { [medId]: { buy (หน่วยสั่ง), hq (หน่วยสต็อก = hqStockQty) } } } ที่ต้องส่งให้ site (เฉพาะ site ใน sitesSnap ที่ไม่ใช่ HDQ)
 */
export function procTargets(t) {
  const others = (t.sitesSnap || []).filter((s) => !s.hq).map((s) => s.id);
  const recv = {}, dist = {};
  for (const i of t.items || []) {
    if (!i.medId) continue;
    const q = Number(i.qty) || 0;
    if (q > 0) recv[i.medId] = (recv[i.medId] || 0) + q * (t.priceSnap?.[i.medId]?.packSize || 1);
    for (const sid of others) {
      const buy = Number(i.sites?.[sid]?.buy) || 0, hq = hqStockQty(t, i.medId, i.sites?.[sid]?.hq);
      if (!(buy > 0 || hq > 0)) continue;
      const cur = ((dist[sid] ||= {})[i.medId] ||= { buy: 0, hq: 0 });
      cur.buy += buy; cur.hq += hq;
    }
  }
  return { recv, dist };
}
/** ความคืบหน้า: รับยาเข้าครบกี่รายการ · ส่งครบกี่ site · complete = ครบทั้งคู่ */
export function procProgress(t) {
  const { recv, dist } = procTargets(t);
  const got = t.received || {}, sent = t.distributed || {};
  const recvIds = Object.keys(recv), siteIds = Object.keys(dist);
  const recvDone = recvIds.filter((id) => (Number(got[id]) || 0) >= recv[id]).length;
  const siteOk = (sid) => Object.entries(dist[sid]).every(([mid, need]) => {
    const s = sent[sid]?.[mid] || {};
    return (Number(s.buy) || 0) >= need.buy && (Number(s.hq) || 0) >= need.hq;
  });
  const siteDone = siteIds.filter(siteOk).length;
  return {
    recv: { done: recvDone, total: recvIds.length },
    sites: { done: siteDone, total: siteIds.length, ok: Object.fromEntries(siteIds.map((sid) => [sid, siteOk(sid)])) },
    complete: recvDone === recvIds.length && siteDone === siteIds.length,
  };
}

/** Card 1 ใบ (หน้าใบสั่งยา) */
export async function getTask(taskId) {
  const s = await col().doc(taskId).get();
  return s.exists ? { id: s.id, ...s.data() } : null;
}

/**
 * บันทึกจากหน้าใบสั่งยา — values: { [medId]: { qty (HDQ ซื้อ · หน่วยสั่ง), sites: { [siteId]: { buy, hq } } } }
 * รวมกับรายการใน Card ภายใน transaction (รายการจาก Alert ที่เข้ามาระหว่างเปิดหน้าไม่หาย)
 *   ยาที่มีใน Card อยู่แล้ว → แก้ qty/sites · ล้างจนว่างและเพิ่มเอง (manual/rop) → เอาออก · จาก Alert → เก็บไว้ (qty ว่าง)
 *   ยาใหม่ที่มีจำนวน → เพิ่มเป็น manual
 * ตั้ง orderSheet = true (qty ของ Card นี้เป็นหน่วยสั่ง · Card เก่าเป็นหน่วยสต็อก) และ hqUnit = 'pack' (จำนวนเบิกจาก HDQ เป็นหน่วยสั่ง)
 */
export async function saveOrderSheet(taskId, values, staff) {
  const ref = col().doc(taskId);
  const meds = await api.listMedicines().catch(() => []);
  const byId = new Map(meds.map((m) => [m.id, m]));
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    if (s.data().status !== TASK_OPEN) throw fail('closed', 'Card นี้ปิดงานแล้ว');
    const seen = new Set();
    const items = [];
    for (const i of s.data().items || []) {
      if (!i.medId || !(i.medId in values)) { items.push(i); continue; }
      seen.add(i.medId);
      const v = values[i.medId], qty = pos(v.qty), sites = cleanItemSites(v.sites);
      if (!qty && !Object.keys(sites).length && i.source !== 'alert') continue;
      items.push({ ...i, qty, sites });
    }
    for (const [medId, v] of Object.entries(values)) {
      if (seen.has(medId)) continue;
      const qty = pos(v.qty), sites = cleanItemSites(v.sites);
      if (!qty && !Object.keys(sites).length) continue;
      const m = byId.get(medId);
      items.push({ id: `m_${medId}`, medId, name: m?.name || '', unit: m?.unit || '', qty, sites, note: '', reasons: [], source: 'manual', alertKeys: [] });
    }
    const clean = cleanProcItems(items);
    tx.update(ref, { items: clean, orderSheet: true, hqUnit: 'pack', updatedAt: ts(new Date()), updatedBy: staff.name });
    return clean;
  });
}

/**
 * ส่งใบสั่งยาหลาย site ให้ฝ่ายจัดซื้อ → status 'sent' (ไม่แตะสต็อก · หลังส่งแก้ใบสั่งยาไม่ได้)
 * items = null → ใช้รายการใน Card (หน้าใบสั่งยาบันทึกก่อนส่งเสมอ) · Card แบบเดิม (qty หน่วยสต็อก) ต้องบันทึกจากหน้าใบสั่งยาก่อน
 * เก็บรายชื่อ site และราคา/ขนาดบรรจุ ณ ตอนส่ง · ไม่มีอะไรต้องรับหรือส่ง = completed ทันที
 */
export async function sendProcurement(taskId, items, staff) {
  const [sites, meds] = await Promise.all([getProcSites(), api.listMedicines()]);
  const ref = col().doc(taskId);
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    const cur = s.data();
    if (cur.status !== TASK_OPEN) throw fail('closed', 'Card นี้ส่งหรือปิดงานแล้ว');
    const clean = cleanProcItems(items || cur.items || []);
    if (!items && !cur.orderSheet && clean.some((i) => i.qty)) throw fail('need-sheet', 'Card นี้บันทึกจำนวนแบบเดิม (หน่วยสต็อก) — เปิดใบสั่งยา ตรวจจำนวนแล้วกดบันทึกก่อนส่ง');
    const ids = new Set(clean.map((i) => i.medId).filter(Boolean));
    const priceSnap = {};
    for (const m of meds) if (ids.has(m.id)) priceSnap[m.id] = { ...m.purchase };
    const now = new Date();
    const data = { items: clean, sitesSnap: sites, priceSnap, received: {}, distributed: {}, receiveLog: [], distributeLog: [] };
    const done = procProgress({ ...cur, ...data }).complete;
    tx.update(ref, {
      ...data, orderSheet: true, updatedAt: ts(now), updatedBy: staff.name, sent: true, sentAt: ts(now), sentBy: staff.name,
      status: done ? 'completed' : TASK_SENT, ...(done ? { closedAt: ts(now), closedBy: staff.name } : {}),
    });
    return { done };
  });
}

async function assertSent(taskId) {
  const s = await col().doc(taskId).get();
  if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
  if (s.data().status !== TASK_SENT) throw fail('not-sent', 'Card นี้ยังไม่ส่งหรือปิดงานแล้ว');
  return s.data();
}
/** แก้ Card ที่ส่งแล้ว (transaction) แล้วปิดเป็น completed เมื่อรับยา + ส่งครบ */
async function updateSent(taskId, fn, staff) {
  const ref = col().doc(taskId);
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    const t = s.data();
    if (t.status !== TASK_SENT) throw fail('not-sent', 'Card นี้ยังไม่ส่งหรือปิดงานแล้ว');
    const patch = fn(t);
    const now = new Date();
    const done = procProgress({ ...t, ...patch }).complete;
    tx.update(ref, { ...patch, updatedAt: ts(now), updatedBy: staff.name, ...(done ? { status: 'completed', closedAt: ts(now), closedBy: staff.name } : {}) });
    return { done };
  });
}
/** สต็อกเปลี่ยนแล้วแต่บันทึกลง Card ไม่สำเร็จ — แจ้งรายการที่ตัด/รับไปแล้ว จะได้ไม่ทำซ้ำ */
const cardFail = (e, moved) => Object.assign(new Error(`ปรับสต็อกแล้ว ${moved.length} รายการ แต่บันทึกลง Card ไม่สำเร็จ: ${e.message}`), { code: 'card-not-updated', moved, cause: e });

/**
 * รับยาเข้าสต็อก HDQ — lines: [{ medId, qty (หน่วยสต็อก), lotNo (ว่าง = รันเลขอัตโนมัติ), expiry: 'YYYY-MM-DD' }]
 * รับบางส่วนได้ · รับเกินเป้าได้ (ของมาเกิน) · ตรวจทุกแถวก่อนเริ่ม แถวไหนผิดจะไม่บันทึกเลย
 * คืน { done, saved, failed: [{ medId, error }] }
 */
export async function receiveProcurement(taskId, lines, staff) {
  const t = await assertSent(taskId);
  const ids = new Set((t.items || []).map((i) => i.medId).filter(Boolean));
  for (const l of lines) {
    if (!ids.has(l.medId)) throw fail('invalid', 'ยานี้ไม่อยู่ในใบสั่งยา');
    if (!(Number.isInteger(Number(l.qty)) && Number(l.qty) > 0)) throw fail('invalid', 'จำนวนรับต้องเป็นจำนวนเต็มมากกว่า 0');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.expiry || '')) throw fail('invalid', 'ต้องกรอกวันหมดอายุ');
  }
  const moved = [], failed = [];
  for (const l of lines) {
    const row = { medId: l.medId, qty: Number(l.qty), lotNo: String(l.lotNo || '').trim(), expiry: l.expiry };
    try {
      const r = await api.addMedicineTx(row.medId, { type: 'receive', subType: 'Receive', qty: row.qty, date: new Date(), lotNo: row.lotNo, expiry: row.expiry, note: `รอบจัดซื้อ ${t.period}` }, staff);
      moved.push({ ...row, lotNo: r.moves[0]?.lotNo || row.lotNo });
    } catch (e) { console.error('receiveProcurement', row.medId, e); failed.push({ medId: row.medId, error: e.message }); }
  }
  if (!moved.length) return { done: false, saved: 0, failed };
  const at = nowIso();
  try {
    const r = await updateSent(taskId, (c) => {
      const received = { ...(c.received || {}) };
      for (const m of moved) received[m.medId] = (Number(received[m.medId]) || 0) + m.qty;
      return { received, receiveLog: [...(c.receiveLog || []), ...moved.map((m) => ({ ...m, at, by: staff.name }))] };
    }, staff);
    return { ...r, saved: moved.length, failed };
  } catch (e) { throw cardFail(e, moved); }
}

/**
 * จ่ายให้ site — lines: [{ siteId, medId, buy?, hq?, lots?: [{ lotId, qty }] }]
 *   buy = ยาที่ซื้อให้ site (หน่วยสั่ง) ส่งต่อ ไม่แตะสต็อก
 *   hq  = เบิกจาก HDQ (หน่วยสต็อก — หน้าจ่ายให้ site แปลงจากหน่วยสั่งแล้ว) ตัดสต็อกเป็น "Distribute to Other site"
 *         lots ไม่ระบุ = FEFO (Lot ไม่หมดอายุก่อน → Lot ที่บันทึกว่าหมดอายุ → ติดลบ) · ระบุ = ผลรวมต้องเท่ากับ hq
 *         lotId '' = ส่วนที่สต็อกในระบบไม่พอ → ตัดแบบ FEFO ให้ติดลบ (หน้าจอเตือนผู้ใช้ก่อนยืนยันแล้ว)
 * Lot ที่ระบุแต่เหลือไม่พอ → แถวนั้นไม่บันทึก
 * คืน { done, saved, failed: [{ siteId, medId, error }] }
 */
export async function distributeProcurement(taskId, lines, staff) {
  const t = await assertSent(taskId);
  const sites = new Map((t.sitesSnap || []).filter((s) => !s.hq).map((s) => [s.id, s]));
  const ids = new Set((t.items || []).map((i) => i.medId).filter(Boolean));
  const rows = lines.map((l) => {
    if (!sites.has(l.siteId)) throw fail('invalid', 'site นี้ไม่อยู่ในใบสั่งยา');
    if (!ids.has(l.medId)) throw fail('invalid', 'ยานี้ไม่อยู่ในใบสั่งยา');
    const buy = Number(l.buy) || 0, hq = Number(l.hq) || 0;
    if (buy < 0 || !(Number.isInteger(hq) && hq >= 0) || !(buy > 0 || hq > 0)) throw fail('invalid', 'จำนวนส่งไม่ถูกต้อง');
    const lots = l.lots ? l.lots.map((x) => ({ lotId: x.lotId, qty: Number(x.qty) })).filter((x) => x.qty > 0) : null;
    if (lots && lots.reduce((s, x) => s + x.qty, 0) !== hq) throw fail('invalid', 'จำนวนที่เลือกจาก Lot ไม่เท่ากับจำนวนเบิก');
    return { siteId: l.siteId, medId: l.medId, buy, hq, lots };
  });
  const moved = [], failed = [];
  for (const r of rows) {
    try {
      let taken = [];
      if (r.hq > 0) {
        const med = await api.getMedicine(r.medId);
        if (!med) throw fail('not-found', 'ไม่พบรายการยา');
        const work = med.lots.map((l) => ({ ...l }));
        if (r.lots) {
          for (const x of r.lots) {
            if (!x.lotId) { taken.push({ lotId: '', qty: x.qty }); continue; }
            const lot = work.find((l) => l.id === x.lotId);
            if (!lot) throw fail('no-lot', 'ไม่พบ Lot');
            if (x.qty > lot.qty) throw fail('over', `Lot ${lot.lotNo || '-'} เหลือ ${lot.qty} ไม่พอ`);
            lot.qty -= x.qty;
            taken.push({ lotId: lot.id, lotNo: lot.lotNo, expiry: lot.expiry, qty: x.qty });
          }
        } else taken = [{ lotId: '', qty: r.hq }]; // ไม่ระบุ Lot → ตัด FEFO ตอนบันทึก
        if (taken.some((x) => !x.lotId) && !work.length) throw fail('no-lot', 'ยานี้ยังไม่มี Lot ในระบบ');
        const note = `จ่ายให้ ${sites.get(r.siteId).name} · รอบจัดซื้อ ${t.period}`;
        const log = [];
        for (const x of taken) {
          // lotId '' → addMedicineTransaction ตัด FEFO (ไม่พอ = ติดลบที่ Lot หมดอายุช้าสุด) · บันทึก Lot ที่ตัดจริงใน log
          await api.addMedicineTransaction(r.medId, { type: 'dispense', subType: 'Distribute to Other site', qty: x.qty, date: new Date(), lotId: x.lotId, note }, staff);
          log.push(x.lotId ? x : { lotId: '', lotNo: 'FEFO/ติดลบ', expiry: '', qty: x.qty });
        }
        taken = log;
      }
      moved.push({ siteId: r.siteId, medId: r.medId, buy: r.buy, hq: r.hq, lots: taken });
    } catch (e) { console.error('distributeProcurement', r.siteId, r.medId, e); failed.push({ siteId: r.siteId, medId: r.medId, error: e.message }); }
  }
  if (!moved.length) return { done: false, saved: 0, failed };
  const at = nowIso();
  try {
    const res = await updateSent(taskId, (c) => {
      const dist = JSON.parse(JSON.stringify(c.distributed || {}));
      for (const m of moved) {
        const cur = ((dist[m.siteId] ||= {})[m.medId] ||= { buy: 0, hq: 0 });
        cur.buy = (Number(cur.buy) || 0) + m.buy; cur.hq = (Number(cur.hq) || 0) + m.hq;
      }
      return { distributed: dist, distributeLog: [...(c.distributeLog || []), ...moved.map((m) => ({ ...m, at, by: staff.name }))] };
    }, staff);
    return { ...res, saved: moved.length, failed };
  } catch (e) { throw cardFail(e, moved); }
}

/** ส่วนที่ยังค้างของ Card ที่ส่งแล้ว → { recv: [{ medId, left }], dist: [{ siteId, medId, buy, hq }] } (หน่วย: recv/hq = สต็อก · buy = หน่วยสั่ง) */
export function procRemaining(t) {
  const { recv, dist } = procTargets(t);
  const got = t.received || {}, sent = t.distributed || {};
  const r = Object.entries(recv).map(([medId, need]) => ({ medId, left: Math.max(0, need - (Number(got[medId]) || 0)) })).filter((x) => x.left);
  const d = [];
  for (const [siteId, meds] of Object.entries(dist)) {
    for (const [medId, need] of Object.entries(meds)) {
      const s = sent[siteId]?.[medId] || {};
      const buy = Math.max(0, need.buy - (Number(s.buy) || 0)), hq = Math.max(0, need.hq - (Number(s.hq) || 0));
      if (buy || hq) d.push({ siteId, medId, buy, hq });
    }
  }
  return { recv: r, dist: d };
}

/**
 * ปิดงานแบบ Completed with Remark (Card 'sent' เท่านั้น) — เช่น ปรับจำนวนภายหลัง / ซื้อไม่ได้ / สต็อกไม่พอ · ต้องมีหมายเหตุ · ไม่แตะสต็อก
 * เก็บ closedWithRemark: true, closeRemark และส่วนที่ยังไม่ได้รับ/ส่ง ณ ตอนปิด (closeRemaining) ไว้ดูย้อนหลัง
 */
export async function closeProcurement(taskId, reason, staff) {
  const why = String(reason || '').trim();
  if (!why) throw fail('invalid', 'ต้องระบุหมายเหตุ');
  const ref = col().doc(taskId);
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw fail('not-found', 'ไม่พบ Card');
    const t = s.data();
    if (t.status !== TASK_SENT) throw fail('not-sent', 'Card นี้ยังไม่ส่งหรือปิดงานแล้ว');
    const now = new Date();
    tx.update(ref, { status: 'completed', closedAt: ts(now), closedBy: staff.name, closedWithRemark: true, closeRemark: why, closeRemaining: procRemaining(t), updatedAt: ts(now), updatedBy: staff.name });
    return { done: true };
  });
}

/**
 * เอายา Inactive ออกจาก Stock Inspection ที่ยังเปิดอยู่ (เก็บไว้เฉพาะรายการที่บันทึกผลตรวจไปแล้ว)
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
