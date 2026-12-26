/**
 * 1) รับยอดบริการรายวันจากเว็บ First Aid แล้วเขียนลง Google Sheet (วันละ 1 แถวต่อสาขา)
 * 2) ส่งคะแนนความพึงพอใจเฉลี่ยรายวันให้ Dashboard (ไม่ส่งคำตอบรายคนและข้อเสนอแนะ)
 * ติดตั้ง: ดู README.md ในโฟลเดอร์นี้ · ไม่มีข้อมูลผู้ป่วยและรหัสลับในไฟล์นี้
 * 3) ส่งรายงานเข้า LINE: รายวัน จ.–ศ. 17:15 · รายเดือน วันที่ 1 09:00 · ขอเองด้วยข้อความ "รายงาน"
 *
 * Script Properties: SHEET_ID (จำเป็น) · TAB (ไม่ใส่ = EMR_Daily)
 *   TEST_KEY (ไม่ใส่ = ปิด) รหัสสำหรับส่งยอดจำลองจากโหมด mock / emu ลงแท็บ <TAB>_TEST เท่านั้น · อย่างน้อย 8 ตัว
 *   CSAT_TAB (ไม่ใส่ = 2027_VOC) แท็บคำตอบจาก Google Form
 *   LINE_TOKEN, LINE_USER_ID, WEBHOOK_KEY สำหรับส่วน LINE (WEBHOOK_KEY = รหัสตั้งเอง ต่อท้าย Webhook URL เป็น ?k=...)
 * ยืนยันตัวตน: เว็บส่ง Firebase ID token ของผู้ที่ login มา → ใช้ token นั้นอ่าน collection staff
 *   Firestore เป็นผู้ตรวจลายเซ็น/วันหมดอายุของ token · ไม่พบใน staff = ปฏิเสธ
 */
const PROJECT_ID = 'pg-firstaid';
const TZ = 'Asia/Bangkok';
const HEAD = ['วันที่', 'สาขา', 'ยอดรวม', 'จ่ายยา', 'ทำแผล', 'ปรึกษา', 'นอนพัก', 'ส่งต่อ', 'อัปเดตล่าสุด', 'version'];
const NUMS = ['total', 'medicine', 'wound', 'consult', 'rest', 'referral'];
const MAX_ROWS = 400;
// คำที่ต้องมีในหัวคอลัมน์ของแต่ละด้าน (หาจากข้อความ ไม่ใช้ลำดับคอลัมน์ — เพิ่ม/สลับคำถามได้)
const CSAT_COLS = { overall: 'โดยรวม', hand: 'ทำความสะอาดมือ', info: 'ข้อมูลจากพยาบาล' };

function doPost(e) {
  try {
    const p = JSON.parse(e.postData.contents);
    if (Array.isArray(p.events)) return lineWebhook_(e, p.events);
    if (['submitDailyCounts', 'getSatisfaction'].indexOf(p.action) < 0) return reply_('invalid_data', 'ไม่รู้จักคำสั่ง');
    const test = p.test === true;
    const staff = test ? testStaff_(p.testKey) : staffOf_(p.token);
    if (!staff) return reply_('unauthorized', 'ไม่มีสิทธิ์ใช้งาน');
    if (p.action === 'getSatisfaction') return reply_('ok', '', { rows: satisfaction_(test) });
    const err = checkRows_(p.rows, today_());
    if (err) return reply_('invalid_data', err);
    if (!staff.isAdmin && p.rows.some((r) => r.location !== staff.location)) return reply_('unauthorized', 'ส่งยอดได้เฉพาะสาขาของตัวเอง');
    return reply_('saved', '', save_(p.rows, p.force === true, test));
  } catch (x) {
    console.error(x);
    return reply_('error', 'อ่านหรือเขียนชีตไม่สำเร็จ');
  }
}

function reply_(status, message, extra) {
  return ContentService.createTextOutput(JSON.stringify(Object.assign({ status: status, message: message || '' }, extra || {})))
    .setMimeType(ContentService.MimeType.JSON);
}
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }

