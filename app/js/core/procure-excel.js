// ใบสั่งยาหลาย site: จัดกลุ่มรายการยา + Export Excel ตามแบบไฟล์ ขออนุมัติซื้อยา.xlsx
//   ชีต 1 "Price(MMM-YY)" : ยา × site · ช่องเบิกจาก HDQ เป็นข้อความ "20S" พื้นชมพู (SUM ไม่นับ) · Total / VAT 7% / Grand Total
//   ชีต 2 "MMM-YY"        : ใบขออนุมัติ แบ่งครึ่งซ้าย/ขวา เฉพาะจำนวนซื้อ
// ฟังก์ชันจัดข้อมูล (orderGroups / orderSheetModel) ไม่แตะ DOM — ทดสอบได้ด้วย Node
import { stripPack } from './procure-import.js';

const EN_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TH_MON = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

/**
 * ยาในใบสั่ง: ยาที่ active ทั้งหมด + ยาที่มีอยู่ใน Card (แม้ Inactive) · จัดกลุ่มตามประเภท
 * เรียงกลุ่มตามลำดับในไฟล์ที่นำเข้า (purchase.seq น้อยสุดของกลุ่ม) แล้วตามชื่อ · ในกลุ่มเรียง seq แล้วชื่อ
 * คืน [{ type, meds: [...] }]
 */
export function orderGroups(meds, keepIds = new Set()) {
  const seq = (m) => (m.purchase?.seq ?? Infinity);
  const list = meds.filter((m) => m.active || keepIds.has(m.id));
  const map = new Map();
  for (const m of list) {
    const t = m.type || 'อื่น ๆ';
    if (!map.has(t)) map.set(t, []);
    map.get(t).push(m);
  }
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '', 'th');
  const groups = [...map].map(([type, ms]) => ({ type, meds: ms.sort((a, b) => seq(a) - seq(b) || byName(a, b)) }));
  const first = (g) => Math.min(...g.meds.map(seq));
  return groups.sort((a, b) => first(a) - first(b) || a.type.localeCompare(b.type, 'th'));
}

/** Card items → ค่าในใบสั่ง { [medId]: { [siteId]: { buy, hq } } } · qty ของ Card = ซื้อของ site หลัก */
export function valuesFromItems(items, hqId) {
  const v = {};
  for (const i of items || []) {
    if (!i.medId) continue;
    const row = (v[i.medId] ||= {});
    if (Number(i.qty) > 0) row[hqId] = { buy: Number(i.qty), hq: 0 };
    for (const [sid, x] of Object.entries(i.sites || {})) row[sid] = { buy: Number(x?.buy) || 0, hq: Number(x?.hq) || 0 };
  }
  return v;
}

/** ค่าในใบสั่ง → values ของ saveOrderSheet() { [medId]: { qty, sites } } */
export function valuesToSave(v, hqId) {
  const out = {};
  for (const [medId, row] of Object.entries(v)) {
    const sites = {};
    for (const [sid, x] of Object.entries(row)) if (sid !== hqId) sites[sid] = { buy: x.buy || null, hq: x.hq || null };
    out[medId] = { qty: row[hqId]?.buy || null, sites };
  }
  return out;
}

/** รวมจำนวนซื้อทุก site ของยา 1 ตัว (หน่วยสั่ง) */
export const totalBuy = (row) => Object.values(row || {}).reduce((s, x) => s + (Number(x.buy) || 0), 0);

/** ชื่อในใบขออนุมัติ (ชีต 2): ชื่อไม่มีขนาดบรรจุ + "(1x10)" ถ้าเป็นแผง หรือ "(ขวด 1x1)" */
export function approvalName(m, p) {
  const base = stripPack(p?.orderName || m.name || '');
  const size = p?.packSize || 1, unit = p?.packUnit || m.unit || '';
  return `${base} (${unit === 'แผง' || !unit ? '' : unit + ' '}1x${size})`;
}

/** "2026-11" → { sheet1: 'Price(Nov-26)', sheet2: 'Nov-26', th: 'พฤศจิกายน 2569' } */
export function periodNames(period) {
  const [y, m] = String(period).split('-').map(Number);
  const tag = `${EN_MON[m - 1]}-${String(y).slice(-2)}`;
  return { sheet1: `Price(${tag})`, sheet2: tag, th: `${TH_MON[m - 1]} ${y + 543}` };
}

/**
 * ข้อมูลของทั้ง 2 ชีต (ไม่ขึ้นกับ ExcelJS)
 * sites: [{ id, name, hq }] · groups: orderGroups() · v: ค่าในใบสั่ง · priceOf(m) → { price, packUnit, packSize, orderName }
 * rows: [{ kind: 'cat', type } | { kind: 'med', no, m, name, name2, cells: [number | string | null], notes: [string|null], amount, price }]
 */
