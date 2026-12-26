// ชั้นข้อมูล: ทุกการอ่าน/เขียน Firestore อยู่ที่นี่ (โครงสร้าง collection/field เหมือนระบบเดิม)
import { fb } from '../core/firebase.js';
import { getCrypto, getCryptoMany, setCrypto, loadEmployeesCache, saveEmployeesCache } from './cache.js';
import { lotsOf, aggregate, fefoTake, shapeLots, sumQty, newLotId, nextLotNo } from '../core/lots.js';
import { weeklyUsage, reorderOf } from '../core/safety-stock.js';

const db = () => fb().db;
const FieldValue = () => fb().firebase.firestore.FieldValue;
const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/* ================= CN encryption (Cloud Functions) ================= */
export async function encryptCN(text) {
  const key = `enc_${text}`;
  const cached = await getCrypto(key);
  if (cached) return cached;
  const r = await fb().functions.httpsCallable('encryptText')({ text });
  await setCrypto(key, r.data.encrypted);
  return r.data.encrypted;
}
export async function decryptCN(encrypted) {
  if (!encrypted) return '';
  const key = `dec_${encrypted}`;
  const cached = await getCrypto(key);
  if (cached) return cached;
  const r = await fb().functions.httpsCallable('decryptText')({ encrypted });
  await setCrypto(key, r.data.decrypted);
  return r.data.decrypted;
}

/* ================= staff / location ================= */
export async function getStaffByEmail(email) {
  const snap = await db().collection('staff').where('email', '==', email).get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}
export async function listLocations() {
  const snap = await db().collection('location').get();
  return docs(snap).map((l) => l.name).filter(Boolean);
}
export function updateStaffLocation(staffId, location) {
  return db().collection('staff').doc(staffId).update({ location });
}

/* ================= employees (พนักงาน) ================= */
let employeesMem = null; // [{ id, cn, department, ... }]

function shapeEmployee(raw, cn) {
  return {
    id: raw.id,
    cn,
    employeeId: raw.employeeId,
    department: raw.department || '',
    birthdate: raw.birthdate || '',
    phone: raw.phone || '',
    congenitalDisease: raw.congenitalDisease ?? '',
    allergies: raw.allergies ?? '',
    createdDate: raw.createdDate || null,
    updateDate: raw.updateDate || null,
  };
}

/**
 * รายชื่อพนักงานทั้งหมดพร้อม CN ที่ถอดรหัสแล้ว (cache รายชื่อใน IndexedDB 1 วันเหมือนระบบเดิม)
 * onPartial(list): เรียกทันทีเมื่อได้รายชื่อ + CN ที่มีใน cache แล้ว ถ้ายังต้องถอดรหัสบางคนผ่าน Cloud Functions
 *   คนที่ยังไม่ได้ CN มี cn = null · เมื่อถอดเสร็จจะเติม cn ใน object เดิม แล้ว promise นี้ resolve เป็น array เดิม
 * เรียกพร้อมกันหลายหน้า = ใช้การโหลดเดียวกัน (ไม่ถอดรหัสซ้ำ)
 */
let employeesLoading = null, employeesPartial = null;
const partialSubs = new Set();
export function getEmployees({ refresh = false, onPartial } = {}) {
  if (employeesMem && !refresh) return Promise.resolve(employeesMem);
  if (onPartial) { partialSubs.add(onPartial); if (employeesPartial) onPartial(employeesPartial); }
  if (!employeesLoading || refresh) {
    const p = loadEmployees(refresh).finally(() => { if (employeesLoading === p) { employeesLoading = null; employeesPartial = null; partialSubs.clear(); } });
    employeesLoading = p;
  }
  return employeesLoading;
}
async function loadEmployees(refresh) {
  let raw = refresh ? null : await loadEmployeesCache();
  if (!raw) {
    const snap = await db().collection('employees').get();
    raw = snap.docs.map((d) => ({ id: d.id, ...d.data(), timestamp: Date.now() }));
    await saveEmployeesCache(raw);
  }
  const cached = await getCryptoMany(raw.filter((e) => e.employeeId).map((e) => `dec_${e.employeeId}`));
  const list = raw.map((e) => shapeEmployee(e, !e.employeeId ? '' : cached.get(`dec_${e.employeeId}`) ?? null));
  const missing = list.filter((e) => e.cn === null);
  if (missing.length) {
    employeesPartial = list;
    partialSubs.forEach((fn) => { try { fn(list); } catch (e) { console.error(e); } });
    await Promise.all(missing.map(async (e) => { e.cn = await decryptCN(e.employeeId).catch(() => ''); }));
  }
  employeesMem = list;
  return list;
}