/** คืนข้อความผิดพลาด หรือ '' ถ้าถูกต้องทุกแถว */
function checkRows_(rows, today) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) return 'จำนวนแถวไม่ถูกต้อง';
  for (const r of rows) {
    if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || r.date > today) return 'วันที่ไม่ถูกต้อง';
    if (typeof r.location !== 'string' || !r.location.trim() || r.location.length > 100 || /^[=+\-@]/.test(r.location)) return 'สาขาไม่ถูกต้อง';
    if (NUMS.concat('version').some((k) => !Number.isInteger(r[k]) || r[k] < 0)) return r.date + ': ยอดต้องเป็นจำนวนเต็มตั้งแต่ 0';
    if (r.medicine + r.wound + r.consult !== r.total) return r.date + ': จ่ายยา + ทำแผล + ปรึกษา ไม่เท่ากับยอดรวม';
    if (r.rest > r.total || r.referral > r.total) return r.date + ': นอนพักหรือส่งต่อมากกว่ายอดรวม';
  }
  return '';
}

/** โหมดทดสอบไม่มีการ login → ใช้รหัสทดสอบแทน (เขียนได้เฉพาะแท็บทดสอบ) */
function testStaff_(key) {
  const want = PropertiesService.getScriptProperties().getProperty('TEST_KEY') || '';
  return want.length >= 8 && key === want ? { isAdmin: true, location: '' } : null;
}

/** staff ของเจ้าของ token หรือ null */
function staffOf_(token) {
  const part = String(token || '').split('.');
  if (part.length !== 3) return null;
  let email;
  try { email = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(part[1])).getDataAsString()).email; } catch (x) { return null; }
  if (!email) return null;
  const res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + PROJECT_ID + '/databases/(default)/documents:runQuery', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token }, // token ปลอมหรือหมดอายุ → Firestore ตอบ 401/403
    payload: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'staff' }], limit: 1,
      where: { fieldFilter: { field: { fieldPath: 'email' }, op: 'EQUAL', value: { stringValue: email } } },
    } }),
  });
  const code = res.getResponseCode();
  if (code === 400 || code === 401 || code === 403) return null;
  if (code !== 200) throw new Error('Firestore ' + code);
  const hit = JSON.parse(res.getContentText()).find((x) => x.document);
  if (!hit) return null;
  const f = hit.document.fields || {};
  return { isAdmin: !!(f.isAdmin && f.isAdmin.booleanValue), location: (f.location && f.location.stringValue) || '' };
}

