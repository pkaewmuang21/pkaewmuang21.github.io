// Dashboard — โหลดข้อมูลจากแหล่งต้นทาง (อ่านอย่างเดียว) เป็น snapshot เดียว
//   clinic : บันทึกการรักษา (opdCard) + พนักงาน (แสดง CN/แผนกใน drawer)
//   tasks  : followups (Task 1) + tasks (Task 2) + coordinations (Task 3)
//   csat   : Google Sheets — Customer Satisfaction (แท็บ Daily_Summary)
// แต่ละแหล่ง retry 3 ครั้ง · ล้มเหลว = ใช้ข้อมูลล่าสุดที่สำเร็จ พร้อมเวลา (ไม่แสดงเสมือนข้อมูลล่าสุด)
import { fb } from '../core/firebase.js';
import { CSAT_SHEET_ID, CSAT_SHEET_TAB } from '../config.js';
import * as api from './api.js';
import { session } from '../core/session.js';

// ผู้ใช้ทั่วไปเห็นเฉพาะ location ของตัวเอง (เหมือนหน้ารายงาน) · Admin เห็นทุก location
const byLoc = (q) => (session.staff?.isAdmin ? q : q.where('location', '==', session.staff.location));

const db = () => fb().db;
const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

export const SOURCES = [
  { id: 'clinic', label: 'Clinic Web App' },
  { id: 'tasks', label: 'Task Center' },
  { id: 'csat', label: 'Google Sheets — Customer Satisfaction' },
];

/** สถานะต่อแหล่ง: { data, at (เวลาที่ sync สำเร็จจริง), ok, err, failedAt, loading } */
export const store = { clinic: {}, tasks: {}, csat: {} };

const LOADERS = {
  async clinic() {
    const [snap, employees] = await Promise.all([byLoc(db().collectionGroup('opdCard')).get(), api.getEmployees()]);
    const cards = snap.docs.map((d) => ({ id: d.id, empId: d.ref.parent.parent.id, ...d.data() }));
    return { cards, emp: new Map(employees.map((e) => [e.id, e])) };
  },
  async tasks() {
    const [fu, tasks, co, lx] = await Promise.all([
      byLoc(db().collection('followups')).get(), db().collection('tasks').get(),
      db().collection('coordinations').get(), byLoc(db().collection('referralExpenses')).get(),
    ]);
    return { followups: docs(fu), tasks: docs(tasks), coordinations: docs(co), legacyExpenses: docs(lx) };
  },
  async csat() { return { rows: await fetchCsat() } ; },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries - 1) await sleep(800 * (i + 1)); }
  }
  throw last;
}

/** โหลดแหล่งที่ระบุ (ค่าเริ่มต้นทุกแหล่ง) พร้อมกัน — onChange เรียกเมื่อแต่ละแหล่งเสร็จ */
export async function refresh(ids = SOURCES.map((s) => s.id), onChange = () => {}) {
  await Promise.all(ids.map(async (id) => {
    const s = store[id];
    s.loading = true; onChange();
    try {
      const data = await withRetry(LOADERS[id]);
      Object.assign(s, { data, at: new Date(), ok: true, err: null, failedAt: null });
    } catch (e) {
      console.error('dashboard source', id, e);
      Object.assign(s, { ok: false, err: e, failedAt: new Date() }); // data/at เดิมยังอยู่
    }
    s.loading = false; onChange();
  }));
}

/* ---------- Google Sheets (gviz JSON) ---------- */
/** แถวรายวันที่มี Helper Column เท่านั้น (แถวที่ไม่มีเป็นข้อมูลทดลอง) → [{ date, visits, responses, rate, score }] */
export async function fetchCsat() {
  const url = `https://docs.google.com/spreadsheets/d/${CSAT_SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(CSAT_SHEET_TAB)}&_=${Date.now()}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Google Sheets ${r.status}`);
  const t = await r.text();
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0) throw new Error('Google Sheets: รูปแบบข้อมูลไม่ถูกต้อง (ชีตอาจไม่ได้แชร์ลิงก์)');
  const res = JSON.parse(t.slice(i, j + 1));
  if (res.status !== 'ok') throw new Error(`Google Sheets: ${res.errors?.[0]?.detailed_message || res.status}`);
  const v = (c) => (c ? c.v : null);
  return res.table.rows.map((row) => row.c || []).filter((c) => v(c[5]) && /^\d{4}[/-]\d{2}[/-]\d{2}$/.test(String(v(c[0]) || '').trim()))
    .map((c) => ({
      date: String(v(c[0])).trim().replace(/\//g, '-'),
      visits: Number(v(c[1])) || 0, responses: Number(v(c[2])) || 0,
      rate: v(c[3]) === null ? null : Number(v(c[3])), score: Number(v(c[4])) || 0,
      visitsBlank: v(c[1]) === null,
    }));
}

/* Other Activities (Health Education / Workplace Health Support / Other Clinical Activities)
 * จะดึงจากแหล่งข้อมูลภายนอกในอนาคต — Phase 1 แสดง "รอเชื่อมต่อข้อมูล" */
export const OTHER_ACTIVITY_TYPES = ['Health Education', 'Workplace Health Support', 'Other Clinical Activities'];

/* ---------- Hospital Expense ย้อนหลัง ของ Referral เก่า (ไม่มี Follow-up Card) ----------
 * collection referralExpenses · doc id = opdCardId · ไม่แตะบันทึกการรักษาเดิม และไม่นับในสถิติ Referral Follow-up
 * Referral ที่มี Follow-up Card แล้วต้องใส่ Expense ที่ Card (กันนับซ้ำ) */
export async function saveLegacyExpense(card, amount, staff) {
  const n = Number(amount);
  if (!(n >= 0) || String(amount).trim() === '') throw Object.assign(new Error('กรอกจำนวนเงินให้ถูกต้อง'), { code: 'invalid' });
  const fu = await db().collection('followups').doc(card.id).get();
  if (fu.exists) throw Object.assign(new Error('Referral นี้มี Follow-up Card แล้ว — ใส่ Expense ที่ Task Center'), { code: 'has-card' });
  const ref = db().collection('referralExpenses').doc(card.id);
  const now = fb().firebase.firestore.Timestamp.now();
  const cur = await ref.get();
  const data = { opdCardId: card.id, empId: card.empId, visitDate: String(card.visitDate || ''), location: card.location || staff.location, amount: Math.round(n * 100) / 100, updatedBy: staff.name, updatedAt: now };
  await ref.set(cur.exists ? { ...cur.data(), ...data } : { ...data, createdBy: staff.name, createdAt: now });
  return { id: card.id, ...(cur.exists ? cur.data() : { createdBy: staff.name, createdAt: now }), ...data };
}
export async function deleteLegacyExpense(id) { await db().collection('referralExpenses').doc(id).delete(); }