export async function getEmployee(id) {
  const d = await db().collection('employees').doc(id).get();
  if (!d.exists) return null;
  const data = { id: d.id, ...d.data() };
  return shapeEmployee(data, await decryptCN(data.employeeId));
}

async function rememberEmployee(id, fields) {
  const enc = fields.employeeId;
  const rec = { id, ...fields, timestamp: Date.now() };
  await saveEmployeesCache([rec]);
  if (employeesMem) {
    const shaped = shapeEmployee(rec, await decryptCN(enc));
    const i = employeesMem.findIndex((e) => e.id === id);
    if (i >= 0) employeesMem[i] = { ...employeesMem[i], ...shaped }; else employeesMem.push(shaped);
  }
}

/** เพิ่มพนักงานใหม่ — field เหมือนระบบเดิม */
export async function addEmployee({ cn, department, birthdate, phone, congenitalDisease, allergies }, staffName) {
  const employeeId = await encryptCN(cn);
  const fields = { employeeId, department, birthdate, phone, congenitalDisease, allergies };
  const ref = await db().collection('employees').add({
    ...fields, createdDate: FieldValue().serverTimestamp(), createdBy: staffName,
  });
  await rememberEmployee(ref.id, { ...fields, createdDate: new Date() });
  return ref.id;
}

/** แก้ไขข้อมูลพนักงาน — ระบบเดิมเขียน createdBy ทับด้วยผู้แก้ไข จึงคงไว้แบบเดิม */
export async function updateEmployee(id, { cn, department, birthdate, phone, congenitalDisease, allergies }, staffName) {
  const employeeId = await encryptCN(cn);
  const fields = { employeeId, department, birthdate, phone, congenitalDisease, allergies };
  await db().collection('employees').doc(id).update({
    ...fields, updateDate: FieldValue().serverTimestamp(), createdBy: staffName,
  });
  await rememberEmployee(id, fields);
}

/* ================= opdCard (ประวัติการรักษา) ================= */
/** ประวัติการรักษาของพนักงาน ใหม่สุดก่อน — ถ้าไม่ใช่ admin เห็นเฉพาะ location ของตัวเอง (เหมือนเดิม) */
export async function listOpdCards(employeeDocId, staff) {
  let q = db().collection('employees').doc(employeeDocId).collection('opdCard');
  if (!staff.isAdmin) q = q.where('location', '==', staff.location);
  const snap = await q.orderBy('visitDate', 'desc').get();
  return docs(snap);
}

/**
 * การรักษาทั้งหมดในช่วงวันที่ (ใช้ query collectionGroup เดียวกับรายงานระบบเดิม)
 * start/end เป็น 'YYYY-MM-DD' — ไม่ใช่ admin เห็นเฉพาะ location ของตัวเอง, admin เลือก location ได้ ('' = ทั้งหมด)
 * คืน [{ id, empId, ...opdCard }]
 */
export async function listOpdCardsInRange(start, end, location, staff) {
  let q = db().collectionGroup('opdCard').where('visitDate', '>=', start).where('visitDate', '<=', end + 'T23:59:59');
  if (!staff.isAdmin) q = q.where('location', '==', staff.location);
  else if (location) q = q.where('location', '==', location);
  const snap = await q.get();
  return snap.docs.map((d) => ({ id: d.id, empId: d.ref.parent.parent.id, ...d.data() }));
}

/**
 * บันทึกการรักษา (field เหมือนระบบเดิม) แล้วตัดสต็อกยาตามชื่อยา
 * คืน { id, stockErrors: [ชื่อยาที่ตัดสต็อกไม่สำเร็จ] }
 */
export async function addOpdCard(employeeDocId, card, staff) {
  const ref = await db().collection('employees').doc(employeeDocId).collection('opdCard').add({
    ...card,
    location: staff.location,
    createdDate: FieldValue().serverTimestamp(),
    createdBy: staff.name,
  });
  const stockErrors = [];
  for (const m of card.medicines || []) {
    try { await deductStock(m.name, Number(m.quantity) || 0); }
    catch (e) { console.error('deductStock', m.name, e); stockErrors.push(m.name); }
  }
  medicinesMem = null; // ให้โหลดสต็อกใหม่ครั้งถัดไป
  allOpdMem = null;
  return { id: ref.id, stockErrors };
}