/** เขียนทับแถวของวันที่ + สาขาเดิม · version (เวลาบันทึกการรักษาล่าสุดจาก server) เก่ากว่าในชีต = ข้าม กันยอดเก่ามาทับ */
function save_(rows, force, test) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const props = PropertiesService.getScriptProperties();
    const ss = SpreadsheetApp.openById(props.getProperty('SHEET_ID'));
    const name = (props.getProperty('TAB') || 'EMR_Daily') + (test ? '_TEST' : '');
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name, ss.getSheets().length);
      sh.getRange('A:B').setNumberFormat('@');
      sh.getRange('I:I').setNumberFormat('@');
      sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    // แท็บที่มีอยู่แล้วต้องเป็นของระบบนี้ — ไม่เขียนทับแท็บอื่น
    if (sh.getRange(1, 1, 1, HEAD.length).getValues()[0].join('|') !== HEAD.join('|')) throw new Error('หัวตารางของแท็บ ' + name + ' ไม่ตรง');
    const n = sh.getLastRow() - 1;
    const old = n > 0 ? sh.getRange(2, 1, n, HEAD.length).getValues() : [];
    const at = {};
    old.forEach((v, i) => { at[dayOf_(v[0]) + '|' + v[1]] = { row: i + 2, version: Number(v[9]) || 0 }; });
    const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    let saved = 0, skipped = 0, next = sh.getLastRow() + 1;
    rows.forEach((r) => {
      const key = r.date + '|' + r.location, cur = at[key];
      if (cur && !force && r.version < cur.version) { skipped++; return; }
      const row = cur ? cur.row : next++;
      sh.getRange(row, 1, 1, HEAD.length).setValues([[r.date, r.location].concat(NUMS.map((k) => r[k]), now, r.version)]);
      at[key] = { row: row, version: r.version };
      saved++;
    });
    SpreadsheetApp.flush();
    return { saved: saved, skipped: skipped };
  } finally { lock.releaseLock(); }
}
/** ค่าเฉลี่ยรายวัน [{ date, visits (null = ไม่มียอดจาก EMR), responses, overall, hand, info (null = ไม่มีคนตอบข้อนั้น) }] */
function satisfaction_(test) {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(props.getProperty('SHEET_ID'));
  const name = props.getProperty('CSAT_TAB') || '2027_VOC';
  const sh = ss.getSheetByName(name);
  if (!sh) throw new Error('ไม่พบแท็บ ' + name);
  const data = sh.getDataRange().getValues();
  const col = {};
  Object.keys(CSAT_COLS).forEach((k) => {
    const hit = data[0].map((h, i) => (String(h).indexOf(CSAT_COLS[k]) >= 0 ? i : -1)).filter((i) => i >= 0);
    if (hit.length !== 1) throw new Error('หาคอลัมน์ "' + CSAT_COLS[k] + '" ไม่พบหรือซ้ำ');
    col[k] = hit[0];
  });
  const days = {};
  const dayRow = (d) => (days[d] = days[d] || { visits: null, responses: 0, overall: [], hand: [], info: [] });
  data.slice(1).forEach((r) => {
    if (!(r[0] instanceof Date)) return;
    const x = dayRow(dayOf_(r[0]));
    x.responses++;
    Object.keys(col).forEach((k) => { const n = r[col[k]]; if (typeof n === 'number' && n >= 1 && n <= 5) x[k].push(n); });
  });
  const emr = ss.getSheetByName((props.getProperty('TAB') || 'EMR_Daily') + (test ? '_TEST' : ''));
  if (emr) {
    emr.getDataRange().getValues().slice(1).forEach((r) => {
      const d = dayOf_(r[0]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) { const x = dayRow(d); x.visits = (x.visits || 0) + (Number(r[2]) || 0); }
    });
  }
  const avg = (a) => (a.length ? a.reduce((s, n) => s + n, 0) / a.length : null);
  return Object.keys(days).sort().map((d) => ({ date: d, visits: days[d].visits, responses: days[d].responses, overall: avg(days[d].overall), hand: avg(days[d].hand), info: avg(days[d].info) }));
}
function dayOf_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v).trim(); }

/** กดรัน 1 ครั้งตอนติดตั้ง เพื่ออนุญาตสิทธิ์และตรวจว่าเปิดชีตได้ (ไม่เขียนข้อมูล) */
function setupCheck() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  UrlFetchApp.fetch('https://firestore.googleapis.com/', { muteHttpExceptions: true });
  console.log('เปิดชีตได้: ' + ss.getName());
  console.log('อ่านคะแนนความพึงพอใจได้: ' + satisfaction_(false).filter((x) => x.responses).length + ' วัน');
}

/* ================= รายงานเข้า LINE ================= */
const LINE_START = '2026-12-28';   // วันเริ่มใช้จริง: ส่งรายวันอัตโนมัติและนับคะแนนจากฟอร์มใหม่ตั้งแต่วันนี้ (ต้องตรงกับ CSAT_NEW_FROM ในเว็บ)
const MONTHLY_START = '2027-01';   // เดือนแรกที่คะแนนอยู่ในฟอร์มใหม่ครบทั้งเดือน — ธ.ค. 2026 คะแนนอยู่ 2 ชีต ให้ดูที่ Dashboard
const OLD_CSAT = 'อยู่ในชีตเดิม ดูที่ Dashboard';
const REPORT_LOCATION = 'สำนักงานใหญ่';
const NOTE_KEYS = { 'ติดขัด': 'issue', 'ความเสี่ยง': 'risk', 'ร้องเรียน': 'complaint' };
const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const HELP = '📋 วิธีใช้\n\nดูรายงาน\n• รายงาน = วันนี้\n• รายงาน เมื่อวาน\n• รายงาน 28/12 = เลือกวัน\n• รายเดือน = เดือนนี้\n• รายเดือน 1/2027 = เลือกเดือน\n\nเพิ่มข้อความในรายงานวันนี้\n• ความเสี่ยง ลื่นล้ม 1 ราย\n• ร้องเรียน รอนาน\n• ติดขัด เน็ตช้า\n\nลบข้อความ: พิมพ์ ไม่มี ต่อท้าย\n• ความเสี่ยง ไม่มี\n\nhelp = ดูวิธีใช้นี้';

