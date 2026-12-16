// Task 3 — Coordination Management
//   coordinations/{id}        : Main Coordination Card 1 กรณี + followups[] (Follow-up Record ฝังในเอกสารเดียวกัน)
//   coordinationCounter/{YYMM}: ลำดับเลข Coordination ID ต่อเดือน (CO-YYMM-###, ปี พ.ศ. 2 หลัก)
// Reminder และ Monthly Workload ไม่เก็บแยก — คำนวณจาก followups ทุกครั้ง
// (แก้วันที่/ลบ Follow-up/ปิดงาน/ลบงาน → Reminder และ Workload ถูกต้องทันที ไม่มีข้อมูลค้างหรือซ้ำ)
import { fb } from '../core/firebase.js';
import { ymd, toDate } from '../core/format.js';

const db = () => fb().db;
const col = () => db().collection('coordinations');
const now = () => fb().firebase.firestore.Timestamp.now();

export const WORKSTREAMS = [
  { id: 'equipment', label: 'Equipment Coordination', short: 'Equipment', subs: ['Equipment Calibration', 'Equipment Repair & Maintenance', 'Spare Equipment Arrangement', 'Equipment Return & Inspection'] },
  { id: 'hospital', label: 'Hospital Coordination', short: 'Hospital', subs: ['ประสานงานกับโรงพยาบาล', 'ประสานงานกับแผนก Biomedical Engineering', 'ประสานงานด้านบริการและการดำเนินงานของโรงพยาบาล', 'ติดตามและแก้ไขปัญหา/ข้อร้องเรียน', 'ประสานงานกับแผนกอื่นในโรงพยาบาล'] },
  { id: 'internal', label: 'Internal Company Coordination', short: 'Internal', subs: ['ประสานงานกับฝ่าย HR', 'ประสานงานกับแผนกต่าง ๆ ในบริษัท', 'ดำเนินการตามคำร้องขอ/ปัญหาที่เกี่ยวกับคลินิก', 'ประสานงานข้ามแผนก'] },
];
export const wsOf = (id) => WORKSTREAMS.find((w) => w.id === id);
/** ติดแท็กงานประสานงานให้ไปนับใน Dashboard › B. Other Activities ด้วย (ไม่บังคับ · ยังนับใน Coordination ตามเดิม) */
export const DASH_ACTIVITIES = ['Workplace Health Support', 'Other Activities'];
export const CO_STATUS = { in_progress: 'In Progress', waiting: 'Waiting for Others', completed: 'Completed' };

