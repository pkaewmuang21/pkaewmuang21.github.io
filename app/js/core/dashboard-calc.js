// Dashboard — Business Rules (คำนวณล้วน ไม่แตะฐานข้อมูล) ใช้ร่วมกันทั้งหน้าจอและ PDF
import { serviceOf, isReferral, esiOf } from './codes.js';
import { toDate, ymd } from './format.js';
import { WORKSTREAMS, CO_STATUS, DASH_ACTIVITIES } from '../data/coord.js';

export const day = (v) => String(v || '').slice(0, 10);
export const inRange = (d, from, to) => !!d && d >= from && d <= to;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const tsDay = (v) => { const d = toDate(v); return d ? ymd(d) : ''; };
export const r2 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 100) / 100);
export function daysBetween(from, to) { const out = []; for (let d = parse(from); ymd(d) <= to; d.setDate(d.getDate() + 1)) out.push(ymd(d)); return out; }

/** วันเปิดให้บริการจริง: weekday ที่เปิด และไม่ใช่วันหยุดนักขัตฤกษ์ */
export const makeIsOpen = (openWeekdays, holidays) => (d) => openWeekdays.includes(parse(d).getDay()) && !holidays.has(d);

/* ---------------- Section 01 ---------------- */
export const isAccident = (c) => serviceOf(c.serviceType)?.key === 'accident';
export const isEmergency = (c) => [1, 2].includes(esiOf(c.esiTriage)?.n);

export function clinical(cards, from, to, isOpen) {
  const visits = cards.filter((c) => inRange(day(c.visitDate), from, to));
  const opDays = daysBetween(from, to).filter(isOpen);
  const referrals = visits.filter(isReferral);
  const dx = new Map();
  visits.forEach((c) => { const k = String(c.diagnosis || '').trim(); if (k) dx.set(k, (dx.get(k) || 0) + 1); });
  return {
    visits, opDays, hasData: visits.length > 0,
    total: visits.length,
    avgDaily: opDays.length ? r2(visits.length / opDays.length) : null, // null = N/A
    referrals, accident: visits.filter(isAccident), emergency: visits.filter(isEmergency),
    top5: [...dx.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)).slice(0, 5),
  };
}

/** Service Trend: 1–31 วัน = รายวัน · 32–90 = รายสัปดาห์ · >90 = รายเดือน (ช่วงไม่เต็มนับเฉพาะวันใน Reporting Period · วันปิดไม่แสดงเป็น 0) */
export function trend(visits, from, to, isOpen) {
  const days = daysBetween(from, to);
  const gran = days.length <= 31 ? 'day' : days.length <= 90 ? 'week' : 'month';
  const count = new Map();
  visits.forEach((c) => { const d = day(c.visitDate); count.set(d, (count.get(d) || 0) + 1); });
  const keyOf = (d) => {
    if (gran === 'day') return d;
    if (gran === 'month') return d.slice(0, 7);
    const x = parse(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x); // สัปดาห์เริ่มวันจันทร์
  };
  const buckets = new Map();
  for (const d of days) {
    const open = isOpen(d), n = count.get(d) || 0;
    if (!open && !n) continue; // วันปิด (ไม่มีผู้รับบริการ) ไม่แสดง
    const k = keyOf(d);
    const b = buckets.get(k) || { key: k, from: d, to: d, n: 0, openDays: 0 };
    b.to = d; b.n += n; if (open) b.openDays++;
    buckets.set(k, b);
  }
  return { gran, buckets: [...buckets.values()] };
}

/** Hospital Expense: เฉพาะค่าใช้จ่ายจริงที่ได้รับแล้ว (Received) ตามวันส่งต่อ
 *  + Expense ย้อนหลังของ Referral เก่า (referralExpenses) ตามวันรับบริการ — เฉพาะที่ไม่มี Follow-up Card (กันนับซ้ำ) */