/** ตัดสต็อกเมื่อบันทึกการรักษา: หา medicine จากชื่อ แล้วตัดแบบ FEFO (Lot ที่หมดอายุก่อนออกก่อน) */
async function deductStock(name, quantity) {
  if (!quantity) return;
  const snap = await db().collection('medicine').where('name', '==', name).get();
  if (snap.empty) return;
  await mutateMed(snap.docs[0].id, (lots) => { fefoTake(lots, quantity); });
}

/* ================= medicine ================= */
let medicinesMem = null;
/** รายการยาทั้งหมด [{ id, name, type, unit, qty(number), expiry, lots[], expiredQty, expiredLots[], usage[] }] */
export async function listMedicines({ refresh = false } = {}) {
  if (medicinesMem && !refresh) return medicinesMem;
  const snap = await db().collection('medicine').get();
  const usage = await usageStats(snap.docs.map((d) => ({ id: d.id, name: d.data().name }))).catch((e) => { console.error('usageStats', e); return null; });
  medicinesMem = docs(snap).map(shapeMed).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'th'));
  // m.reorder = { avgWk, sdWk, ss, rop, target, minStock } · null = คำนวณไม่ได้ (ใช้เกณฑ์ LOW_STOCK เดิม)
  medicinesMem.forEach((m) => { m.reorder = usage ? reorderOf(usage[m.name], { minStock: m.minStock }) : null; });
  return medicinesMem;
}
/* ยอดจ่ายรายสัปดาห์ (บันทึกการรักษา + จ่ายให้สาขาอื่น) — โหลดใหม่ทุก 30 นาที (ค่า Safety Stock ไม่ต้องเปลี่ยนทุกครั้งที่จ่ายยา) */
let usageMem = null;
async function usageStats(meds) {
  if (usageMem && Date.now() - usageMem.at < 30 * 60e3) return usageMem.data;
  const [snap, other] = await Promise.all([
    db().collectionGroup('opdCard').get(),
    Promise.all(meds.map(async (m) => (await txRef(m.id).where('subType', '==', 'Distribute to Other site').get()).docs
      .map((d) => d.data()).filter((t) => t.type === 'dispense').map((t) => ({ name: m.name, date: t.createDate, qty: t.qty })))).then((a) => a.flat()),
  ]);
  usageMem = { at: Date.now(), data: weeklyUsage(snap.docs.map((d) => d.data()), other) };
  return usageMem.data;
}
/** ตั้งจุดสั่งซื้อขั้นต่ำเอง (0 = ใช้ค่าที่คำนวณ) */
export async function setMinStock(id, minStock, staff) {
  await db().collection('medicine').doc(id).update({ minStock: Math.max(0, Number(minStock) || 0), minStockBy: staff.name, minStockAt: FieldValue().serverTimestamp() });
  medicinesMem = null;
}
export const invalidateMedicines = () => { medicinesMem = null; };
function shapeMed(m) {
  return {
    ...m,
    active: m.active !== false, // inactive = ไม่แสดง/ไม่ใช้ที่ไหน (บันทึกการรักษา, Alert, ตรวจคลังยารายเดือน, จัดซื้อ) จนกว่าจะเปิดใช้ที่หน้าคลังยา
    qty: Number(m.qty) || 0,
    usage: Array.isArray(m.usage) ? m.usage : m.usage ? [m.usage] : [],
    purchase: shapePurchase(m.purchase),
    ...shapeLots(m),
  };
}

/**
 * ข้อมูลจัดซื้อของยา (medicine/{id}.purchase) — ยาที่ยังไม่ตั้ง = price null, packSize 1
 *   price     : ราคาต่อหน่วยสั่ง (บาท) · null = ยังไม่มีราคา
 *   packUnit  : หน่วยสั่ง เช่น แผง / ขวด / กล่อง ('' = ใช้หน่วยสต็อก)
 *   packSize  : 1 หน่วยสั่ง = กี่หน่วยสต็อก (จำนวนเต็ม ≥ 1)
 *   orderName : ชื่อในใบขออนุมัติ ('' = ใช้ชื่อยา)
 *   seq       : ลำดับในใบสั่ง (จากไฟล์ Excel ที่นำเข้า) · null = เรียงตามชื่อ
 */
