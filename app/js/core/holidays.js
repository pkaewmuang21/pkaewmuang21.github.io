// วันหยุดนักขัตฤกษ์ไทย + การนับวันทำการ (ใช้คำนวณ Due Date ของ Follow-up Card)
// ข้อมูลมาจากปฏิทินสาธารณะของ Google (.ics) — scripts/fetch-holidays.mjs แปลงเป็น data/holidays.json
// ตอน deploy (GitHub Actions รันทุกสัปดาห์) เพราะเบราว์เซอร์ดึง .ics ของ Google ตรงไม่ได้ (CORS)
import { ymd } from './format.js';

const parse = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00');

let loading = null;
/** { years: Set<'YYYY'>, days: Map<'YYYY-MM-DD', name> } — โหลดไม่ได้จะ throw */
function load() {
  if (!loading) {
    loading = fetch(new URL('../../data/holidays.json', import.meta.url), { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error(`holidays.json ${r.status}`); return r.json(); })
      .then((j) => ({ years: new Set(j.years || []), days: new Map(Object.entries(j.days || {})) }))
      .catch((e) => { loading = null; throw e; });
  }
  return loading;
}

/** วันหยุดของปี → Map('YYYY-MM-DD' → ชื่อ) — ไม่มีข้อมูลของปีนั้นจะ throw */
export async function holidaysOf(year) {
  const h = await load();
  if (!h.years.has(String(year))) throw new Error(`ไม่มีข้อมูลวันหยุดปี ${year}`);
  return new Map([...h.days].filter(([d]) => d.startsWith(year + '-')));
}

/**
 * นับวันทำการถัดจาก from ไป n วัน (ไม่นับเสาร์-อาทิตย์และวันหยุดนักขัตฤกษ์)
 * คืน { date: 'YYYY-MM-DD', skipped: [{ date, name }], calendarOk }
 * calendarOk = false ถ้าโหลดปฏิทินวันหยุดไม่ได้ (นับเฉพาะเสาร์-อาทิตย์)
 */
export async function addWorkingDays(from, n) {
  const d = parse(from);
  const skipped = [];
  let calendarOk = true;
  const cache = new Map();
  const holidaysFor = async (y) => {
    if (!cache.has(y)) {
      try { cache.set(y, await holidaysOf(y)); } catch (e) { console.error('holidays', e); calendarOk = false; cache.set(y, new Map()); }
    }
    return cache.get(y);
  };
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const name = (await holidaysFor(d.getFullYear())).get(ymd(d));
    if (name) { skipped.push({ date: ymd(d), name }); continue; }
    left--;
  }
  return { date: ymd(d), skipped, calendarOk };
}

/** จำนวนวันทำการจากวันนี้ถึง due (0 = ครบกำหนดวันนี้หรือเลยแล้ว) */
export async function workingDaysUntil(due, today = new Date()) {
  const end = parse(due), d = parse(ymd(today));
  if (end <= d) return 0;
  let n = 0;
  while (d < end) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    let hol;
    try { hol = await holidaysOf(d.getFullYear()); } catch { hol = new Map(); }
    if (!hol.has(ymd(d))) n++;
  }
  return n;
}

/** วันหยุดทั้งหมดที่มีข้อมูล → { years: Set, days: Map('YYYY-MM-DD' → ชื่อ) } (ใช้นับวันเปิดให้บริการใน Dashboard) */
export async function allHolidays() { return load(); }
