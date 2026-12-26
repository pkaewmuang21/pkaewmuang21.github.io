// หน้า "รายงาน" — #/reports?tab=diagnosis&p=month&from=YYYY-MM-DD&to=YYYY-MM-DD&loc=
import { html, icon, $, $$, emptyState, skelLines, toast, busy } from '../core/ui.js';
import { session } from '../core/session.js';
import { setParams } from '../core/router.js';
import { dateMedium, dateShort, ymd, toDate } from '../core/format.js';
import { serviceOf, isReferral, systemColors, systemPill } from '../core/codes.js';
import * as api from '../data/api.js';
import * as co from '../data/coord.js';
import { emrSyncOn, ensureTestKey, resendRange } from '../data/emr-sync.js';

const TABS = [
  { id: 'serviceType', label: 'ประเภทบริการ', ic: 'stethoscope' },
  { id: 'department', label: 'แผนก', ic: 'grid' },
  { id: 'diagnosis', label: 'การวินิจฉัย + Disease system', ic: 'clipboard' },
  { id: 'medicine', label: 'การใช้ยา', ic: 'pill' },
  { id: 'patient', label: 'รายผู้ใช้บริการ', ic: 'list' },
  { id: 'coord', label: 'งานประสานงาน (Workload)', ic: 'clipboardCheck' },
];
const PRESETS = [
  { id: 'today', label: 'วันนี้' },
  { id: 'week', label: 'สัปดาห์นี้' },
  { id: 'month', label: 'เดือนนี้' },
  { id: 'lastMonth', label: 'เดือนที่แล้ว' },
  { id: 'year', label: '12 เดือน' },
  { id: 'custom', label: 'กำหนดเอง' },
];
const TOP_BARS = 10;

function presetRange(id) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  if (id === 'today') return [ymd(t), ymd(t)];
  if (id === 'week') { const s = new Date(t); s.setDate(t.getDate() - ((t.getDay() + 6) % 7)); return [ymd(s), ymd(t)]; }
  if (id === 'year') return [ymd(new Date(t.getFullYear(), t.getMonth() - 11, 1)), ymd(t)];
  if (id === 'lastMonth') return [ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), ymd(new Date(t.getFullYear(), t.getMonth(), 0))];
  return [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)]; // month
}
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
function rangeText(a, b) {
  const d1 = parseDay(a), d2 = parseDay(b);
  if (a === b) return dateMedium(d1);
  if (d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth()) return `${d1.getDate()} – ${dateMedium(d2)}`;
  return `${dateMedium(d1)} – ${dateMedium(d2)}`;
}
const pct = (v, t) => (t ? (v / t) * 100 : 0);
const fmtPct = (v, t) => `${pct(v, t).toFixed(1)}%`;

let root, st;

export default {
  async mount(el, params) {
    root = el;
    const p = PRESETS.some((x) => x.id === params.p) ? params.p : (params.from ? 'custom' : 'month');
    const [from, to] = p === 'custom' && params.from && params.to ? [params.from, params.to] : presetRange(p);
    st = {
      tab: TABS.some((t) => t.id === params.tab) ? params.tab : 'serviceType',
      preset: p, from, to,
      loc: session.staff.isAdmin ? (params.loc || '') : session.staff.location,
      locations: [], data: null, err: false, token: 0,
      dxGroup: params.group === 'system', // ตารางการวินิจฉัย: จัดกลุ่มตาม Disease system
    };
    renderShell();
    if (session.staff.isAdmin) {
      api.listLocations().then((l) => { st.locations = l; renderFilters(); }).catch(() => {});
    }
    load();
  },
};

/* ---------------- data ---------------- */
async function load() {
  loadCoord();
  const token = ++st.token;
  st.data = null; st.err = false;
  syncParams();
  renderBody();
  try {
    const [cards, employees, icdLookup, icdList] = await Promise.all([
      api.listOpdCardsInRange(st.from, st.to, st.loc, session.staff),
      api.getEmployees(),
      api.icdLookup(),
      api.getIcd10(),
    ]);
    if (token !== st.token) return;
    const emp = new Map(employees.map((e) => [e.id, e]));
    st.data = { cards, emp, icd: icdLookup, sysColor: systemColors(icdList.map((x) => x.disease_system)) };
  } catch (e) {
    console.error(e);
    if (token !== st.token) return;
    st.err = true;
  }
  renderBody();
}