/** ฟังทุกงานประสานงาน (สาขาเดียว — ไม่แยก location) */
export function watchCoordinations(onData, onErr) {
  return col().onSnapshot((snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr);
}
export async function listCoordinations() {
  const snap = await col().get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

const clean = (v) => String(v ?? '').trim();
function validateMain(d) {
  const out = { workstream: d.workstream, subType: clean(d.subType), subject: clean(d.subject), description: clean(d.description), party: clean(d.party), dashActivity: DASH_ACTIVITIES.includes(d.dashActivity) ? d.dashActivity : '' };
  if (!wsOf(out.workstream) || !out.subject || !out.description || !out.party) throw Object.assign(new Error('กรอกข้อมูลที่จำเป็นไม่ครบ'), { code: 'invalid' });
  return out;
}
function validateFu(f) {
  const out = { date: clean(f.date) || ymd(new Date()), action: clean(f.action), result: clean(f.result), next: clean(f.next) };
  if (!out.action || !out.result || !/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw Object.assign(new Error('กรอกข้อมูลที่จำเป็นไม่ครบ'), { code: 'invalid' });
  if (out.next && !/^\d{4}-\d{2}-\d{2}$/.test(out.next)) out.next = '';
  return out;
}

/** สร้าง Main Card — Coordination ID + Created Date อัตโนมัติ */
export async function createCoordination(data, staff) {
  const main = validateMain(data);
  const d = new Date();
  const yymm = String((d.getFullYear() + 543) % 100).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0');
  const ctr = db().collection('coordinationCounter').doc(yymm);
  const ref = col().doc();
  const code = await db().runTransaction(async (tx) => {
    const s = await tx.get(ctr);
    const n = (s.exists ? s.data().n || 0 : 0) + 1;
    tx.set(ctr, { n });
    const code = `CO-${yymm}-${String(n).padStart(3, '0')}`;
    const t = now();
    tx.set(ref, { ...main, code, status: 'in_progress', result: '', followups: [], createdBy: staff.name, createdAt: t, updatedBy: staff.name, updatedAt: t, completedAt: null, completedBy: '' });
    return code;
  });
  return { id: ref.id, code };
}

/** แก้ไข Main Card ได้ทุกสถานะ — Completed ยังคง Completed (แก้ Completion Result ได้ แต่ห้ามว่าง) */
export async function updateCoordination(id, data, staff) {
  const main = validateMain(data);
  await db().runTransaction(async (tx) => {
    const ref = col().doc(id); const s = await tx.get(ref);
    if (!s.exists) throw Object.assign(new Error('ไม่พบรายการ (อาจถูกลบแล้ว)'), { code: 'gone' });
    const extra = {};
    if (s.data().status === 'completed' && data.result !== undefined) {
      if (!clean(data.result)) throw Object.assign(new Error('ต้องมี Completion Result'), { code: 'invalid' });
      extra.result = clean(data.result);
    }
    tx.update(ref, { ...main, ...extra, updatedBy: staff.name, updatedAt: now() });
  });
}

/** เปลี่ยนสถานะ In Progress ↔ Waiting for Others (Completed ใช้ completeCoordination) */
export async function setCoordStatus(id, status, staff) {
  if (!['in_progress', 'waiting'].includes(status)) throw new Error('bad status');
  await mutate(id, (c) => { if (c.status === 'completed') throw Object.assign(new Error('closed'), { code: 'closed' }); return { status }; }, staff);
}
/** ปิดงาน — ต้องมี Completion Result · Completed Date อัตโนมัติ · Reminder ที่ค้างถูกยกเลิก (คำนวณเฉพาะงานที่ยังเปิด) */
export async function completeCoordination(id, result, staff) {
  const r = clean(result);
  if (!r) throw Object.assign(new Error('ต้องกรอก Completion Result'), { code: 'invalid' });
  await mutate(id, (c) => { if (c.status === 'completed') throw Object.assign(new Error('closed'), { code: 'closed' }); return { status: 'completed', result: r, completedAt: now(), completedBy: staff.name }; }, staff);
}
/** ลบ Main Card — Follow-up และ Reminder หายไปพร้อมกัน (อยู่ในเอกสารเดียวกัน) · ไม่นับ Workload อีก */
export async function deleteCoordination(id) { await col().doc(id).delete(); }

const fid = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export async function addFollowup(id, f, staff) {
  const v = validateFu(f);
  await mutate(id, (c) => {
    if (c.status === 'completed') throw Object.assign(new Error('closed'), { code: 'closed' });
    const t = now();
    return { followups: [...(c.followups || []), { id: fid(), ...v, createdBy: staff.name, createdAt: t, updatedBy: staff.name, updatedAt: t }] };
  }, staff);
}
export async function updateFollowup(id, fuId, f, staff) {
  const v = validateFu(f);
  await mutate(id, (c) => {
    const list = c.followups || [];
    if (!list.some((x) => x.id === fuId)) throw Object.assign(new Error('ไม่พบ Follow-up (อาจถูกลบแล้ว)'), { code: 'gone' });
    return { followups: list.map((x) => (x.id === fuId ? { ...x, ...v, updatedBy: staff.name, updatedAt: now() } : x)) };
  }, staff);
}
export async function deleteFollowup(id, fuId, staff) {
  await mutate(id, (c) => ({ followups: (c.followups || []).filter((x) => x.id !== fuId) }), staff);
}

async function mutate(id, fn, staff) {
  await db().runTransaction(async (tx) => {
    const ref = col().doc(id); const s = await tx.get(ref);
    if (!s.exists) throw Object.assign(new Error('ไม่พบรายการ (อาจถูกลบแล้ว)'), { code: 'gone' });
    tx.update(ref, { ...fn(s.data()), updatedBy: staff.name, updatedAt: now() });
  });
}

/* ---------------- คำนวณ (ไม่เก็บใน DB) ---------------- */
const cAt = (x) => toDate(x.createdAt)?.getTime() || 0;
/** Follow-up เรียงตามเวลา (เก่า → ใหม่): วันที่ แล้วเวลาที่บันทึก */
export const sortedFollowups = (c) => [...(c.followups || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)) || cAt(a) - cAt(b));
/** Follow-up ล่าสุด — วันนัดของรายการนี้เท่านั้นที่ยังมีผล (บันทึก Follow-up ใหม่ = Reminder เดิมถือว่าดำเนินการแล้ว) */
export const lastFollowup = (c) => sortedFollowups(c).pop() || null;
/** วันติดตามครั้งถัดไปที่ยังมีผล ('' = ไม่มี) · งาน Completed ไม่มี Reminder */
export const nextFollowupOf = (c) => (c.status === 'completed' ? '' : lastFollowup(c)?.next || '');
/** Reminder ที่ถึงวันแล้ว (วันนี้ตามเวลาเครื่อง/ไทย ≥ วันนัด) → { date, fu } | null */
export function reminderOf(c, today = ymd(new Date())) {
  const fu = c.status === 'completed' ? null : lastFollowup(c);
  return fu?.next && fu.next <= today ? { date: fu.next, fu } : null;
}

const ymOf = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : '');
/** เดือนที่นับ Workload ของงาน 1 กรณี: เดือนที่สร้าง + เดือนที่มี Follow-up (ไม่นับ Reminder · 1 กรณีนับได้ 1 ครั้ง/เดือน) */
export function actionMonths(c) {
  const s = new Set();
  const cm = ymOf(toDate(c.createdAt)); if (cm) s.add(cm);
  (c.followups || []).forEach((f) => f.date && s.add(String(f.date).slice(0, 7)));
  return s;
}
/** Monthly Workload: months = ['YYYY-MM', …] → [{ month, equipment, hospital, internal, total, cases: {ws: [card]} }] */
export function monthlyWorkload(cards, months) {
  return months.map((month) => {
    const row = { month, total: 0, cases: {} };
    WORKSTREAMS.forEach((w) => { row[w.id] = 0; row.cases[w.id] = []; });
    for (const c of cards) {
      if (!wsOf(c.workstream) || !actionMonths(c).has(month)) continue;
      row[c.workstream]++; row.total++; row.cases[c.workstream].push(c);
    }
    return row;
  });
}
