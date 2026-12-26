// งานใน Task Center (ฟังแบบ real-time) — ใช้ร่วมกันระหว่างเมนูด้านซ้ายและหน้า Task Center
//   followups : Referral Follow-up ของ location ปัจจุบัน
//   tasks     : งานยา (Stock Inspection / Alert / Procurement) — คลังยาเป็นคลังรวม แสดงทุก location · procurement 'sent' → status pending + rawStatus 'sent'
//   coordinations : งานประสานงาน (Task 3) — status ใน store: pending (In Progress/Waiting) | completed · coStatus = สถานะจริง
// ทุกงานมี kind = 'referral' | 'quarterly' | 'alert' | 'procurement' | 'coordination'
import * as api from '../data/api.js';
import { watchMedTasks, refreshMedTasks } from '../data/med-tasks.js';
import { watchCoordinations } from '../data/coord.js';
import { session, onSessionChange } from './session.js';

const state = { items: null, err: null, medErr: null, coErr: null, location: '' };
const src = { fu: null, med: null, co: null, fuErr: null, medErr: null, coErr: null };
const listeners = new Set();
let unsubFu = null, unsubMed = null, unsubCo = null;

function emit() {
  // Referral โหลดไม่ได้ = error ทั้งหน้า · งานยาโหลดไม่ได้ = แสดง Referral ต่อ พร้อมแถบแจ้ง (medErr)
  state.err = src.fuErr || null;
  state.medErr = src.medErr || null;
  state.coErr = src.coErr || null;
  state.items = src.fu && (src.med || src.medErr) && (src.co || src.coErr) ? [...src.fu, ...(src.med || []), ...(src.co || [])] : null;
  listeners.forEach((fn) => fn(state));
}

function subscribeFollowups() {
  unsubFu && unsubFu();
  state.location = session.staff.location || '';
  src.fu = null; src.fuErr = null;
  emit();
  unsubFu = api.watchFollowups(state.location,
    (items) => { src.fu = items.map((t) => ({ ...t, kind: 'referral' })); src.fuErr = null; emit(); },
    (e) => { src.fuErr = e; emit(); });
}
function subscribeMed() {
  unsubMed && unsubMed();
  src.med = null; src.medErr = null;
  unsubMed = watchMedTasks(
    // procurement 'sent' (ส่งฝ่ายจัดซื้อแล้ว รอรับยา/จ่ายให้ site) ยังเป็นงานค้าง → status ใน store = pending · rawStatus = สถานะจริง
    (items) => { src.med = items.map((t) => ({ ...t, kind: t.type, rawStatus: t.status, status: t.status === 'sent' ? 'pending' : t.status })); src.medErr = null; emit(); },
    (e) => { src.medErr = e; emit(); });
}

function subscribeCoord() {
  unsubCo && unsubCo();
  src.co = null; src.coErr = null;
  unsubCo = watchCoordinations(
    (items) => {
      src.co = items.map((c) => ({ ...c, kind: 'coordination', coStatus: c.status, status: c.status === 'completed' ? 'completed' : 'pending', closedAt: c.completedAt, closedBy: c.completedBy }));
      src.coErr = null; emit();
    },
    (e) => { src.coErr = e; emit(); });
}

let started = false;
export function startTaskStore() {
  if (started) return;
  started = true;
  subscribeFollowups();
  subscribeMed();
  subscribeCoord();
  refreshMedTasks({ force: true });
  onSessionChange((s) => { if (s.staff.location !== state.location) subscribeFollowups(); });
}
export function retryTasks() { subscribeFollowups(); subscribeMed(); subscribeCoord(); }

/** ฟังการเปลี่ยนแปลง — เรียก fn ทันทีหนึ่งครั้ง คืนฟังก์ชันยกเลิก */
export function onTasks(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); }
// Task Center = งานค้างทุกประเภท (รวมงานประสานงาน)
export const pendingCount = () => (state.items || []).filter((t) => t.status === 'pending').length;
/** งานประสานงานที่ยังไม่ปิด */
export const coordCount = () => (state.items || []).filter((t) => t.status === 'pending' && t.kind === 'coordination').length;
