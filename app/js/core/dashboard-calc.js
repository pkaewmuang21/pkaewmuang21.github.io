// Dashboard — Business Rules (คำนวณล้วน ไม่แตะฐานข้อมูล) ใช้ร่วมกันทั้งหน้าจอและ PDF
import { serviceOf, isReferral, esiOf } from './codes.js';
import { toDate, ymd } from './format.js';
import { normExpiry } from './lots.js';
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
/** Observe = ประเภทบริการ "ใช้ห้องสังเกตอาการ" */
export const isObserve = (c) => serviceOf(c.serviceType)?.key === 'observeRoom';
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
    referrals, observe: visits.filter(isObserve), accident: visits.filter(isAccident), emergency: visits.filter(isEmergency),
    top5: [...dx.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)).slice(0, 5),
  };
}

/** Service Trend: 1–31 วัน = รายวัน · 32–90 = รายสัปดาห์ · >90 = รายเดือน (ช่วงไม่เต็มนับเฉพาะวันใน Reporting Period · วันปิดไม่แสดงเป็น 0)
 *  granFixed = ใช้ความละเอียดเดียวกับงวดหลัก (งวดเทียบ) */
export function trend(visits, from, to, isOpen, granFixed = '') {
  const days = daysBetween(from, to);
  const gran = granFixed || (days.length <= 31 ? 'day' : days.length <= 90 ? 'week' : 'month');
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
/**
 * A. Referral Follow-up — ฐาน = Total Referrals ในงวด (บันทึกการรักษาที่ส่งต่อ ตามวันรับบริการ) · 1 Referral อยู่ได้กลุ่มเดียว ผลรวม = 100%
 *   สถานะปัจจุบันจาก Follow-up Card (id = opdCardId) · ไม่มี Card → สถานะย้อนหลัง (referralExpenses.status) · ไม่มีทั้งคู่ = pending
 * คืน { total, completed, exception, open } (open = pending)
 */
export function referralFollowupOf(referrals, followups, legacy = []) {
  const fu = new Map(followups.map((f) => [f.id, f]));
  const old = new Map(legacy.map((x) => [x.id, x]));
  const out = { total: referrals.length, completed: [], exception: [], open: [] };
  for (const c of referrals) {
    const f = fu.get(c.id), x = old.get(c.id);
    const row = f || { id: c.id, legacy: true, empId: c.empId, referralDate: day(c.visitDate), hospital: c.referral?.hospital || '', status: x?.status || 'pending', closedAt: x?.closedDate, closedBy: x?.closedBy || x?.updatedBy, diagnosis: '', expense: x?.amount ?? null, expenseStatus: x?.amount === null || x?.amount === undefined ? 'pending' : 'received' };
    (row.status === 'completed' ? out.completed : row.status === 'exception' ? out.exception : out.open).push(row);
  }
  return out;
}

export function medication(tasks, from, to) {
  // Stock Inspection ของงวด = ครบกำหนดในงวด หรือปิดงานในงวด (งวดถึงวันนี้ยังไม่ถึง Due Date สิ้นเดือน แต่ตรวจเสร็จแล้วต้องนับ)
  const q = tasks.filter((t) => t.type === 'quarterly' && (inRange(t.dueDate, from, to) || (t.status === 'completed' && inRange(tsDay(t.closedAt), from, to))));
  const a = tasks.filter((t) => t.type === 'alert' && inRange(tsDay(t.createdAt), from, to));
  const p = tasks.filter((t) => t.type === 'procurement' && inRange(t.dueDate, from, to));
  const due = q; // Inspection Completion นับเฉพาะ Stock Inspection (quarterly) ที่ครบกำหนดในงวด
  const done = due.filter((t) => t.status === 'completed');
  // Procurement เสร็จตอน "ส่งให้ฝ่ายจัดซื้อ" (sentAt) · ตรงเวลา = ส่งภายใน Due Date
  const procOnTime = p.filter((t) => t.sentAt && tsDay(t.sentAt) <= t.dueDate);
  return { quarterly: q, alert: a, procurement: p, procOnTime, due, done, rate: due.length ? r2((done.length / due.length) * 100) : null };
}

/**
 * ผลตรวจ Stock Inspection (ตามวันที่ตรวจ) — Stock และ Expiry แยกกัน · ยา 1 ตัวต่อ Card นับครั้งเดียว
 *   Stock Discrepancy  : disc = ยาหมดตอนตรวจ (นับได้รวมทุก Lot + Lot ที่พบเพิ่ม = 0) · qty = จำนวนที่นับได้
 *   Expiry Discrepancy : disc = มี Lot หมดอายุตอนตรวจ (วันหมดอายุหลังตรวจ ≤ วันที่ตรวจ และ Lot นั้นยังมีของ)
 *                        expLots = Lot ที่หมดอายุ { lotNo, expiry, qty (null = ไม่ได้ตรวจ Stock) }
 */
export function discrepancy(tasks, from, to) {
  const s = [], e = [];
  const n = (v) => Number(v) || 0;
  tasks.filter((t) => t.type === 'quarterly').forEach((t) => (t.items || []).forEach((i) => {
    const base = { taskId: t.id, period: t.period, name: i.name, medType: i.medType, unit: i.unit };
    const sLots = i.stock?.lots || [], found = i.stock?.found || [];
    if (i.stock && inRange(day(i.stock.at), from, to)) {
      const qty = sLots.reduce((a, l) => a + n(l.actual ?? l.sys), 0) + found.reduce((a, l) => a + n(l.qty), 0);
      s.push({ ...base, at: i.stock.at, by: i.stock.by, disc: qty <= 0, qty, lots: sLots, found });
    }
    if (i.expiry && inRange(day(i.expiry.at), from, to)) {
      const d = day(i.expiry.at);
      const qtyOf = (lotId) => { const r = sLots.find((l) => l.lotId === lotId); return r ? n(r.actual ?? r.sys) : null; };
      const expLots = (i.expiry.lots || [])
        .map((l) => ({ lotNo: l.lotNo || '', expiry: normExpiry(l.actual || l.sys), qty: qtyOf(l.lotId) }))
        .concat(found.map((l) => ({ lotNo: l.lotNo || '', expiry: normExpiry(l.expiry), qty: n(l.qty) })))
        .filter((l) => l.expiry && l.expiry <= d && (l.qty === null || l.qty > 0));
      e.push({ ...base, at: i.expiry.at, by: i.expiry.by, disc: expLots.length > 0, expLots, lots: i.expiry.lots || [] });
    }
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
  // ค่าเฉลี่ยของคะแนนรายวัน เฉพาะวันที่มีคนตอบข้อนั้น (hand / info มีตั้งแต่ชีตปี 2027)
  const mean = (key) => { const a = r.filter((x) => x.responses > 0 && x[key] !== null && x[key] !== undefined); return a.length ? a.reduce((s, x) => s + x[key], 0) / a.length : null; };
  const pct = (v) => (v === null ? null : r2((v / 5) * 100));
  const score = mean('score');
  return { rows: r, hasData: r.length > 0, visits: V, responses: N, rate: V ? r2((N / V) * 100) : null, score: r2(score), meet: pct(score), hand: pct(mean('hand')), info: pct(mean('info')), blankVisits: r.filter((x) => x.visitsBlank).length };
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
  rows.filter((x) => inRange(x.date, from, to) && x.responses > 0 && x.score !== null).forEach((x) => {
    const k = bucketKey(x.date, gran); const b = m.get(k) || { key: k, from: x.date, to: x.date, sum: 0, n: 0 };
    b.to = x.date; b.sum += x.score; b.n++; m.set(k, b);
  });
  return { gran, points: [...m.values()].sort((a, b) => a.key.localeCompare(b.key)).map((b) => ({ ...b, pct: r2((b.sum / b.n / 5) * 100) })) };
}