export function shapePurchase(p) {
  const num = (v) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const size = Number(p?.packSize);
  return { price: num(p?.price), packUnit: String(p?.packUnit || '').trim(), packSize: Number.isInteger(size) && size >= 1 ? size : 1, orderName: String(p?.orderName || '').trim(), seq: num(p?.seq) };
}
/** ตั้งราคา / หน่วยสั่ง / ขนาดบรรจุ / ชื่อในใบสั่ง ของยา 1 รายการ (เขียนทั้งก้อน) */
export async function updatePurchaseInfo(id, info, staff) {
  const bad = (msg) => Object.assign(new Error(msg), { code: 'invalid' });
  if (info.price !== '' && info.price != null && !(Number(info.price) >= 0)) throw bad('ราคาต้องเป็นตัวเลขไม่ติดลบ');
  if (info.packSize !== '' && info.packSize != null && !(Number.isInteger(Number(info.packSize)) && Number(info.packSize) >= 1)) throw bad('ขนาดบรรจุต้องเป็นจำนวนเต็มตั้งแต่ 1');
  const purchase = shapePurchase(info);
  await db().collection('medicine').doc(id).update({ purchase, purchaseBy: staff.name, purchaseAt: FieldValue().serverTimestamp() });
  medicinesMem = null;
  return purchase;
}
/**
 * เพิ่มยาใหม่ คงเหลือ 0 (field เดียวกับที่ระบบเดิมสร้าง) — ชื่อซ้ำกับยาที่มีอยู่ไม่ได้
 * เพราะการตัดสต็อกตอนบันทึกการรักษาหายาจากชื่อ
 */
export async function addMedicine({ name, type = '', unit = '' }, staff) {
  const n = String(name || '').trim();
  if (!n) throw Object.assign(new Error('ต้องมีชื่อยา'), { code: 'invalid' });
  const dup = await db().collection('medicine').where('name', '==', n).get();
  if (!dup.empty) throw Object.assign(new Error(`มียาชื่อ "${n}" อยู่แล้ว`), { code: 'duplicate' });
  const ref = await db().collection('medicine').add({
    name: n, type: String(type || '').trim(), unit: String(unit || '').trim(), qty: 0, expiry: '', lots: [], usage: [],
    active: true, updateDate: FieldValue().serverTimestamp(), createdBy: staff.name,
  });
  medicinesMem = null;
  return ref.id;
}
/** ยา 1 รายการจาก Firestore (ไม่คำนวณ Safety Stock) — ใช้ตรวจ Lot ล่าสุดก่อนตัดสต็อก */
export async function getMedicine(id) {
  const s = await db().collection('medicine').doc(id).get();
  return s.exists ? shapeMed({ id: s.id, ...s.data() }) : null;
}

/**
 * แก้ Lot ของยา 1 รายการใน transaction: fn(lots, data) แก้ lots ในที่ (คืน false = ไม่ต้องเขียน)
 * เขียน lots + qty + expiry กลับพร้อมกัน · extra(data) = field อื่นที่ต้องเขียนเพิ่ม
 * คืน { before, after, lots } (ยอดรวมก่อน/หลัง)
 */
async function mutateMed(id, fn, extra = {}) {
  const ref = db().collection('medicine').doc(id);
  const out = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('ไม่พบรายการยา'), { code: 'not-found' });
    const data = snap.data();
    const lots = lotsOf(data);
    const before = sumQty(lots);
    const r = fn(lots, data);
    if (r === false) return { before, after: before, lots, skipped: true };
    const agg = aggregate(lots);
    tx.update(ref, { ...agg, ...extra, updateDate: FieldValue().serverTimestamp() });
    return { before, after: agg.qty, lots: agg.lots, result: r };
  });
  medicinesMem = null;
  return out;
}
const txRef = (id) => db().collection('medicine').doc(id).collection('transactions');

/** แก้ไขชื่อ/ประเภทยา (จำนวนและวันหมดอายุแก้ที่ระดับ Lot) — ระบบเดิมเขียน createdBy ทับด้วยผู้แก้ไข */
export async function updateMedicine(id, { name, type }, staff) {
  await db().collection('medicine').doc(id).update({
    name, type, updateDate: FieldValue().serverTimestamp(), createdBy: staff.name,
  });
  medicinesMem = null;
}

/** ลบยา พร้อมประวัติรับ/จ่าย (subcollection transactions) */
export async function deleteMedicine(id) {
  const ref = db().collection('medicine').doc(id);
  const tx = await ref.collection('transactions').get();
  await Promise.all(tx.docs.map((d) => d.ref.delete()));
  await ref.delete();
  medicinesMem = null;
}