const prop_ = (k) => PropertiesService.getScriptProperties().getProperty(k) || '';
const setProp_ = (k, v) => PropertiesService.getScriptProperties().setProperty(k, v);
const dmy_ = (d) => d.split('-').reverse().join('/');
const monthName_ = (ym) => TH_MONTHS[Number(ym.slice(5)) - 1] + ' ' + ym.slice(0, 4);
const pct_ = (v, digits) => (v === null ? '-' : v.toFixed(digits) + '%');

/** ตั้งเวลา: รันครั้งเดียวตอนติดตั้ง (รันซ้ำได้ ไม่เกิดตัวตั้งเวลาซ้ำ) */
function startLine() {
  ['LINE_TOKEN', 'LINE_USER_ID', 'WEBHOOK_KEY'].forEach((k) => { if (!prop_(k)) throw new Error('ยังไม่ได้ใส่ ' + k + ' ใน Script Properties'); });
  stopLine();
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  console.log('ตั้งเวลาแล้ว · เริ่มส่งอัตโนมัติ ' + dmy_(LINE_START));
}
/** หยุดส่งรายงานอัตโนมัติ */
function stopLine() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'tick').forEach((t) => ScriptApp.deleteTrigger(t));
}
/** ส่งรายงานของวันนี้เข้า LINE ทันทีเพื่อทดสอบ (ไม่นับเป็นรายงานประจำวัน) */
function testReport() {
  const code = push_(['[ทดสอบ] ข้อความถัดไปคือรายงาน'].concat(dailyReport_(today_(), false)), Utilities.getUuid());
  if (code !== 200) throw new Error('LINE ตอบ ' + code + ' (401 = LINE_TOKEN ผิด · 400 = LINE_USER_ID ผิด · 429 = โควตาหมด)');
  console.log('ส่งเข้า LINE แล้ว');
}

/** ทำงานทุก 5 นาที — ส่งไม่สำเร็จจะลองใหม่รอบถัดไปจนถึง 20:00 */
function tick() {
  const now = new Date();
  const day = Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), hm = Utilities.formatDate(now, TZ, 'HH:mm');
  if (day < LINE_START || hm >= '20:00') return;
  const weekday = Number(Utilities.formatDate(now, TZ, 'u')); // 1 = จันทร์
  if (weekday <= 5 && hm >= '17:15') sendOnce_('DAILY', day, () => dailyReport_(day, false));
  if (day.slice(8) === '01' && hm >= '09:00') {
    const ym = prevMonth_(day);
    if (ym >= MONTHLY_START) sendOnce_('MONTHLY', ym, () => monthlyReport_(ym));
  }
}
function prevMonth_(day) {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  return m === 1 ? (y - 1) + '-12' : y + '-' + ('0' + (m - 1)).slice(-2);
}
/** ส่งครั้งเดียวต่อวัน/เดือน — จำว่า "ส่งแล้ว" เมื่อ LINE รับแล้วเท่านั้น */
function sendOnce_(kind, id, build) {
  if (prop_('SENT_' + kind) === id) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (prop_('SENT_' + kind) === id) return;
    // retry key เดิมทุกครั้งที่ลองใหม่: ถ้ารอบก่อน LINE รับไปแล้วแต่ตอบกลับไม่ถึง LINE จะตอบ 409 และไม่ส่งซ้ำ
    let key = prop_('RETRY_' + kind).split('|');
    if (key[0] !== id) { key = [id, Utilities.getUuid()]; setProp_('RETRY_' + kind, key.join('|')); }
    const code = push_(build(), key[1]);
    if (code !== 200 && code !== 409) throw new Error('LINE ' + kind + ' ' + id + ' ตอบ ' + code);
    setProp_('SENT_' + kind, id);
    console.log('ส่งแล้ว ' + kind + ' ' + id);
  } finally { lock.releaseLock(); }
}

