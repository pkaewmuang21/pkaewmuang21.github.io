// Dashboard — โหลดข้อมูลจากแหล่งต้นทาง (อ่านอย่างเดียว) เป็น snapshot เดียว
//   clinic : บันทึกการรักษา (opdCard) + พนักงาน (แสดง CN/แผนกใน drawer)
//   tasks  : followups (Task 1) + tasks (Task 2) + coordinations (Task 3)
//   csat   : Google Sheets — Customer Satisfaction (ก่อน CSAT_NEW_FROM: แท็บ Daily_Summary + OLD_Summary · ตั้งแต่วันนั้น: ชีต 2027_VOC ผ่าน Apps Script)
// แต่ละแหล่ง retry 3 ครั้ง · ล้มเหลว = ใช้ข้อมูลล่าสุดที่สำเร็จ พร้อมเวลา (ไม่แสดงเสมือนข้อมูลล่าสุด)
import { fb } from '../core/firebase.js';
import { CSAT_SHEET_ID, CSAT_SHEET_TAB, CSAT_SHEET_OLD_TAB, CSAT_NEW_FROM, MODE } from '../config.js';
import { fetchSatisfaction } from './emr-sync.js';
import { ymd } from '../core/format.js';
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
/** แถวรายวันที่มี Helper Column เท่านั้น (แถวที่ไม่มีเป็นข้อมูลทดลอง) → [{ date, visits, responses, rate, score, src }]
 *  รวม Daily_Summary + OLD_Summary (ข้อมูลย้อนหลัง) · ช่วงที่ซ้อนกันใช้ Daily_Summary
 *  (OLD_Summary ใช้เฉพาะวันก่อนวันแรกของ Daily_Summary — ตรงกับสรุปรายเดือนในชีต) */