/* งานประสานงาน (Task 3) — ไม่ผูก location · โหลดแยกจากบันทึกการรักษา */
async function loadCoord() {
  st.co = null; st.coErr = false;
  try { st.co = await co.listCoordinations(); } catch (e) { console.error('coord', e); st.coErr = true; }
  if (st.tab === 'coord') renderBody();
}
const TH_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const monthText = (m) => { const [y, mm] = m.split('-').map(Number); return `${TH_MONTH[mm - 1]} ${y + 543}`; };
function monthsIn(from, to) {
  const out = []; const [y1, m1] = from.split('-').map(Number); const [y2, m2] = to.split('-').map(Number);
  for (let y = y1, m = m1; y < y2 || (y === y2 && m <= m2); m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
}
function coordCompute() {
  const months = monthsIn(st.from, st.to);
  const rows = co.monthlyWorkload(st.co, months);
  const W = co.WORKSTREAMS;
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return {
    rowsData: rows,
    tableTitle: 'Monthly Workload ตาม Workstream',
    header: ['เดือน', ...W.map((w) => w.label), 'รวม'], align: ['', ...W.map(() => 'r'), 'r'],
    rows: rows.map((r) => [monthText(r.month), ...W.map((w) => r[w.id]), r.total]),
    total: ['รวม', ...W.map((w) => sum(w.id)), sum('total')],
    chart: { title: 'Workload ตาม Workstream', labels: W.map((w) => w.label), values: W.map((w) => sum(w.id)) },
  };
}
function coordBody(body) {
  const exp = $('[data-export]', root);
  if (st.coErr) { exp.disabled = true; body.innerHTML = String(html`<div class="card">${emptyState({ ic: 'wifiOff', err: true, title: 'โหลดงานประสานงานไม่สำเร็จ', action: html`<button class="btn" data-retry>${icon('refresh')}ลองอีกครั้ง</button>` })}</div>`); $('[data-retry]', body).onclick = loadCoord; return; }
  if (!st.co) { exp.disabled = true; body.innerHTML = String(html`<div class="card rcard">${skelLines(6, 22)}</div>`); return; }
  const r = coordCompute(); st.current = r; exp.disabled = false;
  const W = co.WORKSTREAMS;
  const uniq = (ws) => new Set(r.rowsData.flatMap((x) => (ws ? x.cases[ws] : W.flatMap((w) => x.cases[w.id])).map((c) => c.id))).size;
  const sel = st.coSel && r.rowsData.find((x) => x.month === st.coSel.month);
  const selCases = sel ? (st.coSel.ws ? sel.cases[st.coSel.ws] : W.flatMap((w) => sel.cases[w.id])) : [];
  const cell = (month, ws, v) => html`<td class="r num">${v ? html`<button type="button" class="linkbtn${st.coSel?.month === month && (st.coSel?.ws || '') === ws ? ' on' : ''}" data-cell="${month}|${ws}">${v}</button>` : html`<span class="muted">0</span>`}</td>`;
  const actsIn = (c, m) => [ ...(toDate(c.createdAt) && ymd(toDate(c.createdAt)).startsWith(m) ? ['สร้างงาน'] : []), ...(c.followups || []).filter((f) => String(f.date).startsWith(m)).map((f) => `Follow-up ${dateShort(f.date + 'T00:00')}`)];
  body.innerHTML = String(html`
    <div class="stats">
      <div class="stat"><span class="k">งานประสานงานที่มี Action</span><span class="v">${uniq('')}<small>กรณี</small></span><span class="small muted">${rangeText(st.from, st.to)} · นับ 1 ครั้ง/เดือน/กรณี</span></div>
      ${W.map((w) => html`<div class="stat"><span class="k">${w.label}</span><span class="v">${uniq(w.id)}<small>กรณี</small></span><span class="small muted">${r.total[1 + W.indexOf(w)]} ครั้ง-เดือน</span></div>`)}
    </div>
    <section class="card rtable">
      <div class="rtable-h"><h2>${r.tableTitle}</h2><span class="small muted">นับเดือนที่สร้างงานหรือมี Follow-up · Reminder ไม่นับ · คลิกตัวเลขเพื่อดูรายการ</span></div>
      <div class="scroll-x"><table class="table">
        <thead><tr>${r.header.map((h, i) => html`<th class="${i ? 'r' : ''}">${h}</th>`)}</tr></thead>
        <tbody>${r.rowsData.map((x) => html`<tr><td>${monthText(x.month)}</td>${W.map((w) => cell(x.month, w.id, x[w.id]))}${cell(x.month, '', x.total)}</tr>`)}</tbody>
        <tfoot><tr>${r.total.map((v, i) => html`<td class="${i ? 'r num' : ''}">${v}</td>`)}</tr></tfoot>
      </table></div>
    </section>
    ${sel ? html`<section class="card rtable">
      <div class="rtable-h"><h2>${monthText(sel.month)} · ${st.coSel.ws ? co.wsOf(st.coSel.ws).label : 'ทุก Workstream'}</h2><span class="small muted">${selCases.length} กรณี</span></div>
      <div class="scroll-x"><table class="table">
        <thead><tr><th>รหัส</th><th>Subject</th><th>Workstream</th><th>หน่วยงาน</th><th>Action ในเดือน</th><th>สถานะ</th></tr></thead>
        <tbody>${selCases.map((c) => html`<tr><td class="num"><a href="#/coordination?${c.status === 'completed' ? 'tab=history&' : ''}id=${c.id}">${c.code}</a></td><td>${c.subject}</td><td>${co.wsOf(c.workstream)?.short}</td><td>${c.party}</td><td class="small">${actsIn(c, sel.month).join(', ')}</td><td>${co.CO_STATUS[c.status]}</td></tr>`)}</tbody>
      </table></div>
    </section>` : ''}`);
  body.querySelectorAll('[data-cell]').forEach((b) => (b.onclick = () => {
    const [month, ws] = b.dataset.cell.split('|');
    st.coSel = st.coSel?.month === month && (st.coSel.ws || '') === ws ? null : { month, ws };
    renderBody();
  }));
}

function syncParams() {
  setParams({ tab: st.tab, p: st.preset, from: st.preset === 'custom' ? st.from : '', to: st.preset === 'custom' ? st.to : '', loc: session.staff.isAdmin ? st.loc : '', group: st.tab === 'diagnosis' && st.dxGroup ? 'system' : '' });
}

/* ---------------- layout ---------------- */
function renderShell() {
  root.innerHTML = String(html`
    <div class="page">
      <div class="page-head">
        <div><h1>รายงาน</h1><p>สรุปการให้บริการห้องพยาบาลตามช่วงเวลา</p></div>
        <div class="tools">${emrSyncOn() ? html`<button type="button" class="btn" data-resend title="ส่งยอดของช่วงวันที่ที่เลือกไป Google Sheet">${icon('upload')}ส่งยอดใหม่</button>` : ''}<button type="button" class="btn" data-export disabled>${icon('download')}Export Excel</button></div>
      </div>
      <div class="filters" data-filters></div>
      <div class="rtabs" role="tablist" aria-label="ประเภทรายงาน" data-tabs>
        ${TABS.map((t) => html`<button type="button" role="tab" class="rtab" data-tab="${t.id}">${icon(t.ic)}<span>${t.label}</span></button>`)}
      </div>
      <div data-body style="display:flex;flex-direction:column;gap:16px"></div>
    </div>`);
  renderFilters();
  renderTabs();
  $('[data-tabs]', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b || b.dataset.tab === st.tab) return;
    st.tab = b.dataset.tab; renderTabs(); syncParams(); renderBody();
  });
  $('[data-export]', root).addEventListener('click', doExport);
  $('[data-resend]', root)?.addEventListener('click', doResend);
}