/**
 * รับยาเข้า / จ่ายยาออก: ปรับ Lot แล้วเพิ่ม transactions (field เดิม + lotId/lotNo/expiry)
 * type: 'receive' | 'dispense', subType: 'Receive' | 'Expire' | 'Distribute to Other site' | 'Internal Supplies Requisition'
 * รับเข้า: ระบุ lotNo + expiry (ตรงกับ Lot เดิม = เพิ่มเข้า Lot นั้น) · จ่ายออก: lotId (ว่าง = FEFO)
 * note: หมายเหตุในประวัติ (ไม่บังคับ) เช่น รอบจัดซื้อ / ชื่อ site ที่จ่ายให้
 */
export async function addMedicineTransaction(id, tx, staff) {
  return (await addMedicineTx(id, tx, staff)).after;
}
/** เหมือน addMedicineTransaction แต่คืน { after, moves: [{ lotId, lotNo, expiry, qty }] } (รู้ Lot No ที่รันให้) */
export async function addMedicineTx(id, { type, subType, qty, date, lotNo = '', expiry = '', lotId = '', note = '' }, staff) {
  let moves = [];
  const r = await mutateMed(id, (lots) => {
    if (type === 'receive') {
      // ไม่กรอก Lot No → รันเลขต่อจาก Lot ที่มี (01, 02, …) เป็น Lot ใหม่เสมอ
      if (!String(lotNo || '').trim()) lotNo = nextLotNo(lots);
      let lot = lots.find((l) => (l.lotNo || '') === (lotNo || '') && l.expiry === expiry);
      if (!lot) { lot = { id: newLotId(), lotNo, expiry, qty: 0 }; lots.push(lot); }
      lot.qty += qty;
      moves = [{ lotId: lot.id, lotNo: lot.lotNo, expiry: lot.expiry, qty }];
    } else if (lotId) {
      const lot = lots.find((l) => l.id === lotId);
      if (!lot) throw Object.assign(new Error('ไม่พบ Lot'), { code: 'no-lot' });
      if (qty > lot.qty) throw Object.assign(new Error('จำนวนเกินคงเหลือใน Lot'), { code: 'over' });
      lot.qty -= qty;
      moves = [{ lotId: lot.id, lotNo: lot.lotNo, expiry: lot.expiry, qty }];
    } else moves = fefoTake(lots, qty);
  });
  const createDate = fb().firebase.firestore.Timestamp.fromDate(new Date(date));
  await Promise.all(moves.map((m) => txRef(id).add({ createdBy: staff.name, createDate, qty: m.qty, type, subType, lotId: m.lotId, lotNo: m.lotNo, expiry: m.expiry, ...(note ? { note } : {}) })));
  return { after: r.after, moves };
}

/**
 * แก้ไข Lot (Lot No / วันหมดอายุ / จำนวน) — จำนวนที่เปลี่ยนบันทึกเป็นประวัติ type 'adjust'
 * reason: ข้อความในประวัติ เช่น 'ปรับยอด' หรือ 'Stock Inspection'
 * expect: { qty?, expiry? } ค่าที่ผู้ใช้เห็นตอนแก้ — ไม่ตรงกับค่าล่าสุด = ไม่บันทึก (code 'stale')
 */
export async function updateLot(id, lotId, { lotNo, expiry, qty }, staff, reason = 'ปรับยอด', expect = null) {
  let change = null;
  const r = await mutateMed(id, (lots) => {
    const lot = lots.find((l) => l.id === lotId);
    if (!lot) throw Object.assign(new Error('ไม่พบ Lot'), { code: 'no-lot' });
    if (expect && ((expect.qty !== undefined && lot.qty !== expect.qty) || (expect.expiry !== undefined && (lot.expiry || '') !== expect.expiry))) throw Object.assign(new Error('สต็อกเปลี่ยนระหว่างบันทึก'), { code: 'stale' });
    const old = { ...lot };
    if (lotNo !== undefined) lot.lotNo = lotNo;
    if (expiry !== undefined) lot.expiry = expiry;
    if (qty !== undefined) lot.qty = qty;
    change = { old, lot: { ...lot }, diff: lot.qty - old.qty };
  });
  if (change.diff) {
    await txRef(id).add({
      createdBy: staff.name, createDate: fb().firebase.firestore.Timestamp.now(),
      qty: Math.abs(change.diff), type: change.diff > 0 ? 'adjust-in' : 'adjust-out', subType: reason,
      lotId, lotNo: change.lot.lotNo, expiry: change.lot.expiry, from: change.old.qty, to: change.lot.qty,
    });
  }
  return { ...r, change };
}

