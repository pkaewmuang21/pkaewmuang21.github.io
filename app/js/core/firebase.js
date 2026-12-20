// โหลด Firebase (compat SDK) หรือ mock ตามโหมด แล้วคืน { auth, db, functions, firebase }
import { firebaseConfig, MODE, EMULATOR } from '../config.js';

const SDK = '9.23.0';
const SDK_FILES = ['app', 'auth', 'firestore', 'functions'];

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('โหลดสคริปต์ไม่สำเร็จ: ' + src));
    document.head.append(s);
  });
}

let ctx = null;
export async function initFirebase() {
  if (ctx) return ctx;
  if (MODE === 'mock') {
    await loadScript(new URL('../mock/mock-firebase.js', import.meta.url).href);
  } else {
    for (const f of SDK_FILES) await loadScript(`https://www.gstatic.com/firebasejs/${SDK}/firebase-${f}-compat.js`);
  }
  const fb = window.firebase;
  fb.initializeApp(firebaseConfig);
  const db = fb.firestore();
  if (MODE === 'emu') db.useEmulator(EMULATOR.host, EMULATOR.port); // เฉพาะ Firestore · Auth + Functions ใช้ของจริง
  ctx = { firebase: fb, auth: fb.auth(), db, functions: fb.functions() };
  return ctx;
}

export const fb = () => {
  if (!ctx) throw new Error('Firebase ยังไม่ถูก init');
  return ctx;
};

/**
 * ปลุก Cloud Function ถอดรหัส CN ตั้งแต่เปิดแอป (ระหว่าง login / ขอ token) ลดเวลารอ cold start ตอนโหลดรายชื่อพนักงาน
 * ส่งคำขอเปล่าที่ไม่สนผล (อาจถูกปฏิเสธเพราะยังไม่ login หรือข้อมูลไม่ครบ — แค่ให้ instance ตื่น) · ไม่เกิน 1 ครั้ง / 15 นาที / browser
 */
export function warmFunctions() {
  if (MODE === 'mock' || !ctx) return;
  const KEY = 'fa_warm_at', now = Date.now();
  try { if (now - Number(localStorage.getItem(KEY) || 0) < 15 * 60e3) return; localStorage.setItem(KEY, String(now)); } catch { /* ignore */ }
  ctx.functions.httpsCallable('decryptText')({ encrypted: '' }).catch(() => {});
}