/** ส่งยอดรายวันของช่วงที่เลือกไป Google Sheet อีกครั้ง */
async function doResend(e) {
  const btn = e.currentTarget;
  if (!st.loc) { toast('เลือก Location ก่อน', 'ส่งยอดได้ครั้งละ 1 location', 'warn'); return; }
  if (!ensureTestKey()) return;
  busy(btn, true, 'กำลังส่ง...');
  try {
    const n = await resendRange(st.from, st.to, st.loc);
    toast(n ? 'ส่งยอดแล้ว' : 'ไม่มียอดให้ส่ง', n ? `${n} วัน · ${rangeText(st.from, st.to)}` : rangeText(st.from, st.to), n ? 'ok' : 'info');
  } catch (x) {
    console.error('resend', x);
    toast('ส่งยอดไม่สำเร็จ', { unauthorized: 'ไม่มีสิทธิ์ส่งยอด (โหมดทดสอบ: รหัสทดสอบไม่ถูกต้อง)', invalid_data: x.message, error: x.message }[x.code] || 'ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง', 'err', 8000);
  }
  busy(btn, false);
}

function renderTabs() {
  $$('[data-tab]', root).forEach((b) => { const on = b.dataset.tab === st.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
}

function renderFilters() {
  const box = $('[data-filters]', root);
  const admin = session.staff.isAdmin;
  box.innerHTML = String(html`
    <div class="field"><span class="label">ช่วงเวลา</span>
      <div class="seg" role="group" aria-label="ช่วงเวลา">${PRESETS.map((p) => html`<button type="button" data-p="${p.id}" class="${st.preset === p.id ? 'on' : ''}">${p.label}</button>`)}</div>
    </div>
    ${st.preset === 'custom'
      ? html`<div class="field"><span class="label">วันที่</span><div class="dates"><input class="input num" type="date" data-from value="${st.from}" max="${st.to}"><span class="muted">ถึง</span><input class="input num" type="date" data-to value="${st.to}" min="${st.from}"></div></div>`
      : html`<div class="field" style="min-width:220px"><span class="label">วันที่</span><span class="unit-input" style="height:40px;background:var(--bg)"><input type="text" readonly value="${rangeText(st.from, st.to)}" style="font-size:14px;font-weight:400"><span>${icon('calendar', 'sm')}</span></span></div>`}
    <label class="field" style="width:220px"><span class="label">Location ${admin ? html`<span class="pill navy" style="min-height:18px;padding:0 6px;font-size:11px">Admin</span>` : ''}</span>
      ${admin
        ? html`<select class="input" data-rloc><option value="">ทุก location</option>${st.locations.map((l) => html`<option value="${l}" ${l === st.loc ? 'selected' : ''}>${l}</option>`)}</select>`
        : html`<input class="input" readonly value="${st.loc}" style="background:var(--bg)">`}
    </label>`);
  box.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => {
    st.preset = b.dataset.p;
    if (st.preset !== 'custom') [st.from, st.to] = presetRange(st.preset);
    renderFilters(); load();
  }));
  const from = $('[data-from]', box), to = $('[data-to]', box);
  if (from) {
    const apply = () => {
      if (!from.value || !to.value) return;
      if (from.value > to.value) { toast('ช่วงวันที่ไม่ถูกต้อง', 'วันเริ่มต้องไม่หลังวันสิ้นสุด', 'warn'); return; }
      st.from = from.value; st.to = to.value; from.max = st.to; to.min = st.from; load();
    };
    from.onchange = apply; to.onchange = apply;
  }
  const loc = $('[data-rloc]', box);
  if (loc) loc.onchange = () => { st.loc = loc.value; load(); };
}

