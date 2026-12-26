// ค่าตั้งของแอป
export const firebaseConfig = {
  apiKey: 'AIzaSyC5WWSxG9iLQMZqO057qZ-Q4EA19d3Q1eE',
  authDomain: 'pg-firstaid.firebaseapp.com',
  projectId: 'pg-firstaid',
};

/**
 * โหมดข้อมูล
 *  - 'firebase' : ใช้ Firestore + Google login จริง (ค่าเริ่มต้น)
 *  - 'mock'     : ใช้ข้อมูลจำลองในเบราว์เซอร์ ไม่ต้อง login (สำหรับพัฒนา/รีวิวดีไซน์)
 *  - 'emu'      : Firestore Emulator บนเครื่อง (ข้อมูลจาก backup) · login + Cloud Functions (ถอด/เข้ารหัส CN) ยังใช้ของจริง — วิธีใช้ emulator/README.md
 * เปิดโหมด mock / emu ด้วย URL ?mode=mock / ?mode=emu ได้เฉพาะตอนรันบนเครื่อง (localhost)
 * เพื่อกันผู้ใช้จริงบันทึกข้อมูลลงโหมดจำลองโดยไม่ตั้งใจ
 */
export const DEFAULT_MODE = 'firebase';
const LOCAL = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);

export const MODE = (() => {
  const q = new URLSearchParams(location.search).get('mode');
  if (q === 'mock' && LOCAL) return 'mock';
  if (q === 'emu' && LOCAL) return 'emu';
  if (q === 'firebase') return 'firebase';
  return DEFAULT_MODE;
})();
export const EMULATOR = { host: '127.0.0.1', port: 8080 }; // ต้องตรงกับ emulator/firebase.json

// วันหยุดนักขัตฤกษ์: app/data/holidays.json (scripts/fetch-holidays.mjs ดึงจากปฏิทิน Google ตอน deploy)
export const FOLLOWUP_WORKING_DAYS = 3; // Due Date = วันส่งต่อ + 3 วันทำการ

export const SESSION_MAX_HOURS = 9;   // บังคับ login ใหม่เมื่อ login นานเกินนี้ (เหมือนระบบเดิม)
export const IDLE_LOGOUT_MINUTES = 60; // ออกจากระบบเมื่อไม่มีการใช้งาน (เหมือนระบบเดิม)
export const LOW_STOCK = 25;          // คงเหลือต่ำกว่านี้ = ใกล้หมด
export const EXPIRY_WARN_DAYS = 90;   // หมดอายุภายในกี่วัน = ใกล้หมดอายุ

// Task 2 — งานยาใน Task Center
export const QUARTERLY_INSPECTION_DAY = 23;              // สร้าง Stock Inspection วันที่ 23 ของทุกเดือน (Due = สิ้นเดือน) · ชื่อเดิมจากตอนตรวจรายไตรมาส
export const PROCUREMENT_MONTHS = [1, 3, 5, 7, 9, 11];    // เดือนที่มีรอบจัดซื้อยา (สร้าง Card วันที่ 1 · Due = สิ้นเดือน)
// รายชื่อ site ตั้งต้นของใบสั่งยา (ตามไฟล์ ขออนุมัติซื้อยา.xlsx) — แก้ได้ที่หน้าตั้งค่า เก็บใน taskMeta/procurement
// id: a-z 0-9 - (ใช้เป็น key ใน Card ห้ามเปลี่ยนเมื่อมีข้อมูลแล้ว) · hq: site หลักที่มีสต็อก (มีได้ site เดียว)
export const PROC_DEFAULT_SITES = [
  { id: 'hdq', name: 'HDQ', hq: true },
  { id: 'hangar-dmk', name: 'Hangar (DMK)' },
  { id: 'a3-l-int', name: 'A3(L-INT)' },
  { id: 'a3-l-dom', name: 'A3 (L-DOM)' },
  { id: 'baoc', name: 'BAOC' },
  { id: 'll-irr', name: 'LL & IRR' },
  { id: 'dmkkk', name: 'DMKKK' },
  { id: 'phuket', name: 'ภูเก็ต' },
  { id: 'kingkaew', name: 'ช่างกิ่งแก้ว' },
];

// Safety Stock — คำนวณจากการจ่ายให้ผู้ป่วย + จ่ายให้สาขาอื่นย้อนหลัง (ไม่นับเบิกใช้ภายใน/ตัดหมดอายุ)
export const SS_HISTORY_WEEKS = 52;      // ข้อมูลย้อนหลังกี่สัปดาห์
export const SS_MIN_WEEKS = 8;           // ยาใหม่: เฉลี่ยอย่างน้อยกี่สัปดาห์
export const SS_LEAD_TIME_WEEKS = 2;     // ระยะรอยาหลังสั่งซื้อ
export const SS_SERVICE_Z = 1.65;        // ระดับบริการ 95%
export const SS_REVIEW_WEEKS = 61 / 7;   // ระยะห่างรอบจัดซื้อ (ทุก 2 เดือน ≈ 8.7 สัปดาห์)

// ส่งยอดบริการรายวันไป Google Sheet — URL /exec ของ Apps Script (วิธีติดตั้ง: apps-script/emr-daily/README.md) · '' = ปิด
export const EMR_SYNC_URL = 'https://script.google.com/macros/s/AKfycbxadYzRPUfKl8DBWGxJjdkP2cjpMUgvx5MI4FAEq3JzEIEEm4PfCgIXEN_FMisRivThsA/exec';

// Dashboard (Clinic Operations Executive Dashboard — Phase 1)
export const ORG_NAME = 'ห้องพยาบาล · สำนักงานใหญ่';   // ชื่อองค์กร/หน่วยงานบนหัว PDF — แก้ได้
export const CLINIC_OPEN_WEEKDAYS = [1, 2, 3, 4, 5];   // วันเปิดให้บริการ (0 = อาทิตย์ … 6 = เสาร์) · ไม่นับวันหยุดนักขัตฤกษ์
export const CSAT_SHEET_ID = '1qOLytLNplYmxZTauj6qF1S92rbO6yQUU4g1k10fKdh8'; // Google Sheet ความพึงพอใจ (ต้องแชร์ลิงก์ให้ดูได้)
export const CSAT_SHEET_TAB = 'Daily_Summary';
export const CSAT_SHEET_OLD_TAB = 'OLD_Summary'; // ข้อมูลย้อนหลัง · ใช้เฉพาะวันก่อนวันแรกของ Daily_Summary
export const CSAT_NEW_FROM = '2026-12-28'; // ตั้งแต่วันนี้ใช้ชีต 2027_VOC ผ่าน Apps Script (EMR_SYNC_URL) · ก่อนหน้านี้ใช้ CSAT_SHEET_ID
export const DASH_REFRESH_MIN = 5;        // Clinic Web App + Task Center
export const DASH_CSAT_REFRESH_MIN = 15;  // Google Sheets
export const CSAT_KPI_TARGET = 95;        // เป้า KPI ความพึงพอใจ (%)