export function hospitalExpense(followups, from, to, legacy = []) {
  const ok = (v) => v !== null && v !== '' && v !== undefined && !Number.isNaN(Number(v));
  const fuIds = new Set(followups.map((f) => f.id));
  const rows = followups.filter((f) => f.expenseStatus === 'received' && ok(f.expense) && inRange(f.referralDate, from, to));
  const old = legacy.filter((x) => !fuIds.has(x.id) && ok(x.amount) && inRange(day(x.visitDate), from, to))
    .map((x) => ({ id: x.id, legacy: true, empId: x.empId, referralDate: day(x.visitDate), hospital: '', status: 'legacy', expense: x.amount, expenseStatus: 'received', updatedBy: x.updatedBy, updatedAt: x.updatedAt }));
  const all = [...rows, ...old];
  return { rows: all, legacyCount: old.length, total: all.reduce((s, f) => s + Number(f.expense), 0) };
}

/** เปรียบเทียบ: { abs, pct, note } · note = 'no-cmp' | 'zero' | 'no-data' | null */
export function compare(cur, cmp, curHas, cmpHas) {
  if (!curHas || cur === null) return { abs: null, pct: null, note: 'no-data' };
  if (!cmpHas || cmp === null) return { abs: null, pct: null, note: 'no-cmp' };
  const abs = r2(cur - cmp);
  if (cmp === 0) return { abs, pct: null, note: 'zero' };
  return { abs, pct: r2(((cur - cmp) / cmp) * 100), note: null };
}

/* ---------------- Section 02 ---------------- */
/** + Referral เก่าที่ใส่สถานะย้อนหลัง (referralExpenses.status) — นับตาม closedDate · เฉพาะที่ไม่มี Follow-up Card · ไม่นับเป็น Open */
export function referralFollowup(followups, from, to, legacy = []) {
  const fuIds = new Set(followups.map((f) => f.id));
  const old = legacy.filter((x) => x.status && !fuIds.has(x.id))
    .map((x) => ({ id: x.id, legacy: true, empId: x.empId, referralDate: day(x.visitDate), hospital: '', status: x.status, closedAt: x.closedDate, closedBy: x.closedBy || x.updatedBy, diagnosis: '', expense: x.amount, expenseStatus: x.amount === null || x.amount === undefined ? 'pending' : 'received' }));
  const closedIn = (s) => [...followups, ...old].filter((f) => f.status === s && inRange(f.legacy ? f.closedAt : tsDay(f.closedAt), from, to));
  const open = followups.filter((f) => f.referralDate <= to && (f.status === 'pending' || tsDay(f.closedAt) > to));
  return { completed: closedIn('completed'), exception: closedIn('exception'), open };
}

export function medication(tasks, from, to) {
  const q = tasks.filter((t) => t.type === 'quarterly' && inRange(t.dueDate, from, to));
  const a = tasks.filter((t) => t.type === 'alert' && inRange(tsDay(t.createdAt), from, to));
  const p = tasks.filter((t) => t.type === 'procurement' && inRange(t.dueDate, from, to));
  const due = [...q, ...a];
  const done = due.filter((t) => t.status === 'completed');
  // Procurement เสร็จตอน "ส่งให้ฝ่ายจัดซื้อ" (sentAt) · ตรงเวลา = ส่งภายใน Due Date
  const procOnTime = p.filter((t) => t.sentAt && tsDay(t.sentAt) <= t.dueDate);
  return { quarterly: q, alert: a, procurement: p, procOnTime, due, done, rate: due.length ? r2((done.length / due.length) * 100) : null };
}

/** รายการยาที่ตรวจ (ตามวันที่ตรวจ) — Stock และ Expiry แยกกัน · ยา 1 ตัวต่อ Card นับครั้งเดียว */
export function discrepancy(tasks, from, to) {
  const s = [], e = [];
  tasks.filter((t) => t.type === 'quarterly').forEach((t) => (t.items || []).forEach((i) => {
    const base = { taskId: t.id, period: t.period, name: i.name, medType: i.medType, unit: i.unit };
    if (i.stock && inRange(day(i.stock.at), from, to)) s.push({ ...base, at: i.stock.at, by: i.stock.by, disc: !!i.stock.discrepancy, lots: i.stock.lots || [], found: i.stock.found || [] });
    if (i.expiry && inRange(day(i.expiry.at), from, to)) e.push({ ...base, at: i.expiry.at, by: i.expiry.by, disc: !!i.expiry.discrepancy, lots: i.expiry.lots || [] });
  }));
  const rate = (list) => (list.length ? r2((list.filter((x) => x.disc).length / list.length) * 100) : null);
  return { stock: s, expiry: e, stockCount: s.filter((x) => x.disc).length, expiryCount: e.filter((x) => x.disc).length, stockRate: rate(s), expiryRate: rate(e) };
}