/* ---------------- calculations ---------------- */
function groupCount(cards, keyFn, valFn = () => 1) {
  const m = new Map();
  cards.forEach((c) => { const k = keyFn(c); m.set(k, (m.get(k) || 0) + valFn(c)); });
  return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || String(a.label).localeCompare(String(b.label)));
}
function topBars(list) {
  if (list.length <= TOP_BARS) return list;
  const top = list.slice(0, TOP_BARS - 1);
  const rest = list.slice(TOP_BARS - 1);
  return [...top, { label: `อื่นๆ (${rest.length} รายการ)`, value: rest.reduce((s, x) => s + x.value, 0), other: true }];
}
const deptOf = (c) => st.data.emp.get(c.empId)?.department || 'ไม่ระบุ';
const svcOf = (c) => serviceOf(c.serviceType)?.value || c.serviceType || 'ไม่ระบุ';

function workdays(from, to) {
  let n = 0;
  const end = Math.min(parseDay(to).getTime(), new Date().setHours(0, 0, 0, 0));
  for (let d = parseDay(from); d.getTime() <= end; d.setDate(d.getDate() + 1)) if (d.getDay() % 6 !== 0) n++;
  return Math.max(1, n);
}

function kpis(cards) {
  const people = new Set(cards.map((c) => c.empId)).size;
  const dx = groupCount(cards.filter((c) => c.diagnosis), (c) => c.diagnosis);
  const top = dx[0];
  const topCode = top ? st.data.icd(top.label)?.code : '';
  // อุบัติเหตุ + ฉุกเฉิน (รวมค่าเดิม "อุบัติเหตุ/ฉุกเฉิน" ที่บันทึกก่อนแยกประเภท)
  const em = cards.filter((c) => serviceOf(c.serviceType)?.em);
  const emBy = (k) => em.filter((c) => serviceOf(c.serviceType).key === k).length;
  const emLegacy = emBy('emergency');
  const emNote = `อุบัติเหตุ ${emBy('accident')} · ฉุกเฉิน ${emBy('urgentCase')}${emLegacy ? ` · ไม่แยก ${emLegacy}` : ''}`;
  const ref = cards.filter(isReferral);
  const refCodes = [...new Set(ref.map((c) => st.data.icd(c.diagnosis)?.code || c.diagnosis).filter(Boolean))];
  return html`<div class="stats">
    <div class="stat"><span class="k">การเข้ารับบริการ</span><span class="v">${cards.length}<small>ครั้ง</small></span><span class="small muted">${people} คน · เฉลี่ย ${(cards.length / workdays(st.from, st.to)).toFixed(1)} ครั้ง/วันทำงาน</span></div>
    <div class="stat"><span class="k">การวินิจฉัยต่างกัน</span><span class="v">${dx.length}<small>รายการ</small></span><span class="small muted">${top ? `พบบ่อยสุด ${topCode ? topCode + ' ' : ''}${top.label}` : '-'}</span></div>
    <div class="stat${em.length ? ' alert' : ''}"><span class="k">${icon('siren', 'sm')}อุบัติเหตุ/ฉุกเฉิน</span><span class="v">${em.length}<small>ครั้ง</small></span><span class="small muted">${fmtPct(em.length, cards.length)} ของทั้งหมด · ${emNote}</span></div>
    <div class="stat"><span class="k">${icon('external', 'sm')}ส่งต่อ</span><span class="v">${ref.length}<small>ครั้ง</small></span><span class="small muted">${refCodes.slice(0, 3).join(', ') || '-'}${refCodes.length > 3 ? ' …' : ''}</span></div>
  </div>`;
}

