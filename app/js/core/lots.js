// Lot ของยา — เก็บเป็น array `lots` ในเอกสาร medicine/{id} (อ่าน/เขียนพร้อมยอดรวมใน transaction เดียว)
// lot: { id, lotNo, expiry: 'YYYY-MM-DD', qty }
// field เดิม `qty` (ยอดรวม) และ `expiry` (วันหมดอายุเร็วสุดของ Lot ที่ยังมีของ) ยังเขียนทุกครั้ง
// เพื่อให้หน้าจอ/รายงานเดิมและหน้าเว็บเก่าใช้งานได้ต่อ
import { ymd } from './format.js';

const n = (v) => Number(v) || 0;
export const newLotId = () => 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const sumQty = (lots) => lots.reduce((s, l) => s + n(l.qty), 0);
const byExpiry = (a, b) => String(a.expiry || '9999').localeCompare(String(b.expiry || '9999'));
export const todayYmd = () => ymd(new Date());
export const isExpiredLot = (l, today = todayYmd()) => !!l.expiry && l.expiry <= today;

/**
 * Lot ของยาจากข้อมูลใน Firestore
 * - ยาเดิมที่ยังไม่มี lots → 1 Lot จาก qty/expiry เดิม (Lot No ว่าง)
 * - ถ้ายอดรวมใน `qty` ไม่ตรงกับผลรวม Lot (ถูกแก้จากที่อื่น เช่น หน้าเว็บเก่า) → ปรับ Lot ให้ตรงกับ `qty`
 *   ลด: ตัดแบบ FEFO · เพิ่ม: เข้า Lot ที่วันหมดอายุตรงกับ `expiry` หรือ Lot หมดอายุช้าสุด
 */
export function lotsOf(raw) {
  const total = n(raw.qty);
  let lots = Array.isArray(raw.lots)
    ? raw.lots.map((l) => ({ id: String(l.id || newLotId()), lotNo: l.lotNo || '', expiry: l.expiry || '', qty: Math.max(0, n(l.qty)) }))
    : [{ id: 'L0', lotNo: '', expiry: raw.expiry || '', qty: Math.max(0, total) }];
  lots.sort(byExpiry);
  const diff = Math.max(0, total) - sumQty(lots);
  if (diff < 0) fefoTake(lots, -diff, { allowExpired: true });
  else if (diff > 0) {
    const target = lots.find((l) => l.expiry && l.expiry === raw.expiry) || lots[lots.length - 1];
    if (target) target.qty += diff;
    else lots.push({ id: newLotId(), lotNo: '', expiry: raw.expiry || '', qty: diff });
  }
  return lots;
}

/**
 * ตัดยาแบบ FEFO (หมดอายุก่อน ออกก่อน) — ใช้ Lot ที่ยังไม่หมดอายุก่อน ถ้าไม่พอค่อยใช้ Lot ที่หมดอายุแล้ว
 * แก้ lots ในที่ คืน [{ lotId, lotNo, expiry, qty }] ที่ตัดไป
 */
export function fefoTake(lots, qty, { allowExpired = true } = {}) {
  const today = todayYmd();
  const order = [...lots].sort(byExpiry);
  const fresh = order.filter((l) => !isExpiredLot(l, today));
  const old = allowExpired ? order.filter((l) => isExpiredLot(l, today)) : [];
  const taken = [];
  let left = qty;
  for (const l of [...fresh, ...old]) {
    if (left <= 0) break;
    const t = Math.min(l.qty, left);
    if (t <= 0) continue;
    l.qty -= t; left -= t;
    taken.push({ lotId: l.id, lotNo: l.lotNo, expiry: l.expiry, qty: t });
  }
  // ไม่พอ → ให้ติดลบที่ Lot หมดอายุช้าสุด (ระบบเดิมยอมให้สต็อกติดลบ)
  if (left > 0 && lots.length) {
    const last = order[order.length - 1];
    last.qty -= left;
    taken.push({ lotId: last.id, lotNo: last.lotNo, expiry: last.expiry, qty: left });
  }
  return taken;
}

/** field ที่เขียนลง medicine/{id}: lots (ตัด Lot ที่หมดแล้วออก) + ยอดรวม + วันหมดอายุเร็วสุด */
export function aggregate(lots) {
  const sorted = [...lots].sort(byExpiry);
  let keep = sorted.filter((l) => l.qty !== 0);
  if (!keep.length && sorted.length) keep = [{ ...sorted[sorted.length - 1], qty: 0 }]; // เก็บ Lot ล่าสุดไว้ 1 Lot ให้รู้วันหมดอายุ
  const withStock = keep.filter((l) => l.qty > 0);
  return {
    lots: keep.map((l) => ({ id: l.id, lotNo: l.lotNo || '', expiry: l.expiry || '', qty: l.qty })),
    qty: sumQty(keep),
    expiry: (withStock[0] || keep[0])?.expiry || '',
  };
}

/** ข้อมูลยาสำหรับหน้าจอ: lots + วันหมดอายุของ Lot ที่จะจ่ายถัดไป + ยอดที่หมดอายุแล้ว */
export function shapeLots(raw) {
  const lots = lotsOf(raw);
  const today = todayYmd();
  const withStock = lots.filter((l) => l.qty > 0);
  const expired = withStock.filter((l) => isExpiredLot(l, today));
  const fresh = withStock.filter((l) => !isExpiredLot(l, today));
  return {
    lots,
    // วันหมดอายุที่ใช้แสดงสถานะ = Lot ที่จะจ่ายถัดไป (ยังไม่หมดอายุ) · ถ้าเหลือแต่ของหมดอายุ = Lot นั้น
    expiry: (fresh[0] || expired[0] || lots[lots.length - 1])?.expiry || raw.expiry || '',
    expiredQty: sumQty(expired),
    expiredLots: expired,
  };
}