/* ---------------- Section 04 ---------------- */
/** มี Action ในช่วง = สร้างในช่วง หรือมี Follow-up ในช่วง (Reminder ไม่นับ) */
export const hasActionIn = (c, from, to) => inRange(tsDay(c.createdAt), from, to) || (c.followups || []).some((f) => inRange(f.date, from, to));
/** สถานะ ณ วันสิ้นสุดช่วง (ไม่มีประวัติสถานะย้อนหลัง: ปิดหลังวันสิ้นสุด → ถือว่ายังเปิด ใช้สถานะเปิดล่าสุดที่ทราบ) */
export function statusAt(c, to) {
  if (c.status === 'completed' && tsDay(c.completedAt) <= to) return 'completed';
  return c.status === 'completed' ? 'in_progress' : c.status;
}
export function coordination(cards, from, to) {
  const work = cards.filter((c) => hasActionIn(c, from, to));
  const byWs = Object.fromEntries(WORKSTREAMS.map((w) => [w.id, work.filter((c) => c.workstream === w.id)]));
  const byStatus = Object.fromEntries(Object.keys(CO_STATUS).map((s) => [s, work.filter((c) => statusAt(c, to) === s)]));
  const open = cards.filter((c) => tsDay(c.createdAt) <= to && statusAt(c, to) !== 'completed');
  return { work, byWs, byStatus, open };
}
/** B. Other Activities จากงานประสานงานที่ติดแท็ก dashActivity — นับเคสที่มี Action ในช่วง (กติกาเดียวกับ Workload) */
export function otherActivities(cards, from, to) {
  return Object.fromEntries(DASH_ACTIVITIES.map((a) => [a, cards.filter((c) => c.dashActivity === a && hasActionIn(c, from, to))]));
}

/* ---------------- Customer Satisfaction (สูตรเดียวกับสรุปรายเดือนในชีต) ---------------- */
// Response Rate = Σผู้ตอบ / Σผู้รับบริการ · Satisfaction = ค่าเฉลี่ยของคะแนนเฉลี่ยรายวัน (วันที่มีผู้ตอบ) · Meet Criteria = Satisfaction / 5 × 100
export function csat(rows, from, to) {
  const r = rows.filter((x) => inRange(x.date, from, to));
  const V = r.reduce((s, x) => s + x.visits, 0), N = r.reduce((s, x) => s + x.responses, 0);
  const scored = r.filter((x) => x.responses > 0);
  const score = scored.length ? scored.reduce((s, x) => s + x.score, 0) / scored.length : null;
  return { rows: r, hasData: r.length > 0, visits: V, responses: N, rate: V ? r2((N / V) * 100) : null, score: r2(score), meet: score === null ? null : r2((score / 5) * 100), blankVisits: r.filter((x) => x.visitsBlank).length };
}

/** ช่วงเวลาของกราฟ: 1–31 วัน = รายวัน · 32–90 = รายสัปดาห์ · >90 = รายเดือน */
export const granOf = (from, to) => { const n = daysBetween(from, to).length; return n <= 31 ? 'day' : n <= 90 ? 'week' : 'month'; };
export function bucketKey(d, gran) {
  if (gran === 'day') return d;
  if (gran === 'month') return d.slice(0, 7);
  const x = parse(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x);
}
/** KPI ความพึงพอใจตามช่วงกราฟ: ค่าเฉลี่ยคะแนนรายวัน (วันที่มีผู้ตอบ) / 5 × 100 */
export function csatTrend(rows, from, to) {
  const gran = granOf(from, to);
  const m = new Map();
  rows.filter((x) => inRange(x.date, from, to) && x.responses > 0).forEach((x) => {
    const k = bucketKey(x.date, gran); const b = m.get(k) || { key: k, from: x.date, to: x.date, sum: 0, n: 0 };
    b.to = x.date; b.sum += x.score; b.n++; m.set(k, b);
  });
  return { gran, points: [...m.values()].sort((a, b) => a.key.localeCompare(b.key)).map((b) => ({ ...b, pct: r2((b.sum / b.n / 5) * 100) })) };
}