/** สร้างข้อมูลของแต่ละแท็บ: { barsTitle, bars, unit, header[], rows[{cells(html), plain[]}], total{cells, plain}|null, tableTitle, chart } */
function compute(tab, cards) {
  if (tab === 'serviceType' || tab === 'department') {
    const list = groupCount(cards, tab === 'serviceType' ? svcOf : deptOf);
    const total = cards.length;
    const name = tab === 'serviceType' ? 'ประเภทบริการ' : 'แผนก';
    return {
      barsTitle: `จำนวนครั้งตาม${name}`, unit: 'ครั้ง', bars: topBars(list), tableTitle: `สรุปตาม${name}`,
      header: [name, 'จำนวน', 'ร้อยละ'], align: ['', 'r', 'r'],
      rows: list.map((x) => [x.label, x.value, fmtPct(x.value, total)]),
      total: ['รวม', total, '100%'],
      chart: { title: `สัดส่วนตาม${name}`, labels: list.map((x) => x.label), values: list.map((x) => x.value) },
    };
  }
  if (tab === 'diagnosis') {
    const list = groupCount(cards, (c) => c.diagnosis || 'ไม่ระบุ');
    const sysOf = (label) => st.data.icd(label)?.disease_system || 'ไม่ระบุ';
    const systems = groupCount(cards, (c) => sysOf(c.diagnosis || 'ไม่ระบุ'));
    const total = cards.length;
    return {
      barsTitle: 'จำนวนครั้งตาม Disease system', unit: 'ครั้ง', bars: topBars(systems).map((b) => (b.other ? b : { ...b, color: st.data.sysColor(b.label)[1] })), tableTitle: 'การวินิจฉัย',
      tools: 'dxGroup',
      ...(st.dxGroup ? (() => {
        // กลุ่ม = Disease system (มากไปน้อย) → ใต้กลุ่มคือการวินิจฉัยในระบบนั้น (มากไปน้อย)
        const rows = [], kinds = [];
        systems.forEach((sys) => {
          const items = list.filter((x) => sysOf(x.label) === sys.label);
          rows.push([sys.label, `${items.length} การวินิจฉัย`, sys.value, fmtPct(sys.value, total)]); kinds.push('grp');
          items.forEach((x) => { rows.push([st.data.icd(x.label)?.code || '-', x.label, x.value, fmtPct(x.value, total)]); kinds.push('item'); });
        });
        return {
          header: ['ICD-10', 'การวินิจฉัย', 'จำนวน', 'ร้อยละ'], align: ['num', '', 'r', 'r'], rows, kinds,
          total: ['รวม', `${list.length} การวินิจฉัย · ${systems.length} ระบบ`, total, '100%'],
          countText: `${systems.length} ระบบ · ${list.length} การวินิจฉัย`,
        };
      })() : {
        header: ['ICD-10', 'การวินิจฉัย', 'Disease system', 'จำนวน', 'ร้อยละ'],
        align: ['num', '', 'sys', 'r', 'r'],
        rows: list.map((x) => [st.data.icd(x.label)?.code || '-', x.label, sysOf(x.label), x.value, fmtPct(x.value, total)]),
        total: ['รวม', '', '', total, '100%'],
      }),
      chart: { title: 'สัดส่วนตาม Disease System', labels: systems.map((x) => x.label), values: systems.map((x) => x.value) },
    };
  }
  if (tab === 'medicine') {
    const meds = cards.flatMap((c) => c.medicines || []);
    const list = groupCount(meds, (m) => `${m.name || 'ไม่ระบุ'} (${m.unit || ''})`, (m) => Number(m.quantity) || 0);
    const total = list.reduce((s, x) => s + x.value, 0);
    const visits = cards.filter((c) => (c.medicines || []).length).length;
    return {
      barsTitle: 'ยาที่ใช้มากที่สุด (จำนวนหน่วย)', unit: 'หน่วย', bars: topBars(list), tableTitle: `การใช้ยา · จ่ายยา ${visits} ครั้ง`,
      header: ['ยา (หน่วย)', 'จำนวน', 'ร้อยละ'], align: ['', 'r', 'r'],
      rows: list.map((x) => [x.label, x.value, fmtPct(x.value, total)]),
      total: ['รวม', total, '100%'],
      chart: { title: 'สัดส่วนการใช้ยา', labels: list.map((x) => x.label), values: list.map((x) => x.value) },
    };
  }
  // patient
  const rows = [...cards].sort((a, b) => String(b.visitDate).localeCompare(String(a.visitDate))).map((c) => {
    const meds = (c.medicines || []).map((m) => `${m.name || ''} ${m.quantity || ''} ${m.unit || ''}`.trim());
    return [`${dateShort(c.visitDate)} ${String(c.visitDate || '').slice(11, 16)}`, st.data.emp.get(c.empId)?.cn || '-', c.diagnosis || '-', meds.join('\n') || '-'];
  });
  return {
    barsTitle: null, tableTitle: `ผู้ใช้บริการ ${new Set(cards.map((c) => c.empId)).size} คน`,
    header: ['วันที่', 'CN', 'การวินิจฉัย', 'ยาที่ได้รับ'], align: ['num', 'num', 'dx', 'pre'],
    rows, total: null, chart: null,
  };
}