export function orderSheetModel({ sites, groups, v, priceOf }) {
  const rows = [];
  let no = 0, total = 0;
  for (const g of groups) {
    rows.push({ kind: 'cat', type: g.type });
    for (const m of g.meds) {
      const p = priceOf(m) || {};
      const row = v[m.id] || {};
      const cells = [], notes = [];
      for (const s of sites) {
        const x = row[s.id] || {};
        const buy = Number(x.buy) || 0, hq = s.hq ? 0 : Number(x.hq) || 0;
        // ช่องเดียวต่อ site: ซื้อ = ตัวเลข · เบิกอย่างเดียว = "20S" · มีทั้งคู่ = ตัวเลขซื้อ + หมายเหตุจำนวนเบิก
        cells.push(buy || (hq ? `${hq}S` : null));
        notes.push(buy && hq ? `เบิกจาก HDQ ${hq} ${p.packUnit || m.unit || ''}`.trim() : null);
      }
      const amount = totalBuy(Object.fromEntries(sites.map((s) => [s.id, row[s.id] || {}])));
      const price = p.price ?? null;
      total += amount * (price || 0);
      rows.push({ kind: 'med', no: ++no, m, name: p.orderName || m.name || '', name2: approvalName(m, p), cells, notes, amount, price });
    }
  }
  const vat = Math.round(total * 7) / 100;
  return { rows, total, vat, grand: Math.round((total + vat) * 100) / 100 };
}