export async function fetchCsat() {
  const [before, now] = await Promise.all([fetchCsat2026(), fetchCsatNew()]);
  // โหมดทดสอบ: เริ่มใช้ชีตใหม่ตั้งแต่คำตอบแรก เพื่อดูผลก่อนถึง CSAT_NEW_FROM
  const from = MODE === 'firebase' ? CSAT_NEW_FROM : now.find((x) => x.responses)?.date || CSAT_NEW_FROM;
  return [...before.filter((x) => x.date < from), ...now.filter((x) => x.date >= from)];
}
/** ชีต 2027_VOC (3 ด้าน) + ยอดผู้รับบริการจาก EMR_Daily — ก่อนถึง CSAT_NEW_FROM ยังไม่ต้องอ่าน */
async function fetchCsatNew() {
  if (MODE === 'firebase' && ymd(new Date()) < CSAT_NEW_FROM) return [];
  return ((await fetchSatisfaction()) || []).map((x) => ({
    date: x.date, src: '2027_VOC', visits: x.visits || 0, visitsBlank: x.visits === null, responses: x.responses,
    rate: x.visits ? x.responses / x.visits : null, score: x.overall, hand: x.hand, info: x.info,
  }));
}
async function fetchCsat2026() {
  const [daily, old] = await Promise.all([fetchCsatTab(CSAT_SHEET_TAB), fetchCsatTab(CSAT_SHEET_OLD_TAB)]);
  const first = daily.reduce((m, x) => (!m || x.date < m ? x.date : m), '');
  return [...daily, ...old.filter((x) => !first || x.date < first)].sort((x, y) => x.date.localeCompare(y.date));
}
async function fetchCsatTab(tab) {
  const url = `https://docs.google.com/spreadsheets/d/${CSAT_SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tab)}&_=${Date.now()}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Google Sheets (${tab}) ${r.status}`);
  const t = await r.text();
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0) throw new Error(`Google Sheets (${tab}): รูปแบบข้อมูลไม่ถูกต้อง (ชีตอาจไม่ได้แชร์ลิงก์)`);
  const res = JSON.parse(t.slice(i, j + 1));
  if (res.status !== 'ok') throw new Error(`Google Sheets (${tab}): ${res.errors?.[0]?.detailed_message || res.status}`);
  const v = (c) => (c ? c.v : null);
  return res.table.rows.map((row) => row.c || []).map((c) => [c, sheetDay(v(c[0]))]).filter(([c, d]) => v(c[5]) && d)
    .map(([c, date]) => ({
      date, src: tab,
      visits: Number(v(c[1])) || 0, responses: Number(v(c[2])) || 0,
      rate: v(c[3]) === null ? null : Number(v(c[3])), score: Number(v(c[4])) || 0,
      visitsBlank: v(c[1]) === null,
    }));
}
/** วันที่จากชีต: ข้อความ 'YYYY/MM/DD' หรือ 'YYYY-MM-DD' · เซลล์ชนิดวันที่ (gviz ส่งเป็น 'Date(YYYY,M,D)' เดือนเริ่ม 0) → 'YYYY-MM-DD' | '' */
function sheetDay(x) {
  const s = String(x ?? '').trim();
  if (/^\d{4}[/-]\d{2}[/-]\d{2}$/.test(s)) return s.replace(/\//g, '-');
  const m = /^Date\((\d{4}),(\d{1,2}),(\d{1,2})/.exec(s);
  return m ? `${m[1]}-${String(+m[2] + 1).padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

/* Other Activities (Health Education / Workplace Health Support / Other Activities)
 * Workplace Health Support / Other Activities = งาน Coordination ที่เลือก "แสดงใน Dashboard" (coord.js DASH_ACTIVITIES)
 * Health Education จะดึงจากแหล่งข้อมูลภายนอกในอนาคต — ตอนนี้แสดง "รอเชื่อมต่อข้อมูล" */
export const OTHER_ACTIVITY_TYPES = ['Health Education', 'Workplace Health Support', 'Other Activities'];

/* ---------- ข้อมูลย้อนหลังของ Referral เก่า (ไม่มี Follow-up Card) ----------
 * collection referralExpenses · doc id = opdCardId · ไม่แตะบันทึกการรักษาเดิม และไม่สร้าง Follow-up Card
 *   amount     : Hospital Expense ย้อนหลัง (null = ไม่ได้ใส่)
 *   status     : '' | 'completed' | 'exception' — นับใน A. Referral Follow-up ตาม closedDate (ไม่นับเป็น Open)
 *   closedDate : 'YYYY-MM-DD' วันที่ปิดงาน (ค่าเริ่มต้น = วันรับบริการ)
 * Referral ที่มี Follow-up Card แล้วต้องใส่ที่ Card (กันนับซ้ำ) · ไม่มีทั้ง amount และ status = ลบเอกสาร */
export const LEGACY_STATUS = ['completed', 'exception'];
export async function saveLegacyReferral(card, { amount, status, closedDate }, staff) {
  const a = String(amount ?? '').trim();
  const n = a === '' ? null : Number(a);
  if (n !== null && !(n >= 0)) throw Object.assign(new Error('กรอกจำนวนเงินให้ถูกต้อง'), { code: 'invalid' });
  const s = LEGACY_STATUS.includes(status) ? status : '';
  const visit = String(card.visitDate || '').slice(0, 10);
  const cd = s ? String(closedDate || '').trim() : '';
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(cd)) throw Object.assign(new Error('ระบุวันที่ปิดงาน'), { code: 'invalid' });
  if (s && visit && cd < visit) throw Object.assign(new Error('วันที่ปิดงานต้องไม่ก่อนวันรับบริการ'), { code: 'invalid' });
  const fu = await db().collection('followups').doc(card.id).get();
  if (fu.exists) throw Object.assign(new Error('Referral นี้มี Follow-up Card แล้ว — บันทึกที่ Task Center'), { code: 'has-card' });
  const ref = db().collection('referralExpenses').doc(card.id);
  if (n === null && !s) { await ref.delete(); return null; }
  const now = fb().firebase.firestore.Timestamp.now();
  const cur = await ref.get();
  const prev = cur.exists ? cur.data() : { createdBy: staff.name, createdAt: now };
  const data = {
    opdCardId: card.id, empId: card.empId, visitDate: String(card.visitDate || ''), location: card.location || staff.location,
    amount: n === null ? null : Math.round(n * 100) / 100, status: s, closedDate: cd,
    ...(s && (prev.status !== s || prev.closedDate !== cd) ? { closedBy: staff.name } : { closedBy: s ? prev.closedBy || staff.name : '' }),
    updatedBy: staff.name, updatedAt: now,
  };
  await ref.set({ ...prev, ...data });
  return { id: card.id, ...prev, ...data };
}
