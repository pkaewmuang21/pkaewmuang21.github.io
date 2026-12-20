// นำ backup JSON (จาก import_export.html) เข้า Firestore Emulator ผ่าน REST — ไม่ต้อง login ไม่ผ่าน browser
//   node emulator/seed.mjs <backup.json> [--clear] [--host 127.0.0.1:8080]
//   --clear : ล้างข้อมูลทั้งหมดใน emulator ก่อนนำเข้า
// ยิงได้เฉพาะ emulator บนเครื่อง (host ต้องเป็น 127.0.0.1 / localhost) — กันพลาดไปเขียนฐานข้อมูลจริง
import fs from 'node:fs';

const PROJECT = 'pg-firstaid';
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--host');
const clear = args.includes('--clear');
const host = args.includes('--host') ? args[args.indexOf('--host') + 1] : '127.0.0.1:8080';

if (!file) { console.error('ใช้: node emulator/seed.mjs <backup.json> [--clear] [--host 127.0.0.1:8080]'); process.exit(1); }
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) { console.error(`host ต้องเป็น emulator บนเครื่อง (ได้ ${host})`); process.exit(1); }

const base = `http://${host}/v1/projects/${PROJECT}/databases/(default)/documents`;
const H = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }; // owner = ข้าม security rules ของ emulator

// ค่าแบบเดียวกับ decodeValue() ใน import_export.html → Firestore REST Value
function val(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(val) } };
  if (v.__type === 'timestamp') return { timestampValue: new Date(v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6)).toISOString() };
  if (v.__type === 'geopoint') return { geoPointValue: { latitude: v.latitude, longitude: v.longitude } };
  if (v.__type === 'ref') return { referenceValue: `projects/${PROJECT}/databases/(default)/documents/${v.path}` };
  return { mapValue: { fields: fields(v) } };
}
const fields = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, x]) => [k, val(x)]));

async function call(url, init) {
  let r;
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(60000) }); }
  catch (e) { throw new Error(`ต่อ emulator ที่ ${host} ไม่ได้ (${e.cause?.code || e.name}) — เปิด emulator/start-emu.cmd แล้วหรือยัง`); }
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json().catch(() => ({}));
}

const json = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!json.collections) { console.error('ไฟล์นี้ไม่ใช่ backup จาก import_export.html (ไม่มี collections)'); process.exit(1); }

if (clear) {
  await call(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE', headers: H });
  console.log('ล้างข้อมูลใน emulator แล้ว');
}

// รวมทุกเอกสาร (รวม subcollection) แล้วเขียนทีละ 400 ด้วย batchWrite (ไม่ล็อกข้ามชุด)
const writes = [];
const counts = {};
for (const [col, docs] of Object.entries(json.collections)) {
  for (const d of docs) {
    if (!d.id) continue;
    if (!d.orphan) { writes.push({ update: { name: `projects/${PROJECT}/databases/(default)/documents/${col}/${d.id}`, fields: fields(d.data) } }); counts[col] = (counts[col] || 0) + 1; }
    for (const [sub, subDocs] of Object.entries(d.sub || {})) {
      for (const s of subDocs) {
        if (!s.id) continue;
        writes.push({ update: { name: `projects/${PROJECT}/databases/(default)/documents/${col}/${d.id}/${sub}/${s.id}`, fields: fields(s.data) } });
        counts[`${col}/${sub}`] = (counts[`${col}/${sub}`] || 0) + 1;
      }
    }
  }
}

let done = 0, failed = 0;
for (let i = 0; i < writes.length; i += 400) {
  const chunk = writes.slice(i, i + 400);
  const r = await call(`${base}:batchWrite`, { method: 'POST', headers: H, body: JSON.stringify({ writes: chunk }) });
  (r.status || []).forEach((s, j) => { if (s.code) { failed++; console.error(`  ✗ ${chunk[j].update.name.split('/documents/')[1]}: ${s.message}`); } else done++; });
  process.stdout.write(`\r  เขียนแล้ว ${done}/${writes.length}`);
}
console.log(`\nนำเข้าเสร็จ (exportedAt ${json.exportedAt || '-'}): ${done} docs${failed ? ` · ผิดพลาด ${failed}` : ''}`);
for (const [k, n] of Object.entries(counts)) console.log(`  ${k}: ${n}`);
process.exit(failed ? 1 : 0);