/* ---------------- render ---------------- */
function barsCard(r) {
  const max = Math.max(1, ...r.bars.map((b) => b.value));
  const total = r.bars.reduce((s, b) => s + b.value, 0);
  return html`<section class="card rcard">
    <div><h2>${r.barsTitle}</h2><p class="small muted">${rangeText(st.from, st.to)} · ${st.loc || 'ทุก location'}</p></div>
    <div class="bars" role="list">${r.bars.map((b) => html`
      <div class="bar" role="listitem" title="${b.label}: ${b.value} ${r.unit} (${fmtPct(b.value, total)})">
        <span>${b.label}</span><span class="track"><span class="fill${b.other ? ' other' : ''}" style="width:${(b.value / max) * 100}%${b.color ? `;background:${b.color}` : ''}"></span></span>
        <span class="v">${b.value.toLocaleString('th-TH')}<small>${Math.round(pct(b.value, total))}%</small></span>
      </div>`)}</div>
  </section>`;
}

function dailyCard(cards) {
  const a = parseDay(st.from), b = parseDay(st.to);
  const days = Math.round((b - a) / 86400000) + 1;
  const monthly = days > 62;
  const buckets = [];
  if (monthly) {
    for (let d = new Date(a.getFullYear(), a.getMonth(), 1); d <= b; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      const key = ymd(d).slice(0, 7);
      buckets.push({ key, label: new Intl.DateTimeFormat('th-TH', { month: 'short', year: '2-digit' }).format(d), we: false, n: 0 });
    }
  } else {
    for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) buckets.push({ key: ymd(d), label: dateShort(d), we: d.getDay() % 6 === 0, n: 0 });
  }
  const idx = new Map(buckets.map((x, i) => [x.key, i]));
  cards.forEach((c) => { const k = String(c.visitDate || '').slice(0, monthly ? 7 : 10); if (idx.has(k)) buckets[idx.get(k)].n++; });
  const max = Math.max(1, ...buckets.map((x) => x.n));
  const peak = buckets.reduce((m, x) => (x.n > m.n ? x : m), buckets[0]);
  const mid = buckets[Math.floor((buckets.length - 1) / 2)];
  return html`<section class="card rcard">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
      <div><h2>การเข้ารับบริการ${monthly ? 'รายเดือน' : 'รายวัน'}</h2><p class="small muted">${monthly ? 'ช่วงเวลาเกิน 2 เดือน แสดงเป็นรายเดือน' : 'วันเสาร์–อาทิตย์แสดงเป็นสีเทา'}</p></div>
      ${peak?.n ? html`<span class="small muted num">สูงสุด ${peak.n} ครั้ง · ${peak.label}</span>` : ''}
    </div>
    <div class="daycol" role="img" aria-label="จำนวนการเข้ารับบริการ">${buckets.map((x) => html`<span class="${x.we ? 'we' : ''}" style="height:${x.n ? Math.max(4, (x.n / max) * 100) : 2}%" title="${x.label}: ${x.n} ครั้ง"></span>`)}</div>
    <div class="daylbl small muted num">${buckets.map((x, i) => html`<span>${i === 0 || i === buckets.length - 1 || (x === mid && buckets.length > 4) ? html`<b>${x.label}</b>` : ''}</span>`)}</div>
  </section>`;
}

