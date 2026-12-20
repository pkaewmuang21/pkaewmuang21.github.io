// IndexedDB cache (เหมือนระบบเดิม): ผลเข้า/ถอดรหัส CN 7–10 วัน (ต่างกันต่อ key) และรายชื่อพนักงาน 1 วัน
import { MODE } from '../config.js';

const PREFIX = MODE === 'mock' ? 'mock_' : MODE === 'emu' ? 'emu_' : ''; // แยก cache ไม่ให้ปนกับข้อมูลจริง
const DAY = 24 * 60 * 60 * 1000;

function openDb(name, store, keyPath) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PREFIX + name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

/* ----- crypto cache (DB เดิมชื่อ myCacheDB / store cache) ----- */
let cryptoDbP = null; // เปิด DB ครั้งเดียวต่อหน้า (เดิมเปิดใหม่ทุกครั้ง ~400 ครั้งต่อการโหลดรายชื่อ)
const cryptoDb = () => (cryptoDbP ||= openDb('myCacheDB', 'cache', 'key').catch((e) => { cryptoDbP = null; throw e; }));

// อายุ cache ของแต่ละ key ไม่เท่ากัน (7–10 วัน คงที่ต่อ key) — กันไม่ให้ CN ทุกคนหมดอายุวันเดียวกัน
// แล้วต้องยิง Cloud Functions หลายร้อยครั้งพร้อมกัน (เดิม 7 วันเท่ากันทุกคน · ขยายเป็นสูงสุด 10 วัน ตามที่ตกลง 17 ธ.ค. 2569)
const CRYPTO_MAX = 10 * DAY, CRYPTO_SPREAD = 3 * DAY;
function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return h >>> 0; }
const lifeOf = (key) => CRYPTO_MAX - (hash(key) % CRYPTO_SPREAD);
const fresh = (item) => item && Date.now() - item.timestamp <= lifeOf(item.key);

export async function getCrypto(key) {
  try {
    const db = await cryptoDb();
    const item = await tx(db, 'cache', 'readonly', (s) => s.get(key));
    return fresh(item) ? item.value : null;
  } catch { return null; }
}
/** อ่านหลาย key ใน transaction เดียว → Map(key → value) เฉพาะที่ยังไม่หมดอายุ */
export async function getCryptoMany(keys) {
  const out = new Map();
  try {
    const db = await cryptoDb();
    await new Promise((resolve, reject) => {
      const t = db.transaction('cache', 'readonly'), st = t.objectStore('cache');
      for (const k of keys) { const r = st.get(k); r.onsuccess = () => { if (fresh(r.result)) out.set(k, r.result.value); }; }
      t.oncomplete = resolve; t.onerror = () => reject(t.error);
    });
  } catch { /* cache ไม่สำคัญ */ }
  return out;
}
export async function setCrypto(key, value) {
  try {
    const db = await cryptoDb();
    await tx(db, 'cache', 'readwrite', (s) => s.put({ key, value, timestamp: Date.now() }));
  } catch { /* cache ไม่สำคัญ */ }
}

/* ----- employees cache (DB เดิมชื่อ MyAppDB / store employees) ----- */
const empDb = () => openDb('MyAppDB', 'employees', 'id');

export async function loadEmployeesCache(maxAge = DAY) {
  try {
    const db = await empDb();
    const all = (await tx(db, 'employees', 'readonly', (s) => s.getAll())) || [];
    const fresh = all.filter((e) => Date.now() - (e.timestamp || 0) <= maxAge);
    return fresh.length && fresh.length === all.length ? fresh : null; // มีรายการหมดอายุ → โหลดใหม่ทั้งหมด
  } catch { return null; }
}
export async function saveEmployeesCache(list) {
  try {
    const db = await empDb();
    await tx(db, 'employees', 'readwrite', (s) => list.forEach((e) => s.put({ ...e, timestamp: e.timestamp || Date.now() })));
  } catch { /* ignore */ }
}
export async function clearEmployeesCache() {
  try {
    const db = await empDb();
    await tx(db, 'employees', 'readwrite', (s) => s.clear());
  } catch { /* ignore */ }
}
