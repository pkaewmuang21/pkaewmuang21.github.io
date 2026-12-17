// นำเข้าราคา / ขนาดบรรจุ จากไฟล์ ขออนุมัติซื้อยา.xlsx (ชีต Price) แล้วจับคู่กับยาในคลัง
// ฟังก์ชันส่วนใหญ่ไม่แตะ DOM / Firestore (ทดสอบได้ด้วย Node) · readWorkbook ใช้ ExcelJS ในเบราว์เซอร์

/* ---------------- อ่านไฟล์ ---------------- */
/** ค่าในเซลล์ ExcelJS → ข้อความ (รองรับ rich text / สูตร / hyperlink) */
export function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if (v instanceof Date) return v.toISOString();
    return '';
  }
  return String(v);
}

/**
 * แถวของชีตราคา (array ของ array ค่าเซลล์) → รายการยา
 * หาแถวหัวตารางที่มี "Med. Name" · แถวที่มีข้อความในคอลัมน์ No. แต่ไม่มีชื่อยา = หมวด · "Total" = จบตาราง
 * คืน { items: [{ seq, category, name, price }], sites: [ชื่อคอลัมน์ site] }
 */
export function parsePriceRows(rows) {
  const t = (v) => cellText(v).trim();
  const hi = rows.findIndex((r) => (r || []).some((c) => /^med\.?\s*name$/i.test(t(c))));
  if (hi < 0) throw Object.assign(new Error('ไม่พบหัวตาราง "Med. Name" ในชีตแรก'), { code: 'format' });
  const head = rows[hi].map(t);
  const nameCol = head.findIndex((h) => /^med\.?\s*name$/i.test(h));
  const noCol = head.findIndex((h) => /^no\.?$/i.test(h));
  const totalCol = head.findIndex((h, i) => i > nameCol && /^total\s*am/i.test(h));
  const priceCol = head.findIndex((h) => /price/i.test(h) && !/total/i.test(h));
  if (priceCol < 0) throw Object.assign(new Error('ไม่พบคอลัมน์ราคา (Price)'), { code: 'format' });
  const sites = head.slice(nameCol + 1, totalCol > 0 ? totalCol : priceCol).filter(Boolean);
  const items = [];
  let category = '';
  for (const r of rows.slice(hi + 1)) {
    if (!r) continue;
    const first = t(r[noCol >= 0 ? noCol : 0]);
    const name = t(r[nameCol]);
    if (/^(total|vat|grand)/i.test(first)) break;
    // แถวหมวดรวมเซลล์ A:B — ExcelJS ใส่ค่าเดียวกันให้ทุกเซลล์ที่รวม จึงดูจากคอลัมน์ No. ที่ไม่ใช่ตัวเลข
    if (first && !/^\d+(\.0+)?$/.test(first)) { category = first; continue; }
    if (!name) continue;
    const p = Number(cellText(r[priceCol]).replace(/,/g, ''));
    items.push({ seq: items.length + 1, category, name, price: cellText(r[priceCol]).trim() !== '' && Number.isFinite(p) ? p : null });
  }
  return { items, sites };
}

/** อ่านไฟล์ xlsx (File) ด้วย ExcelJS → parsePriceRows ของชีตที่ชื่อขึ้นต้นด้วย Price (ไม่มี = ชีตแรก) */
export async function readWorkbook(file, ExcelJS) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets.find((w) => /^price/i.test(w.name)) || wb.worksheets[0];
  if (!ws) throw Object.assign(new Error('ไฟล์ไม่มีชีต'), { code: 'format' });
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = (row.values || []).slice(1); });
  return { sheet: ws.name, ...parsePriceRows(rows) };
}

/* ---------------- ชื่อยา ---------------- */
// ส่วนท้ายชื่อที่บอกขนาดบรรจุ เช่น "10 tabs", "1x10 tabs", "25x4 tabs", "(1x100 pcs)", "100x3.3g", "(กล่อง)"
const PACK_TAIL = [
  /\s*\((กล่อง|ตลับ|ขวด|หลอด)\)\s*$/,
  /\s*\(?\s*\d+\s*x\s*\d+(?:\.\d+)?\s*(?:tabs?|caps?|tablets?|g|gm|ply|pcs)?\s*\)?\s*$/i,
  /\s*\(?\s*\d+\s*(?:tabs?|caps?|tablets?|lozenges?|pcs|strips?)\s*\)?\s*$/i,
];
/** ตัดส่วนท้ายที่บอกขนาดบรรจุออกจากชื่อ (ทำซ้ำจนไม่เหลือ) */
export function stripPack(name) {
  let s = String(name || '').trim(), prev;
  do { prev = s; for (const re of PACK_TAIL) s = s.replace(re, '').trim(); } while (s !== prev && s);
  return s || String(name || '').trim();
}
/** ชื่อสำหรับเทียบ: ตัวเล็ก · เครื่องหมายคำพูดแบบเดียว · ตัดจุดท้ายคำ · "450 ml" = "450ml" · gm = g */
export function normName(name) {
  return stripPack(name).toLowerCase()
    .replace(/[”“″]/g, '"').replace(/[’‘]/g, "'")
    .replace(/\.(?=\s|$)/g, '')
    .replace(/(\d)\s+(mg|gm|g|ml|cm|mm|m)\b/g, '$1$2')
    .replace(/(\d)gm\b/g, '$1g')
    .replace(/\s+/g, ' ').trim();
}
const tokens = (s) => normName(s).split(/[^\p{L}\p{M}\p{N}%]+/u).filter(Boolean);
/** คะแนนความเหมือนของชื่อ 0–1 · 1 = ตรงกัน */
export function nameScore(a, b) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const sb = [...tb];
  let common = 0;
  for (const w of ta) { const i = sb.indexOf(w); if (i >= 0) { common++; sb.splice(i, 1); } }
  const dice = (2 * common) / (ta.length + tb.length);
  return x.startsWith(y) || y.startsWith(x) ? Math.max(dice, 0.9) : dice;
}
export const MATCH_MIN = 0.7;

