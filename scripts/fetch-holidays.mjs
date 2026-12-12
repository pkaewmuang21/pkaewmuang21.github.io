// ดึงวันหยุดนักขัตฤกษ์ไทยจากปฏิทินสาธารณะของ Google (ไฟล์ .ics — ไม่ต้องใช้ API key)
// แล้วเขียนเป็น app/data/holidays.json ให้แอปอ่านจาก origin เดียวกัน (เบราว์เซอร์ดึง .ics ตรงไม่ได้เพราะ CORS)
// ใช้: node scripts/fetch-holidays.mjs  — ถ้าดึงไม่ได้จะไม่เขียนทับไฟล์เดิม
import { writeFileSync, mkdirSync } from 'node:fs';

const CAL = 'en.th#holiday@group.v.calendar.google.com';
const URL_ICS = `https://calendar.google.com/calendar/ical/${encodeURIComponent(CAL)}/public/basic.ics`;
const OUT = new URL('../app/data/holidays.json', import.meta.url);

const res = await fetch(URL_ICS);
if (!res.ok) { console.error(`ดึงปฏิทินไม่สำเร็จ: HTTP ${res.status}`); process.exit(1); }
const text = (await res.text()).replace(/\r?\n[ \t]/g, ''); // unfold บรรทัดที่ต่อกัน

const ymd = (d) => d.toISOString().slice(0, 10);
const parse = (v) => new Date(Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)));
const days = {};
for (const block of text.split('BEGIN:VEVENT').slice(1)) {
  const get = (k) => (block.match(new RegExp(`^${k}[^:\\n]*:(.*)$`, 'm')) || [])[1]?.trim() || '';
  if (!/public holiday/i.test(get('DESCRIPTION'))) continue; // ตัด Observance (วันสำคัญที่ไม่ใช่วันหยุด)
  const start = get('DTSTART'), end = get('DTEND');
  if (!/^\d{8}$/.test(start)) continue;
  const name = get('SUMMARY').replace(/\\,/g, ',').replace(/\;/g, ';');
  for (let d = parse(start), e = /^\d{8}$/.test(end) ? parse(end) : new Date(parse(start).getTime() + 864e5); d < e; d = new Date(d.getTime() + 864e5)) {
    days[ymd(d)] = days[ymd(d)] ? `${days[ymd(d)]} / ${name}` : name;
  }
}
const sorted = Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
const years = [...new Set(Object.keys(sorted).map((d) => d.slice(0, 4)))];
if (!years.length) { console.error('ไม่พบวันหยุดในปฏิทิน — ไม่เขียนทับไฟล์เดิม'); process.exit(1); }
mkdirSync(new URL('.', OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ source: URL_ICS, fetchedAt: new Date().toISOString(), years, days: sorted }, null, 1) + '\n');
console.log(`เขียน ${Object.keys(sorted).length} วันหยุด (ปี ${years.join(', ')}) → app/data/holidays.json`);
