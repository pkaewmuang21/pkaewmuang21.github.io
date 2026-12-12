/*
 * Safety Stock / Reorder Point / ระดับเป้าหมายรอบจัดซื้อ — คำนวณจากการจ่ายให้ผู้ป่วยย้อนหลัง
 *   d  = ยอดใช้เฉลี่ยต่อสัปดาห์ · σ = SD ของยอดใช้รายสัปดาห์
 *   SS = Z × σ × √LT            ROP = d × LT + SS
 *   ระดับเป้าหมาย = d × (R + LT) + Z × σ × √(R + LT)   (R = ระยะห่างรอบจัดซื้อ)
 * นับยาที่จ่ายในบันทึกการรักษา + จ่ายให้สาขาอื่น (Distribute to Other site) · ไม่นับเบิกใช้ภายใน/ตัดหมดอายุ
 * ยาที่ตั้ง “จุดสั่งซื้อขั้นต่ำ” เอง (medicine.minStock) → ROP = max(คำนวณ, minStock)
 */
import { SS_HISTORY_WEEKS, SS_LEAD_TIME_WEEKS, SS_SERVICE_Z, SS_REVIEW_WEEKS, SS_MIN_WEEKS } from '../config.js';

const WEEK = 7 * 864e5;
const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(String(v).length <= 16 ? `${v}${String(v).length === 10 ? 'T00:00' : ''}` : v) : null);

/** ยอดจ่ายรายสัปดาห์ต่อชื่อยา → { [name]: { weeks:number[], firstWeek } } · firstWeek = สัปดาห์แรกที่เคยจ่าย (0 = เคยจ่ายก่อนช่วงนี้) */
export function weeklyUsage(cards, other = [], now = new Date()) {
  const end = new Date(now); end.setHours(0, 0, 0, 0);
  const start = new Date(end - SS_HISTORY_WEEKS * WEEK);
  const out = {};
  for (const c of cards) {
    const d = toDate(c.visitDate) || toDate(c.createdDate);
    if (!d || d >= end) continue;
    const w = Math.max(0, Math.floor((d - start) / WEEK));
    if (d < start) { for (const x of c.medicines || []) if (x.name && out[x.name]) out[x.name].firstWeek = 0; else if (x.name) out[x.name] = { weeks: Array(SS_HISTORY_WEEKS).fill(0), firstWeek: 0 }; continue; }
    for (const x of c.medicines || []) {
      const q = Number(x.quantity) || 0; if (!x.name || q <= 0) continue;
      const u = (out[x.name] ??= { weeks: Array(SS_HISTORY_WEEKS).fill(0), firstWeek: w });
      u.weeks[w] += q; if (w < u.firstWeek) u.firstWeek = w;
    }
  }
  // จ่ายให้สาขาอื่น: other = [{ name, date, qty }]
  for (const x of other) {
    const d = toDate(x.date), q = Number(x.qty) || 0;
    if (!d || d >= end || !x.name || q <= 0) continue;
    if (d < start) { (out[x.name] ??= { weeks: Array(SS_HISTORY_WEEKS).fill(0), firstWeek: 0 }).firstWeek = 0; continue; }
    const w = Math.floor((d - start) / WEEK);
    const u = (out[x.name] ??= { weeks: Array(SS_HISTORY_WEEKS).fill(0), firstWeek: w });
    u.weeks[w] += q; if (w < u.firstWeek) u.firstWeek = w;
  }
  return out;
}

/**
 * ค่าของยา 1 ตัว · u = weeklyUsage()[name] · ยาที่เริ่มจ่ายระหว่างช่วง → เฉลี่ยตั้งแต่สัปดาห์ที่เริ่มจ่าย (อย่างน้อย SS_MIN_WEEKS)
 * คืน { avgWk, sdWk, weeks, ss, rop, target, minStock, calc }
 */
export function reorderOf(u, { minStock = 0 } = {}) {
  let avgWk = 0, sdWk = 0, n = 0;
  if (u) {
    const from = Math.min(u.firstWeek, SS_HISTORY_WEEKS - SS_MIN_WEEKS);
    const a = u.weeks.slice(from); n = a.length;
    avgWk = a.reduce((s, x) => s + x, 0) / n;
    sdWk = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x - avgWk) ** 2, 0) / (n - 1)) : 0;
  }
  const Z = SS_SERVICE_Z, LT = SS_LEAD_TIME_WEEKS, RL = SS_REVIEW_WEEKS + SS_LEAD_TIME_WEEKS;
  const ss = Math.ceil(Z * sdWk * Math.sqrt(LT));
  const calcRop = Math.ceil(avgWk * LT + Z * sdWk * Math.sqrt(LT));
  const calcTarget = Math.ceil(avgWk * RL + Z * sdWk * Math.sqrt(RL));
  const min = Math.max(0, Number(minStock) || 0);
  const rop = Math.max(calcRop, min);
  return { avgWk, sdWk, weeks: n, ss, rop, target: Math.max(calcTarget, rop), minStock: min, calcRop, calcTarget };
}

/** จำนวนที่ควรสั่ง = ระดับเป้าหมาย − คงเหลือ (ไม่ติดลบ) */
export const suggestQty = (m) => Math.max(0, (m?.reorder?.target || 0) - (Number(m?.qty) || 0));