/** เพิ่ม Lot ที่พบจริงแต่ไม่มีในระบบ (เช่น จากการตรวจนับ) — บันทึกประวัติเป็น adjust-in */
export async function addLot(id, { lotNo, expiry, qty }, staff, reason = 'ปรับยอด') {
  const lotId = newLotId();
  // ไม่กรอก Lot No → รันเลขต่อจาก Lot ที่มี
  const r = await mutateMed(id, (lots) => { lotNo = String(lotNo || '').trim() || nextLotNo(lots); lots.push({ id: lotId, lotNo, expiry, qty }); });
  if (qty) await txRef(id).add({ createdBy: staff.name, createDate: fb().firebase.firestore.Timestamp.now(), qty, type: 'adjust-in', subType: reason, lotId, lotNo, expiry, from: 0, to: qty });
  return { ...r, lotId, lotNo };
}

/** เปิด/ปิดใช้งานยา (Inactive) */
export async function setMedicineActive(id, active, staff) {
  await db().collection('medicine').doc(id).update({
    active, activeChangedAt: FieldValue().serverTimestamp(), activeChangedBy: staff.name,
  });
  medicinesMem = null;
}

/* ---- ปรับครั้งเดียว: ยาคงเหลือ 0 และไม่เคยรับ/จ่ายเลย → Inactive (บันทึกผลใน taskMeta/migrations) ---- */
const migRef = () => db().collection('taskMeta').doc('migrations');
export async function getMigrations() {
  return (await migRef().get()).data() || {};
}
/** ยาที่ active, คงเหลือ 0, ไม่มีประวัติรับ/จ่ายในคลัง และไม่เคยจ่ายในบันทึกการรักษา */
export async function findDormantMedicines() {
  const [meds, cards] = await Promise.all([listMedicines({ refresh: true }), listAllOpdCards({ refresh: true })]);
  const dispensed = new Set(cards.flatMap((c) => (c.medicines || []).map((m) => m.name)));
  const zero = meds.filter((m) => m.active && m.qty === 0 && !dispensed.has(m.name));
  const out = [];
  for (const m of zero) {
    const tx = await txRef(m.id).limit(1).get();
    if (tx.empty) out.push(m);
  }
  return out;
}
/** ids = ยาที่จะตั้งเป็น Inactive (ว่าง = ข้ามการปรับ) — ทำแล้วจะไม่ถามอีก */
export async function runInactiveMigration(ids, staff) {
  const now = FieldValue().serverTimestamp();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = db().batch();
    ids.slice(i, i + 400).forEach((id) => batch.update(db().collection('medicine').doc(id), { active: false, activeChangedAt: now, activeChangedBy: staff.name }));
    await batch.commit();
  }
  await migRef().set({ inactiveZeroStock: { at: fb().firebase.firestore.Timestamp.now(), by: staff.name, count: ids.length, ids } }, { merge: true });
  medicinesMem = null;
}

/** ประวัติรับ/จ่ายของยา (subcollection transactions) */
export async function listMedicineTransactions(id) {
  const snap = await txRef(id).get();
  return docs(snap);
}

/** การรักษาทั้งหมด (ใช้หาประวัติจ่ายยาให้พนักงานในหน้าคลังยา) — cache ไว้ระหว่างใช้งานหน้า */
let allOpdMem = null;
export async function listAllOpdCards({ refresh = false } = {}) {
  if (allOpdMem && !refresh) return allOpdMem;
  const snap = await db().collectionGroup('opdCard').get();
  allOpdMem = snap.docs.map((d) => ({ id: d.id, empId: d.ref.parent.parent.id, ...d.data() }));
  return allOpdMem;
}

/** medical_icd10_mapping → { [icdCode]: ประเภทยาที่แนะนำ } */
let icdMapMem = null;
export async function getIcdCategoryMap() {
  if (icdMapMem) return icdMapMem;
  const snap = await db().collection('medical_icd10_mapping').get();
  icdMapMem = {};
  snap.forEach((d) => { const x = d.data(); (x.icd_10 || []).forEach((code) => { icdMapMem[code] = x.category; }); });
  return icdMapMem;
}

/* ================= queue (คิวรอตรวจ) — collection ใหม่ ระบบเดิมไม่อ่าน ================= */
const ts = (d) => fb().firebase.firestore.Timestamp.fromDate(d);
const counterId = (location, date) => `${String(location).replace(/\//g, '_')}_${date}`;
export const OPEN_STATUSES = ['waiting', 'in_progress', 'observe'];

/**
 * ฟังคิวของ location ในวันที่กำหนดแบบ real-time
 * คืนฟังก์ชันยกเลิกการฟัง
 */