/* ---------------- ExcelJS ---------------- */
const FONT = 'TH SarabunPSK';
const thin = { style: 'thin', color: { argb: 'FF9AA3AD' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const FILL = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const HEAD = FILL('FFD9EAD3'), CAT = FILL('FFFFF2CC'), PINK = FILL('FFF8CBDD'), TOTAL = FILL('FFEDEDED');
const colL = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

function style(ws, r1, c1, r2, c2, { fill, bold, align } = {}) {
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
    const cell = ws.getCell(r, c);
    cell.border = BORDER;
    cell.font = { name: FONT, size: 14, bold: !!bold };
    if (fill) cell.fill = fill;
    if (align) cell.alignment = { horizontal: align, vertical: 'middle' };
  }
}

/** สร้าง workbook (ExcelJS) จาก orderSheetModel */
export function buildOrderWorkbook(ExcelJS, { period, sites, model }) {
  const names = periodNames(period);
  const title = `รายการสั่งซื้อยาเพิ่ม ห้องพยาบาล ประจำเดือน ${names.th}`;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'First Aid'; wb.created = new Date();

  /* ชีต 1: ยา × site */
  const ws = wb.addWorksheet(names.sheet1, { views: [{ state: 'frozen', xSplit: 2, ySplit: 2 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  const S = sites.length, cAmt = 3 + S, cPrice = cAmt + 1, cTot = cAmt + 2; // คอลัมน์ (1-based)
  const L = (c) => colL(c - 1);
  ws.columns = [{ width: 6 }, { width: 57 }, ...sites.map((s) => ({ width: Math.max(8, Math.min(14, s.name.length + 2)) })), { width: 14 }, { width: 16 }, { width: 16 }];
  ws.mergeCells(1, 1, 1, cTot);
  ws.getCell(1, 1).value = title;
  style(ws, 1, 1, 1, cTot, { bold: true, align: 'center', fill: HEAD });
  ws.getRow(2).values = ['No.', 'Med. Name', ...sites.map((s) => s.name), 'Total Amount', 'Price (Samrong)', 'Total price'];
  style(ws, 2, 1, 2, cTot, { bold: true, align: 'center', fill: HEAD });
  let r = 3;
  const firstMed = 3;
  for (const row of model.rows) {
    if (row.kind === 'cat') {
      ws.mergeCells(r, 1, r, 2);
      ws.getCell(r, 1).value = row.type;
      style(ws, r, 1, r, cTot, { bold: true, fill: CAT });
      r++; continue;
    }
    ws.getCell(r, 1).value = row.no;
    ws.getCell(r, 2).value = row.name;
    style(ws, r, 1, r, cTot);
    ws.getCell(r, 1).alignment = { horizontal: 'center' };
    row.cells.forEach((v, k) => {
      const cell = ws.getCell(r, 3 + k);
      cell.alignment = { horizontal: 'center' };
      if (v == null) return;
      cell.value = v;
      if (typeof v === 'string') cell.fill = PINK;
      if (row.notes[k]) cell.note = row.notes[k];
    });
    ws.getCell(r, cAmt).value = { formula: `SUM(${L(3)}${r}:${L(2 + S)}${r})`, result: row.amount };
    ws.getCell(r, cAmt).alignment = { horizontal: 'center' };
    if (row.price != null) { ws.getCell(r, cPrice).value = row.price; ws.getCell(r, cPrice).numFmt = '#,##0.##'; }
    ws.getCell(r, cTot).value = { formula: `${L(cAmt)}${r}*${L(cPrice)}${r}`, result: row.amount * (row.price || 0) };
    ws.getCell(r, cTot).numFmt = '#,##0.00;-#,##0.00;""';
    ws.getCell(r, cAmt).numFmt = '0;-0;""';
    r++;
  }
  const lastMed = r - 1;
  const totals = [['Total', `SUM(${L(cTot)}${firstMed}:${L(cTot)}${lastMed})`, model.total], ['Vat 7%', `${L(cAmt)}${r}*0.07`, model.vat], ['Grand Total', `${L(cAmt)}${r}+${L(cAmt)}${r + 1}`, model.grand]];
  totals.forEach(([label, f, res], k) => {
    const rr = r + k;
    ws.mergeCells(rr, 1, rr, cAmt - 1); ws.mergeCells(rr, cAmt, rr, cTot);
    ws.getCell(rr, 1).value = label;
    ws.getCell(rr, cAmt).value = { formula: f, result: res };
    style(ws, rr, 1, rr, cTot, { bold: true, fill: TOTAL });
    ws.getCell(rr, 1).alignment = { horizontal: 'right' };
    ws.getCell(rr, cAmt).numFmt = '#,##0.00';
    ws.getCell(rr, cAmt).alignment = { horizontal: 'center' };
  });

  /* ชีต 2: ใบขออนุมัติ แบ่งครึ่งซ้าย (A–E) / ขวา (G–K) */
  const w2 = wb.addWorksheet(names.sheet2, { views: [{ state: 'frozen', ySplit: 2 }], pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  w2.columns = [{ width: 6 }, { width: 53 }, { width: 12 }, { width: 12 }, { width: 13 }, { width: 2 }, { width: 6 }, { width: 53 }, { width: 12 }, { width: 12 }, { width: 13 }];
  w2.mergeCells('A1:K1');
  w2.getCell('A1').value = title;
  style(w2, 1, 1, 1, 11, { bold: true, align: 'center', fill: HEAD });
  w2.getRow(2).values = ['No.', 'Med. Name', 'Amount', 'Price', 'Total (baht)', null, 'No.', 'Med. Name', 'Amount', 'Price', 'Total (baht)'];
  style(w2, 2, 1, 2, 5, { bold: true, align: 'center', fill: HEAD });
  style(w2, 2, 7, 2, 11, { bold: true, align: 'center', fill: HEAD });
  const n = model.rows.length;
  const leftN = Math.ceil((n + 3) / 2);
  const halves = [[model.rows.slice(0, leftN), 1], [model.rows.slice(leftN), 7]];
  const ends = [];
  for (const [rows, c0] of halves) {
    let rr = 3;
    for (const row of rows) {
      if (row.kind === 'cat') {
        w2.mergeCells(rr, c0, rr, c0 + 1);
        w2.getCell(rr, c0).value = row.type;
        style(w2, rr, c0, rr, c0 + 4, { bold: true, fill: CAT });
      } else {
        const C = colL(c0 + 1), D = colL(c0 + 2);
        w2.getCell(rr, c0).value = row.no;
        w2.getCell(rr, c0 + 1).value = row.name2;
        if (row.amount) w2.getCell(rr, c0 + 2).value = row.amount;
        if (row.price != null) w2.getCell(rr, c0 + 3).value = row.price;
        w2.getCell(rr, c0 + 4).value = { formula: `${C}${rr}*${D}${rr}`, result: row.amount * (row.price || 0) };
        style(w2, rr, c0, rr, c0 + 4);
        w2.getCell(rr, c0).alignment = { horizontal: 'center' };
        w2.getCell(rr, c0 + 2).alignment = { horizontal: 'center' };
        w2.getCell(rr, c0 + 3).numFmt = '#,##0.##';
        w2.getCell(rr, c0 + 4).numFmt = '#,##0.00;-#,##0.00;""';
      }
      rr++;
    }
    ends.push(rr - 1);
  }
  const t0 = Math.max(ends[1] + 1, 3);
  const sumF = `SUM(E3:E${Math.max(ends[0], 3)},K3:K${Math.max(ends[1], 3)})`;
  [['Total', sumF, model.total], ['Vat 7%', `I${t0}*0.07`, model.vat], ['Grand Total', `I${t0}+I${t0 + 1}`, model.grand]].forEach(([label, f, res], k) => {
    const rr = t0 + k;
    w2.mergeCells(rr, 7, rr, 8); w2.mergeCells(rr, 9, rr, 11);
    w2.getCell(rr, 7).value = label;
    w2.getCell(rr, 9).value = { formula: f, result: res };
    style(w2, rr, 7, rr, 11, { bold: true, fill: TOTAL });
    w2.getCell(rr, 7).alignment = { horizontal: 'right' };
    w2.getCell(rr, 9).numFmt = '#,##0.00';
    w2.getCell(rr, 9).alignment = { horizontal: 'center' };
  });
  return wb;
}

/** ดาวน์โหลด ขออนุมัติซื้อยา_YYYY-MM.xlsx */
export async function exportOrderSheet({ period, sites, model }) {
  const { need, download } = await import('./excel.js');
  const ExcelJS = await need('ExcelJS');
  const wb = buildOrderWorkbook(ExcelJS, { period, sites, model });
  download(await wb.xlsx.writeBuffer(), `ขออนุมัติซื้อยา_${period}.xlsx`);
}
