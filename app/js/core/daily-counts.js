// ยอดบริการรายวันสำหรับรายงาน (คำนวณล้วน) — ทุกเคสอยู่ใน ทำแผล / ปรึกษา / จ่ายยา กลุ่มเดียว ผลรวม = ยอดรวม
import { serviceOf, isReferral } from './codes.js';
import { toDate } from './format.js';

const DX_WOUND = 'open wound of unspecified body region';
const DX_CONSULT = 'counselling, unspecified';
const norm = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();

/** version = เวลาบันทึก (server) ของเคสล่าสุด — ใช้กันยอดเก่ามาทับยอดใหม่ในชีต */
export function dailyCounts(cards, date, location) {
  const list = cards.filter((c) => String(c.visitDate || '').slice(0, 10) === date && c.location === location);
  const n = (fn) => list.filter(fn).length;
  const wound = n((c) => norm(c.diagnosis) === DX_WOUND);
  const consult = n((c) => norm(c.diagnosis) === DX_CONSULT);
  return {
    date, location, total: list.length, medicine: list.length - wound - consult, wound, consult,
    rest: n((c) => serviceOf(c.serviceType)?.key === 'observeRoom'),
    referral: n(isReferral),
    version: list.reduce((m, c) => Math.max(m, toDate(c.createdDate)?.getTime() || 0), 0),
  };
}