export function watchQueue(location, date, onData, onError) {
  return db().collection('queue').where('location', '==', location).where('date', '==', date)
    .onSnapshot((snap) => onData(docs(snap)), (e) => { console.error('watchQueue', e); onError && onError(e); });
}

/**
 * คิวที่ยังไม่ปิดของ location (ทุกวัน) — ใช้หาคิวค้างข้ามวัน
 * ใช้เฉพาะเงื่อนไขเท่ากับ/in จึงไม่ต้องสร้าง composite index
 */
export async function listOpenQueues(location) {
  const snap = await db().collection('queue').where('location', '==', location).where('status', 'in', OPEN_STATUSES).get();
  return docs(snap);
}

/** ข้อความ error ที่อ่านเข้าใจได้ (เช่น ติด Firestore rules) */
export function errorText(e) {
  if (e?.code === 'permission-denied') return 'บัญชีนี้ไม่มีสิทธิ์เข้าถึงข้อมูลนี้ — ผู้ดูแลระบบต้องตรวจ Firestore Security Rules';
  if (e?.code === 'unavailable') return 'เชื่อมต่อฐานข้อมูลไม่ได้ ตรวจสอบอินเทอร์เน็ต';
  if (e?.code === 'failed-precondition') return 'ฐานข้อมูลต้องสร้าง index เพิ่ม (ดูลิงก์ใน console ของเบราว์เซอร์)';
  return 'ลองอีกครั้ง';
}

/** เพิ่มคิว — เลขคิวรันต่อเนื่องรายวันแยก location (transaction กันเลขซ้ำเมื่อหลายเครื่องกดพร้อมกัน) */
export async function addToQueue({ employeeDocId, chiefComplaint, esi, arrivedAt, start = false }, staff) {
  const date = ymdLocal(arrivedAt);
  const counterRef = db().collection('queueCounter').doc(counterId(staff.location, date));
  const ref = db().collection('queue').doc();
  const now = new Date();
  const no = await db().runTransaction(async (tx) => {
    const c = await tx.get(counterRef);
    const next = (c.exists ? Number(c.data().last) || 0 : 0) + 1;
    tx.set(counterRef, { location: staff.location, date, last: next });
    tx.set(ref, {
      date, location: staff.location, no: next, employeeDocId, chiefComplaint, esi: Number(esi),
      status: start ? 'in_progress' : 'waiting', esiHistory: [],
      arrivedAt: ts(arrivedAt), createdAt: ts(now), updatedAt: ts(now), createdBy: staff.name,
      ...(start ? { startedAt: ts(now), assignedTo: staff.name } : {}),
    });
    return next;
  });
  return { id: ref.id, no };
}

/**
 * บันทึกการรักษาโดยไม่ผ่านคิว → สร้างคิวที่ปิดแล้ว (done/referred) ให้แสดงในหน้าคิวของวันนั้น
 * ได้เลขคิวต่อจากคิวล่าสุดของวัน · walkIn: true ไว้แยกจากคิวปกติ
 */
export async function addClosedQueue({ employeeDocId, chiefComplaint, esi, arrivedAt, status, opdCardId }, staff) {
  const date = ymdLocal(arrivedAt);
  const counterRef = db().collection('queueCounter').doc(counterId(staff.location, date));
  const ref = db().collection('queue').doc();
  const now = new Date();
  const no = await db().runTransaction(async (tx) => {
    const c = await tx.get(counterRef);
    const next = (c.exists ? Number(c.data().last) || 0 : 0) + 1;
    tx.set(counterRef, { location: staff.location, date, last: next });
    tx.set(ref, {
      date, location: staff.location, no: next, employeeDocId, chiefComplaint, esi: Number(esi),
      status, esiHistory: [], walkIn: true, opdCardId,
      arrivedAt: ts(arrivedAt), startedAt: ts(arrivedAt), assignedTo: staff.name,
      closedAt: ts(now), closedBy: staff.name,
      createdAt: ts(now), updatedAt: ts(now), createdBy: staff.name,
    });
    return next;
  });
  return { id: ref.id, no };
}

