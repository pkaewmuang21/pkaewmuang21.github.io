// ส่งยอดบริการรายวัน (เฉพาะตัวเลข) ไป Google Sheet ผ่าน Apps Script — โค้ดฝั่งรับ: apps-script/emr-daily/
// วันที่ยังส่งไม่สำเร็จเก็บใน localStorage แล้วส่งซ้ำเอง · ล้มเหลวไม่กระทบการบันทึกการรักษา
import { fb } from '../core/firebase.js';
import { session, onSessionChange } from '../core/session.js';
import { ymd } from '../core/format.js';
import { dailyCounts } from '../core/daily-counts.js';
import { MODE, EMR_SYNC_URL } from '../config.js';

const TEST = MODE !== 'firebase'; // mock / emu = ข้อมูลทดสอบ → ลงแท็บ _TEST ด้วยรหัสทดสอบ (ไม่ปนกับยอดจริง)
const KEY = 'pgfa-emr-pending' + (TEST ? '-test' : '');
const TEST_KEY = 'pgfa-emr-testkey';
const RETRY_MS = 5 * 60e3, TIMEOUT_MS = 45e3;

export const emrSyncOn = () => !!EMR_SYNC_URL;
const testKey = () => { try { return localStorage.getItem(TEST_KEY) || ''; } catch { return ''; } };
const autoOn = () => emrSyncOn() && (!TEST || !!testKey()); // โหมดทดสอบส่งเองหลังใส่รหัสแล้ว
/** โหมดทดสอบที่ยังไม่มีรหัส: ถามครั้งเดียวแล้วจำใน browser นี้ · คืน false = ยกเลิก */
export function ensureTestKey() {
  if (!TEST || testKey()) return true;
  const k = (window.prompt('โหมดทดสอบ: ใส่รหัสทดสอบ (TEST_KEY ใน Script Properties)\nยอดจะลงแท็บ EMR_Daily_TEST') || '').trim();
  if (k) localStorage.setItem(TEST_KEY, k);
  return !!k;
}

const load = () => { try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); } };
let pending = load(); // 'YYYY-MM-DD|สาขา'
const store = () => { try { localStorage.setItem(KEY, JSON.stringify([...pending])); } catch { /* ignore */ } };

/** บันทึกการรักษาแล้ว → ส่งยอดของวันรับบริการนั้น */
export function queueDay(date, location) {
  if (!autoOn() || !date || !location) return;
  pending.add(`${date}|${location}`); store();
  flush();
}

let running = false, again = false;
async function flush() {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      // ผู้ใช้ทั่วไปอ่านได้เฉพาะสาขาตัวเอง — สาขาอื่นรอผู้ที่มีสิทธิ์ส่ง
      const keys = [...pending].filter((k) => session.staff?.isAdmin || k.split('|')[1] === session.staff?.location);
      if (!keys.length) break;
      keys.forEach((k) => pending.delete(k)); // เคสใหม่ระหว่างส่งจะเพิ่มกลับเข้ามาเอง
      try {
        const rows = [];
        for (const k of keys) { const [d, loc] = k.split('|'); rows.push(dailyCounts(await fetchCards(d, d, loc), d, loc)); }
        await post(rows);
      } catch (e) { keys.forEach((k) => pending.add(k)); console.error('emr-sync', e); break; }
      finally { store(); }
    } while (again);
  } finally { running = false; }
}

/** ปุ่ม "ส่งยอดใหม่": ส่งทุกวันที่มีเคสในช่วง (+ วันนี้ และวันเดียวที่เลือก แม้ยอดเป็น 0) · คืนจำนวนวันที่ส่ง */
export async function resendRange(from, to, location) {
  const today = ymd(new Date());
  const cards = await fetchCards(from, to, location);
  const days = new Set(cards.map((c) => String(c.visitDate).slice(0, 10)));
  if (from === to) days.add(from);
  if (from <= today && today <= to) days.add(today);
  const rows = [...days].filter((d) => d <= today).sort().map((d) => dailyCounts(cards, d, location));
  if (rows.length) await post(rows, true);
  rows.forEach((r) => pending.delete(`${r.date}|${location}`)); store();
  return rows.length;
}

// อ่านจาก server เท่านั้น — ข้อมูลใน cache อาจไม่ครบ
async function fetchCards(from, to, location) {
  const snap = await fb().db.collectionGroup('opdCard').where('visitDate', '>=', from).where('visitDate', '<=', to + 'T23:59:59')
    .where('location', '==', location).get({ source: 'server' });
  return snap.docs.map((d) => d.data());
}

const post = (rows, force = false) => callScript({ action: 'submitDailyCounts', force, rows }, 'saved');

/** คะแนนเฉลี่ยรายวันจากชีตใหม่ · โหมดทดสอบที่ยังไม่ใส่รหัส = null */
export const fetchSatisfaction = async () => (autoOn() ? (await callScript({ action: 'getSatisfaction' }, 'ok')).rows : null);

async function callScript(payload, want) {
  const auth = TEST ? { test: true, testKey: testKey() } : { token: await session.user.getIdToken() };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    // text/plain = ไม่มี preflight (Apps Script ไม่รองรับ OPTIONS)
    const r = await fetch(EMR_SYNC_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, body: JSON.stringify({ ...payload, ...auth }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const res = await r.json();
    if (TEST && res.status === 'unauthorized') localStorage.removeItem(TEST_KEY); // รหัสผิด → ถามใหม่ครั้งหน้า
    if (res.status !== want) throw Object.assign(new Error(res.message || res.status), { code: res.status });
    return res;
  } finally { clearTimeout(timer); }
}

/** เรียกครั้งเดียวหลัง login: ส่งยอดวันนี้ (แม้เป็น 0) และรายการที่ค้าง */
export function startEmrSync() {
  if (!emrSyncOn()) return;
  const today = () => queueDay(ymd(new Date()), session.staff?.location);
  today();
  onSessionChange(today);
  window.addEventListener('online', flush);
  setInterval(() => { if (pending.size) flush(); }, RETRY_MS);
}