/**
 * จับคู่รายการใน Excel กับยาในคลัง แบบ 1 ต่อ 1 (คู่ที่คะแนนสูงสุดได้ก่อน)
 * คืน array ขนาดเท่า items: { medId, score, status: 'exact' | 'near' | 'none' }
 */
export function matchItems(items, meds) {
  const pairs = [];
  items.forEach((it, i) => meds.forEach((m) => {
    const sc = nameScore(it.name, m.name);
    if (sc >= MATCH_MIN) pairs.push({ i, id: m.id, sc });
  }));
  pairs.sort((a, b) => b.sc - a.sc);
  const out = items.map(() => ({ medId: '', score: 0, status: 'none' }));
  const used = new Set(), done = new Set();
  for (const p of pairs) {
    if (done.has(p.i) || used.has(p.id)) continue;
    done.add(p.i); used.add(p.id);
    out[p.i] = { medId: p.id, score: p.sc, status: p.sc === 1 ? 'exact' : 'near' };
  }
  return out;
}

/* ---------------- ขนาดบรรจุ ---------------- */
// หน่วยสต็อกที่นับเป็นชิ้นย่อย (1 หน่วยสั่งมีหลายชิ้น) · หน่วยอื่น (ขวด หลอด กล่อง แพ็ค ม้วน …) = 1 ต่อ 1
const COUNT_UNITS = ['เม็ด', 'แคปซูล', 'ซอง', 'แผ่น', 'ชิ้น'];
/** จำนวนชิ้นต่อหน่วยสั่งจากชื่อ เช่น "25x4 tabs" = 100, "100x3.3g" = 100, "10 lozenges" = 10 · ไม่พบ = null */
export function packCount(name) {
  const s = String(name || '');
  let m = s.match(/(\d+)\s*x\s*(\d+)\s*(?:tabs?|caps?|tablets?)\b/i);
  if (m) return Number(m[1]) * Number(m[2]);
  m = s.match(/\(?\s*1\s*x\s*(\d+)\s*pcs/i);
  if (m) return Number(m[1]);
  m = s.match(/(\d+)\s*x\s*[\d.]+\s*(?:g|gm|ply)\b/i);
  if (m) return Number(m[1]);
  m = s.match(/(\d+)\s*(?:tabs?|caps?|tablets?|lozenges?|pcs|strips?)\b/i);
  return m ? Number(m[1]) : null;
}
/** หน่วยสต็อกที่น่าจะเป็นของยาใหม่ (เดาจากชื่อ) */
export function guessStockUnit(name) {
  const s = String(name || '').toLowerCase();
  if (/\dcaps?\b|\bcaps?\b/.test(s)) return 'แคปซูล';
  if (/(tabs?|tablets?|lozenges?)\b/.test(s)) return 'เม็ด';
  if (/(pcs|strips?)\b/.test(s)) return 'ชิ้น';
  if (/(cream|gel|ointment|paste)/.test(s)) return 'หลอด';
  if (/\d\s*ml\b/.test(s)) return 'ขวด';
  return '';
}
/**
 * ขนาดบรรจุ + หน่วยสั่งที่เดาจากชื่อใน Excel และหน่วยสต็อกของยา
 * หน่วยสต็อกนับเป็นชิ้น (เม็ด ซอง แผ่น …) → packSize = จำนวนในชื่อ · หน่วยอื่น → 1
 */
export function guessPack(name, stockUnit) {
  const n = packCount(name);
  const unit = stockUnit || guessStockUnit(name);
  if (!n || n <= 1 || !COUNT_UNITS.includes(unit)) return { packSize: 1, packUnit: unit || '' };
  const s = String(name);
  let packUnit = 'กล่อง';
  if (/\(กล่อง\)/.test(s)) packUnit = 'กล่อง';
  else if (/(tabs?|caps?|tablets?)\b/i.test(s) && n <= 20) packUnit = 'แผง';
  return { packSize: n, packUnit };
}

/** หมวดใน Excel → ประเภทยาในคลังที่ตรงหรือขึ้นต้นเหมือนกัน (เช่น "Neuro" → "Neuro Medications") */
export function matchType(category, types) {
  const c = String(category || '').trim().toLowerCase();
  if (!c) return '';
  return types.find((t) => t.toLowerCase() === c) || types.find((t) => t.toLowerCase().startsWith(c)) || String(category).trim();
}

/**
 * แถวสำหรับหน้า verify: ผลจับคู่ + ค่าที่เดา (แก้ได้ในหน้า verify)
 * meds: [{ id, name, type, unit, purchase }]
 */
export function buildImportRows(items, meds) {
  const byId = new Map(meds.map((m) => [m.id, m]));
  const types = [...new Set(meds.map((m) => m.type).filter(Boolean))];
  const match = matchItems(items, meds);
  return items.map((it, i) => {
    const mt = match[i], med = byId.get(mt.medId);
    const g = guessPack(it.name, med?.unit);
    return {
      key: 'r' + i, seq: it.seq, category: it.category, excelName: it.name, price: it.price,
      medId: mt.medId, status: mt.status, score: mt.score, include: !!mt.medId,
      packUnit: g.packUnit, packSize: g.packSize,
      newName: stripPack(it.name), newUnit: guessStockUnit(it.name) || g.packUnit, newType: matchType(it.category, types),
      oldPrice: med?.purchase?.price ?? null,
    };
  });
}