function push_(texts, retryKey) { return line_('push', { to: prop_('LINE_USER_ID'), messages: messages_(texts) }, { 'X-Line-Retry-Key': retryKey }); }
function line_(path, payload, headers) {
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/' + path, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: Object.assign({ Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, headers || {}), payload: JSON.stringify(payload),
  });
  const code = res.getResponseCode();
  if (code !== 200) console.error('LINE ' + path + ' ' + code + ' ' + res.getContentText().slice(0, 300));
  return code;
}
/** ข้อความเดียวหรือหลายข้อความ — ปุ่มลัดอยู่ที่ข้อความสุดท้าย */
function messages_(texts) {
  const b = (label, t) => ({ type: 'action', action: { type: 'message', label: label, text: t } });
  const list = [].concat(texts).map((t) => ({ type: 'text', text: t.slice(0, 5000) }));
  list[list.length - 1].quickReply = { items: [b('รายงานวันนี้', 'รายงาน'), b('รายงานเมื่อวาน', 'รายงาน เมื่อวาน'), b('สรุปเดือนนี้', 'รายเดือน'), b('วิธีใช้', 'help')] };
  return list;
}

/** รับข้อความจาก LINE — เฉพาะ URL ที่มีรหัสถูกต้อง และเฉพาะผู้รับผิดชอบที่ลงทะเบียนไว้ */
function lineWebhook_(e, events) {
  const want = prop_('WEBHOOK_KEY');
  if (!want || !e.parameter || e.parameter.k !== want) return reply_('unauthorized');
  events.forEach((ev) => {
    if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text' || !ev.source || ev.source.userId !== prop_('LINE_USER_ID')) return;
    let text;
    try { text = command_(ev.message.text); } catch (x) { console.error(x); text = 'สร้างรายงานไม่สำเร็จ กรุณาลองใหม่อีกครั้ง'; }
    line_('reply', { replyToken: ev.replyToken, messages: messages_(text) });
  });
  return reply_('ok');
}
function command_(raw) {
  const t = String(raw).trim().replace(/[ \t]+/g, ' '), today = today_();
  const note = Object.keys(NOTE_KEYS).find((k) => t.indexOf(k) === 0);
  if (note) {
    const v = t.slice(note.length).trim();
    if (!v) return 'พิมพ์ข้อความต่อท้ายด้วย เช่น "' + note + ' (รายละเอียด)"\nพิมพ์ "' + note + ' ไม่มี" เพื่อล้าง';
    if (v.length > 500) return 'ข้อความยาวเกิน 500 ตัวอักษร';
    const n = notes_(today); n[NOTE_KEYS[note]] = v;
    setProp_('NOTES', JSON.stringify(n));
    return dailyReport_(today, true);
  }
  let m = /^รายเดือน(?: (\d{1,2})\/(\d{2,4}))?$/.exec(t);
  if (m) {
    const ym = m[1] ? year_(m[2]) + '-' + ('0' + m[1]).slice(-2) : today.slice(0, 7);
    return /^20\d\d-(0[1-9]|1[0-2])$/.test(ym) && ym <= today.slice(0, 7) ? monthlyReport_(ym) : 'เดือนไม่ถูกต้อง เช่น รายเดือน 1/2027';
  }
  m = /^รายงาน(?: ?(เมื่อวาน|วันนี้)| (\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?)?$/.exec(t);
  if (!m) return HELP; // help / วิธีใช้ / ข้อความอื่นที่ไม่ใช่คำสั่ง
  if (m[1] === 'เมื่อวาน') return dailyReport_(Utilities.formatDate(new Date(Date.now() - 864e5), TZ, 'yyyy-MM-dd'), true);
  if (!m[2]) return dailyReport_(today, true);
  const md = '-' + ('0' + m[3]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  let day = (m[4] ? year_(m[4]) : today.slice(0, 4)) + md;
  if (!m[4] && day > today) day = (Number(today.slice(0, 4)) - 1) + md; // ไม่ระบุปี = ครั้งล่าสุดที่ผ่านมา
  const d = new Date(day + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== day || day > today) return 'วันที่ไม่ถูกต้อง เช่น รายงาน 25/12';
  return dailyReport_(day, true);
}
/** ปี ค.ศ. จาก 2027 / 2570 / 27 / 70 */
function year_(s) { let y = Number(s); if (y < 100) y += y >= 60 ? 2500 : 2000; return y > 2400 ? y - 543 : y; }
/** ข้อความความเสี่ยง/ร้องเรียน/ติดขัด ของวันนี้ — เก็บชั่วคราวเฉพาะวันล่าสุด ไม่ลงชีต */
function notes_(day) {
  let n = {};
  try { n = JSON.parse(prop_('NOTES') || '{}'); } catch (x) { /* ใช้ค่าว่าง */ }
  return n.date === day ? n : { date: day };
}

/** แถว EMR ของสาขาในรายงาน { 'YYYY-MM-DD': { total, ..., updated } } */
function emrRows_() {
  const sh = SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName(prop_('TAB') || 'EMR_Daily');
  const out = {};
  if (!sh) return out;
  sh.getDataRange().getValues().slice(1).forEach((v) => {
    if (v[1] !== REPORT_LOCATION) return;
    const r = { updated: v[8] instanceof Date ? Utilities.formatDate(v[8], TZ, 'yyyy-MM-dd HH:mm:ss') : String(v[8]) };
    NUMS.forEach((k, i) => { r[k] = Number(v[i + 2]) || 0; });
    out[dayOf_(v[0])] = r;
  });
  return out;
}

/** รายงานตามเทมเพลต (ส่งต่อเข้ากลุ่มได้ทันที) · onDemand = แนบเวลาข้อมูลเป็นอีกข้อความแยก ไม่ปนในรายงาน */
function dailyReport_(day, onDemand) {
  const r = emrRows_()[day];
  if (!r) return '⚠️ ไม่ได้รับยอดจากระบบ First Aid ของวันที่ ' + dmy_(day) + '\n\nถ้าเปิดบริการ: เปิดระบบ First Aid ไปที่หน้ารายงาน เลือกวันที่ แล้วกด "ส่งยอดใหม่" จากนั้นพิมพ์ "รายงาน ' + dmy_(day).slice(0, 5) + '"\nถ้าปิดบริการ: ไม่ต้องทำอะไร';
  const s = satisfaction_(false).find((x) => x.date === day) || { responses: 0, overall: null };
  const n = notes_(day);
  const revised = onDemand && (day < today_() || prop_('SENT_DAILY') === day);
  const at = r.updated.slice(0, 10) === day ? r.updated.slice(11, 16) : dmy_(r.updated.slice(0, 10)).slice(0, 5) + ' ' + r.updated.slice(11, 16);
  const text = 'ห้องพยาบาล✈️การบินกรุงเทพ สำนักงานใหญ่✈️\n\n' +
    'รายงานผู้รับบริการประจำวันที่ ' + dmy_(day) + ' (08:00-17:30)\n\n' +
    '🚹อัตรากำลัง\n  แพทย์ = 0\n  RN = 1\n  Non RN = 0\n\n' +
    '🚹ยอดรวมผู้รับบริการ = ' + r.total + '\n' +
    '  🩺พบแพทย์ = ไม่มีบริการ\n' +
    '  ✨พบพยาบาล = ' + r.total + '\n' +
    '    🔅RN จ่ายยา = ' + r.medicine + '\n' +
    '    🔅RN ทำแผล = ' + r.wound + '\n' +
    '    🔅เคสปรึกษา = ' + r.consult + '\n' +
    '  🔹Fax claim = ไม่มีบริการ\n  🔹วางบิล = ไม่มีบริการ\n\n' +
    '💥นอนพักห้องพยาบาล = ' + r.rest + '\n' +
    '💥เคสฉุกเฉินส่งต่อ = ' + r.referral + '\n\n' +
    '🔷ประเด็นติดขัด/ข้อเสนอแนะ = ' + (n.issue || 'ไม่มี') + '\n' +
    '🔷Case ความเสี่ยง = ' + (n.risk || 'ไม่มี') + '\n' +
    '🔷Case ร้องเรียน = ' + (n.complaint || 'ไม่มี') + '\n\n' +
    (day < LINE_START && !s.responses ? '🔷ความพึงพอใจ = ' + OLD_CSAT :
    '🔷จำนวนผู้ตอบแบบประเมินความพึงพอใจ = ' + s.responses + ' ราย (' + pct_(r.total ? (s.responses / r.total) * 100 : null, 1) + ')\n' +
    '🔷คะแนนความพึงพอใจ = ' + pct_(r.total && s.overall !== null ? (s.overall / 5) * 100 : null, 1));
  return onDemand ? [text, '☝️ ' + (revised ? 'ฉบับปรับปรุง · ' : '') + 'ข้อมูล ณ ' + at] : [text];
}

/** สูตรเดียวกับ Dashboard: คะแนน = ค่าเฉลี่ยของคะแนนรายวัน ÷ 5 · %RR = ผู้ตอบทั้งเดือน ÷ ผู้รับบริการทั้งเดือน */
function monthlyReport_(ym) {
  const emr = emrRows_(), days = Object.keys(emr).filter((d) => d.slice(0, 7) === ym);
  const sum = (k) => days.reduce((a, d) => a + emr[d][k], 0);
  const cs = satisfaction_(false).filter((x) => x.date.slice(0, 7) === ym && x.responses);
  const responses = cs.reduce((a, x) => a + x.responses, 0), total = sum('total');
  const score = (k) => { const a = cs.filter((x) => x[k] !== null); return a.length ? (a.reduce((t, x) => t + x[k], 0) / a.length / 5) * 100 : null; };
  if (!days.length && !responses) return 'ไม่มีข้อมูลของเดือน' + monthName_(ym);
  return 'ห้องพยาบาล✈️การบินกรุงเทพ สำนักงานใหญ่✈️\n\n' +
    'สรุปประจำเดือน' + monthName_(ym) + (ym === today_().slice(0, 7) ? ' (ถึงวันที่ ' + dmy_(today_()) + ')' : '') + '\n\n' +
    '🚹ยอดรวมผู้รับบริการ = ' + total + '\n' +
    '    🔅RN จ่ายยา = ' + sum('medicine') + '\n' +
    '    🔅RN ทำแผล = ' + sum('wound') + '\n' +
    '    🔅เคสปรึกษา = ' + sum('consult') + '\n' +
    '  วันที่มีผู้รับบริการ = ' + days.filter((d) => emr[d].total).length + ' วัน\n\n' +
    '💥นอนพักห้องพยาบาล = ' + sum('rest') + '\n' +
    '💥เคสฉุกเฉินส่งต่อ = ' + sum('referral') + '\n\n' +
    (ym < MONTHLY_START ? '🔷ความพึงพอใจ = ' + OLD_CSAT :
    '🔷จำนวนผู้ตอบแบบประเมิน = ' + responses + ' ราย (' + pct_(total ? (responses / total) * 100 : null, 2) + ')\n' +
    '🔷ความพึงพอใจโดยรวม = ' + pct_(score('overall'), 2) + '\n' +
    '🔷การล้างมือของพยาบาล = ' + pct_(score('hand'), 2) + '\n' +
    '🔷การให้ข้อมูลของพยาบาล = ' + pct_(score('info'), 2));
}