function tableCard(r) {
  const cls = (i) => r.align[i] || '';
  const td = (v, i) => {
    const c = cls(i);
    if (c === 'sys') return html`<td>${systemPill(v, st.data.sysColor(v))}</td>`;
    if (c === 'dx') return html`<td>${v === '-' ? v : systemPill(v, st.data.sysColor(st.data.icd(v)?.disease_system))}</td>`;
    if (c === 'pre') return html`<td style="white-space:pre-line">${v}</td>`;
    if (c === 'r' || c === 'c') return html`<td class="${c} num">${typeof v === 'number' ? v.toLocaleString('th-TH') : v}</td>`;
    return html`<td class="${c}">${v}</td>`;
  };
  return html`<section class="card rtable">
    <div class="rtable-h"><h2>${r.tableTitle}</h2>
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        ${r.tools === 'dxGroup' ? html`<div class="seg" role="group" aria-label="รูปแบบตาราง" data-dxgroup>
          <button type="button" data-g="0" class="${st.dxGroup ? '' : 'on'}">${icon('list', 'sm')}รายการการวินิจฉัย</button>
          <button type="button" data-g="1" class="${st.dxGroup ? 'on' : ''}">${icon('grid', 'sm')}จัดกลุ่มตาม Disease system</button>
        </div>` : ''}
        <span class="small muted">${r.countText || `${r.rows.length.toLocaleString('th-TH')} แถว`}</span>
      </div>
    </div>
    <div class="scroll-x">
      <table class="table">
        <thead><tr>${r.header.map((h, i) => html`<th class="${cls(i) === 'r' ? 'r' : cls(i) === 'c' ? 'c' : ''}">${h}</th>`)}</tr></thead>
        <tbody>${r.rows.map((row, k) => r.kinds?.[k] === 'grp'
          ? html`<tr class="grp"><td colspan="2">${systemPill(row[0], st.data.sysColor(row[0]))} <span class="small muted" style="font-weight:400">${row[1]}</span></td><td class="r num">${row[2].toLocaleString('th-TH')}</td><td class="r num">${row[3]}</td></tr>`
          : html`<tr class="${r.kinds ? 'sub' : ''}">${row.map(td)}</tr>`)}</tbody>
        ${r.total ? html`<tfoot><tr>${r.total.map(td)}</tr></tfoot>` : ''}
      </table>
    </div>
  </section>`;
}