function queueUpdate(id, patch) {
  return db().collection('queue').doc(id).update({ ...patch, updatedAt: FieldValue().serverTimestamp() });
}
export const startQueue = (id, staff) => queueUpdate(id, { status: 'in_progress', startedAt: ts(new Date()), assignedTo: staff.name });
export const observeQueue = (id, staff, startedAt) => queueUpdate(id, {
  status: 'observe', observeAt: ts(new Date()), ...(startedAt ? {} : { startedAt: ts(new Date()), assignedTo: staff.name }),
});
/** ปิดคิวหลังบันทึกการรักษา: status 'done' หรือ 'referred' พร้อมผูก opdCardId */
export const closeQueue = (id, status, opdCardId, staff) => queueUpdate(id, { status, opdCardId, closedAt: ts(new Date()), closedBy: staff.name });
export async function getQueue(id) {
  const d = await db().collection('queue').doc(id).get();
  return d.exists ? { id: d.id, ...d.data() } : null;
}
export const cancelQueue = (id, reason, staff) => queueUpdate(id, { status: 'cancelled', cancelReason: reason, closedAt: ts(new Date()), closedBy: staff.name });
/** เปลี่ยน ESI พร้อมเก็บประวัติ */
export function retriageQueue(q, esi, staff) {
  const hist = [...(q.esiHistory || []), { from: q.esi, to: Number(esi), at: ts(new Date()), by: staff.name }];
  return queueUpdate(q.id, { esi: Number(esi), esiHistory: hist });
}

/* ================= followups (Referral Follow-up Card ใน Task Center) — collection ใหม่ =================
 * doc id = opdCardId → Referral 1 รายการมี Card ได้ 1 ใบเสมอ (บันทึก/ส่งซ้ำ = เขียนทับใบเดิม ไม่สร้างใหม่)
 * status: 'pending' | 'completed' | 'exception' · ไม่เก็บ CN (CN เข้ารหัสอยู่ใน employees) ใช้ empId แทน
 */
export const FOLLOWUP_OPEN = 'pending';

/** สร้าง/อัปเดต Card จาก Referral — ไม่แตะข้อมูลที่พยาบาลติดตามแล้ว (diagnosis, expense, status) */
export async function upsertFollowupFromReferral(opdCardId, { empId, hospital, referralDate, dueDate, dueCalendarOk, visitDate }, staff) {
  const ref = db().collection('followups').doc(opdCardId);
  const now = new Date();
  await db().runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const base = { type: 'referral', opdCardId, empId, hospital, referralDate, dueDate, dueCalendarOk, visitDate, location: staff.location, updatedAt: ts(now) };
    if (cur.exists) tx.update(ref, base);
    else tx.set(ref, {
      ...base, status: FOLLOWUP_OPEN,
      diagnosis: '', diagnosisNA: false, expense: null, expenseStatus: 'pending', notAttended: false,
      createdAt: ts(now), createdBy: staff.name,
    });
  });
  return opdCardId;
}

/** ฟัง Card ทั้งหมดของ location แบบ real-time (ทุกสถานะ — แยก Active/History ฝั่งหน้าจอ) */
export function watchFollowups(location, onData, onError) {
  return db().collection('followups').where('location', '==', location)
    .onSnapshot((snap) => onData(docs(snap)), (e) => { console.error('watchFollowups', e); onError && onError(e); });
}

/**
 * บันทึกข้อมูลที่ได้จากโรงพยาบาล และ (ถ้ามี) ปิดงาน
 * close: undefined | 'completed' | 'exception' — Card ที่ปิดแล้วแก้ไม่ได้ (ตรวจใน transaction)
 */
export async function saveFollowup(id, { diagnosis, diagnosisNA, expense, expenseStatus, notAttended }, close, staff) {
  const ref = db().collection('followups').doc(id);
  const now = new Date();
  await db().runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists) throw Object.assign(new Error('ไม่พบ Card'), { code: 'not-found' });
    if (cur.data().status !== FOLLOWUP_OPEN) throw Object.assign(new Error('Card นี้ปิดงานแล้ว'), { code: 'closed' });
    tx.update(ref, {
      diagnosis, diagnosisNA, expense, expenseStatus, notAttended,
      updatedAt: ts(now), updatedBy: staff.name,
      ...(close ? { status: close, closedAt: ts(now), closedBy: staff.name } : {}),
    });
  });
}

function ymdLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ================= ICD10 ================= */
let icdMem = null;
/** รายการ ICD10 ทั้งหมด [{ id, code, short_description, disease_system }] เรียงตามชื่อ */
export async function getIcd10() {
  if (icdMem) return icdMem;
  const snap = await db().collection('ICD10').orderBy('short_description').get();
  icdMem = docs(snap);
  return icdMem;
}
/** หา ICD10 จากค่า diagnosis ที่เก็บใน opdCard (เก็บเป็น short_description) */
export async function icdLookup() {
  const list = await getIcd10();
  const m = new Map();
  list.forEach((x) => { m.set(x.short_description, x); if (x.code) m.set(x.code, x); });
  return (diag) => m.get(diag) || null;
}