function renderBody() {
  const body = $('[data-body]', root);
  const exp = $('[data-export]', root);
  if (st.tab === 'coord') return coordBody(body);
  if (st.err) {
    exp.disabled = true;
    body.innerHTML = String(html`<div class="card">${emptyState({ ic: 'wifiOff', err: true, title: 'โหลดข้อมูลรายงานไม่สำเร็จ', text: 'ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง', action: html`<button class="btn" data-retry>${icon('refresh')}ลองอีกครั้ง</button>` })}</div>`);
    $('[data-retry]', body).onclick = load;
    return;
  }
  if (!st.data) {
    exp.disabled = true;
    body.innerHTML = String(html`
      <div class="stats">${[1, 2, 3, 4].map(() => html`<div class="stat">${skelLines(2, 18)}</div>`)}</div>
      <div class="rgrid"><div class="card rcard">${skelLines(6, 22)}</div><div class="card rcard">${skelLines(6, 22)}</div></div>`);
    return;
  }
  const cards = st.data.cards;
  if (!cards.length) {
    exp.disabled = true;
    body.innerHTML = String(html`<div class="card">${emptyState({ ic: 'chart', title: 'ไม่มีการเข้ารับบริการในช่วงนี้', text: `${rangeText(st.from, st.to)} · ${st.loc || 'ทุก location'} — ลองเลือกช่วงเวลาอื่น` })}</div>`);
    return;
  }
  const r = compute(st.tab, cards);
  st.current = r;
  exp.disabled = false;
  body.innerHTML = String(html`
    ${kpis(cards)}
    <div class="rgrid">${r.barsTitle ? barsCard(r) : ''}${dailyCard(cards)}</div>
    ${tableCard(r)}`);
  $('[data-dxgroup]', body)?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-g]'); if (!b) return;
    const g = b.dataset.g === '1'; if (g === st.dxGroup) return;
    st.dxGroup = g; syncParams(); renderBody();
  });
}

/* ---------------- export ---------------- */
async function doExport() {
  const r = st.current; if (!r) return;
  const tab = TABS.find((t) => t.id === st.tab);
  const btn = $('[data-export]', root);
  busy(btn, true, 'กำลังสร้างไฟล์...');
  try {
    const { exportReport } = await import('../core/excel.js');
    await exportReport({
      title: `รายงานตาม${tab.label}`,
      subtitle: `ช่วงวันที่: ${rangeText(st.from, st.to)}${st.tab === 'coord' ? ' · Monthly Workload งานประสานงาน' : ` · ${st.loc || 'ทุก location'}`}`,
      filename: `รายงาน_${tab.label.replace(/[^\wก-๙]+/g, '_')}_${st.from}_${st.to}.xlsx`,
      header: r.header, rows: r.rows, total: r.total, chart: r.chart,
    });
    toast('Export Excel แล้ว', 'ไฟล์ถูกดาวน์โหลดไปที่เครื่อง');
  } catch (e) {
    console.error(e);
    toast('Export ไม่สำเร็จ', e.message || '', 'err');
  } finally { busy(btn, false); }
}
