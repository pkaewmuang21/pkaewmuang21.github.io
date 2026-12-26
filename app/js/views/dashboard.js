// หน้า "Dashboard" — Clinic Operations Executive Summary (อ่านอย่างเดียว) · #/dashboard?p=month&from&to&cfrom&cto
// ตัวเลขทุกตัวมาจาก js/core/dashboard-calc.js · คลิก KPI/กราฟเพื่อเปิด Drawer (รายการ → รายละเอียด → Back to List)
import { html, raw, icon, $, $$, popover, closePopover, openLayer, toast } from '../core/ui.js';
import { session } from '../core/session.js';
import { setParams } from '../core/router.js';
import { dateShort, dateMedium, time, ymd, toDate, num } from '../core/format.js';
import { serviceOf, esiOf, isReferral } from '../core/codes.js';
import { allHolidays } from '../core/holidays.js';
import * as C from '../core/dashboard-calc.js';
import * as D from '../data/dashboard-data.js';
import { WORKSTREAMS, wsOf, CO_STATUS, DASH_ACTIVITIES } from '../data/coord.js';
import { ORG_NAME, CLINIC_OPEN_WEEKDAYS, DASH_REFRESH_MIN, DASH_CSAT_REFRESH_MIN, CSAT_KPI_TARGET } from '../config.js';

const PRESETS = [
  { id: 'month', label: 'เดือนนี้' },
  { id: 'lastMonth', label: 'เดือนที่แล้ว' },
  { id: 'quarter', label: 'ไตรมาสนี้' },
  { id: 'year', label: 'ปีนี้' },
  { id: 'custom', label: 'กำหนดเอง' },
];
const EXP_KEY = 'dash.showExpense';
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); };
const today = () => ymd(new Date());

function presetRange(id) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const y = t.getFullYear(), m = t.getMonth();
  if (id === 'lastMonth') return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
  if (id === 'quarter') return [ymd(new Date(y, m - (m % 3), 1)), ymd(t)];
  if (id === 'year') return [ymd(new Date(y, 0, 1)), ymd(t)];
  return [ymd(new Date(y, m, 1)), ymd(t)];
}
/** Comparison เริ่มต้น: เดือน/ไตรมาส/ปี ก่อนหน้า (ช่วงเต็ม) · กำหนดเอง = ช่วงยาวเท่ากันก่อนหน้า */
function defaultCompare(p, from, to) {
  const a = parseDay(from);
  if (p === 'month' || p === 'lastMonth') return [ymd(new Date(a.getFullYear(), a.getMonth() - 1, 1)), ymd(new Date(a.getFullYear(), a.getMonth(), 0))];
  if (p === 'quarter') return [ymd(new Date(a.getFullYear(), a.getMonth() - 3, 1)), ymd(new Date(a.getFullYear(), a.getMonth(), 0))];
  if (p === 'year') return [ymd(new Date(a.getFullYear() - 1, 0, 1)), ymd(new Date(a.getFullYear() - 1, 11, 31))];
  const n = C.daysBetween(from, to).length;
  return [addDays(from, -n), addDays(from, -1)];
}
function rangeText(a, b) {
  const d1 = parseDay(a), d2 = parseDay(b);
  if (a === b) return dateMedium(d1);
  if (d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth()) return `${d1.getDate()} – ${dateMedium(d2)}`;
  return `${dateMedium(d1)} – ${dateMedium(d2)}`;
}
const isoOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const f2 = (x) => (x === null || x === undefined ? '–' : Number(x).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const f1 = (x) => (x === null || x === undefined ? '–' : Number(x).toLocaleString('th-TH', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const pctOf = (n, t) => (t ? (n / t) * 100 : null);
const baht = (x) => `฿${Number(x || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 })}`;

let root, st, timer;

export default {
  async mount(el, params) {
    root = el;
    st = { showExpense: localStorage.getItem(EXP_KEY) === '1', holidays: new Map(), calOk: true, loaded: false };
    readParams(params);
    renderShell();
    allHolidays().then((h) => { st.holidays = h.days; }).catch(() => { st.calOk = false; }).finally(() => { st.holReady = true; renderBody(); });
    refreshAll();
    // Auto refresh: Clinic/Task 5 นาที · Google Sheets 15 นาที (เช็กทุก 1 นาที)
    timer = setInterval(() => {
      const due = (id, min) => !D.store[id].loading && (!D.store[id].at || Date.now() - D.store[id].at > min * 60000) && (!D.store[id].failedAt || Date.now() - D.store[id].failedAt > min * 60000);
      const ids = [['clinic', DASH_REFRESH_MIN], ['tasks', DASH_REFRESH_MIN], ['csat', DASH_CSAT_REFRESH_MIN]].filter(([id, m]) => due(id, m)).map(([id]) => id);
      if (ids.length) D.refresh(ids, renderBody);
    }, 60000);
  },
  update(params) { readParams(params); renderShell(); },
  unmount() { clearInterval(timer); closePopover(); },
};

function readParams(params) {
  const p = PRESETS.some((x) => x.id === params.p) ? params.p : (isoOk(params.from) ? 'custom' : 'month');
  const [from, to] = p === 'custom' && isoOk(params.from) && isoOk(params.to) ? [params.from, params.to] : presetRange(p);
  const [cf, ct] = isoOk(params.cfrom) && isoOk(params.cto) ? [params.cfrom, params.cto] : defaultCompare(p, from, to);
  Object.assign(st, { preset: p, from: from <= to ? from : to, to: from <= to ? to : from, cfrom: cf, cto: ct, cCustom: isoOk(params.cfrom) });
}
function syncParams() {
  setParams({ p: st.preset, ...(st.preset === 'custom' ? { from: st.from, to: st.to } : {}), ...(st.cCustom ? { cfrom: st.cfrom, cto: st.cto } : {}) });
}
function refreshAll() { D.refresh(undefined, renderBody); }

/* ---------------- คำนวณ ---------------- */
function compute() {
  const clinic = D.store.clinic.data, tasks = D.store.tasks.data, cs = D.store.csat.data;
  const isOpen = C.makeIsOpen(CLINIC_OPEN_WEEKDAYS, st.holidays);
  const out = { isOpen };
  if (clinic) {
    out.cur = C.clinical(clinic.cards, st.from, st.to, isOpen);
    out.cmp = C.clinical(clinic.cards, st.cfrom, st.cto, isOpen);
    out.trend = C.trend(out.cur.visits, st.from, st.to, isOpen);
    out.trendCmp = C.trend(out.cmp.visits, st.cfrom, st.cto, isOpen, out.trend.gran);
  }
  if (tasks) {
    // ฐาน = Total Referrals ในงวด (ต้องมีข้อมูลบันทึกการรักษา)
    if (out.cur) out.fu = C.referralFollowupOf(out.cur.referrals, tasks.followups, tasks.legacyExpenses || []);
    out.exp = C.hospitalExpense(tasks.followups, st.from, st.to, tasks.legacyExpenses || []);
    out.med = C.medication(tasks.tasks, st.from, st.to);
    out.disc = C.discrepancy(tasks.tasks, st.from, st.to);
    out.co = C.coordination(tasks.coordinations, st.from, st.to);
    out.oa = C.otherActivities(tasks.coordinations, st.from, st.to);
  }
  if (cs) {
    out.cs = C.csat(cs.rows, st.from, st.to);
    out.csCmp = C.csat(cs.rows, st.cfrom, st.cto);
    // KPI รายเดือน ม.ค.–ธ.ค. ของปีที่สิ้นสุด Reporting Period (สูตรเดียวกับสรุปรายเดือนในชีต)
    const y = Number(st.to.slice(0, 4));
    out.csYear = y;
    out.csMonths = Array.from({ length: 12 }, (_, m) => {
      const a = `${y}-${String(m + 1).padStart(2, '0')}-01`, b = ymd(new Date(y, m + 1, 0));
      return { key: a.slice(0, 7), m, pct: C.csat(cs.rows, a, b).meet };
    });
  }
  return out;
}

/* ---------------- shell (หัว + ช่วงเวลา) ---------------- */
function renderShell() {
  root.innerHTML = String(html`<div class="page dash">
    <header class="dash-hd">
      <span class="dash-logo" aria-hidden="true">${raw('<svg viewBox="0 0 48 56"><path d="M24 2 L44 10 V28 C44 41 35 50 24 54 C13 50 4 41 4 28 V10 Z" fill="#2F6FE4" stroke="#fff" stroke-width="2.5"/><path d="M24 17 V39 M13 28 H35" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>')}</span>
      <div class="dash-title"><h1>${ORG_NAME}</h1><p>Executive Summary Dashboard</p></div>
      <div class="dash-ctl">
        <button type="button" class="dash-pill" data-period="rep"><small>Reporting Period</small><b>${rangeText(st.from, st.to)}</b></button>
        <button type="button" class="dash-pill" data-period="cmp"><small>เทียบกับ</small><b>${rangeText(st.cfrom, st.cto)} ${icon('chevronDown', 'sm')}</b></button>
        <label class="dash-exp"><input type="checkbox" data-exp ${st.showExpense ? 'checked' : ''}> แสดง Hospital Expense</label>
        <div class="dash-sync" data-sync></div>
      </div>
    </header>
    <div class="dash-print-meta" aria-hidden="true"></div>
    <div data-body></div>
  </div>`);
  $$('[data-period]', root).forEach((b) => b.addEventListener('click', () => openPeriod(b, b.dataset.period)));
  $('[data-exp]', root).addEventListener('change', (e) => { st.showExpense = e.target.checked; localStorage.setItem(EXP_KEY, st.showExpense ? '1' : '0'); renderBody(); });
  renderBody();
}

function openPeriod(anchor, which) {
  const rep = which === 'rep';
  const [a, b] = rep ? [st.from, st.to] : [st.cfrom, st.cto];
  popover(anchor, String(html`<div class="dash-pop">
    <b>${rep ? 'Reporting Period' : 'Comparison Period'}</b>
    ${rep ? html`<div class="dash-presets">${PRESETS.filter((p) => p.id !== 'custom').map((p) => html`<button type="button" class="chip${st.preset === p.id ? ' on' : ''}" data-pre="${p.id}">${p.label}</button>`)}</div>`
      : html`<button type="button" class="chip${st.cCustom ? '' : ' on'}" data-auto>ช่วงก่อนหน้าอัตโนมัติ</button>`}
    <div class="dash-dates"><label>ตั้งแต่<input type="date" data-a value="${a}"></label><label>ถึง<input type="date" data-b value="${b}"></label></div>
    <button type="button" class="btn primary" data-apply>ใช้ช่วงนี้</button>
  </div>`), (pop, close) => {
    const done = () => { close(); syncParams(); renderShell(); };
    $$('[data-pre]', pop).forEach((x) => x.addEventListener('click', () => {
      st.preset = x.dataset.pre; [st.from, st.to] = presetRange(st.preset);
      if (!st.cCustom) [st.cfrom, st.cto] = defaultCompare(st.preset, st.from, st.to);
      done();
    }));
    $('[data-auto]', pop)?.addEventListener('click', () => { st.cCustom = false; [st.cfrom, st.cto] = defaultCompare(st.preset, st.from, st.to); done(); });
    $('[data-apply]', pop).addEventListener('click', () => {
      let x = $('[data-a]', pop).value, y = $('[data-b]', pop).value;
      if (!isoOk(x) || !isoOk(y)) { toast('เลือกวันที่ให้ครบ', '', 'err'); return; }
      if (x > y) [x, y] = [y, x];
      if (rep) { st.preset = 'custom'; st.from = x; st.to = y; if (!st.cCustom) [st.cfrom, st.cto] = defaultCompare('custom', x, y); }
      else { st.cCustom = true; st.cfrom = x; st.cto = y; }
      done();
    });
  });
}

function renderSync() {
  const box = $('[data-sync]', root); if (!box) return;
  const any = D.SOURCES.map((s) => D.store[s.id]);
  const last = any.map((s) => s.at).filter(Boolean).sort((a, b) => b - a)[0];
  box.innerHTML = String(html`
    <span>อัปเดตล่าสุด ${last ? `${dateShort(last)} ${time(last)}` : '—'}</span>
    <span class="dash-src">${D.SOURCES.map((s) => { const x = D.store[s.id]; const cls = x.loading ? 'ld' : x.ok ? 'ok' : x.err ? 'bad' : 'ld';
      return html`<span class="${cls}" title="${s.label}: ${x.loading ? 'กำลังโหลด' : x.ok ? `Synced ${time(x.at)}` : x.err ? `Data Not Updated${x.at ? ` · ข้อมูล ณ ${time(x.at)}` : ''} — ${x.err.message || ''}` : ''}">● ${s.id === 'clinic' ? 'Clinic' : s.id === 'tasks' ? 'Task' : 'Sheets'}</span>`; })}</span>
    <span class="dash-act"><button type="button" data-refresh>${icon('refresh', 'sm')}Refresh</button><button type="button" data-exp-fmt="png">${icon('download', 'sm')}PNG</button><button type="button" data-exp-fmt="pdf">${icon('download', 'sm')}PDF</button></span>`);
  $('[data-refresh]', box).addEventListener('click', () => { if (any.some((s) => s.loading)) return; refreshAll(); });
  $$('[data-exp-fmt]', box).forEach((b) => b.addEventListener('click', () => exportFile(b.dataset.expFmt, b)));
}

/* ---------------- เนื้อหา ---------------- */
const cmpHtml = (c, { unit = '', pts = false } = {}) => {
  if (c.note === 'no-data') return html`<span class="nt">ไม่มีข้อมูล</span>`;
  if (c.note === 'no-cmp') return html`<span class="nt">No Comparison Data</span>`;
  if (c.note === 'zero') return html`<span class="nt">N/A Zero Baseline</span>`;
  if (!c.abs) return html`<span class="nt">— 0.0%</span>`;
  const up = c.abs > 0;
  return html`<span class="${up ? 'up' : 'dn'}">${up ? '▲' : '▼'} ${pts ? `${up ? '+' : '−'}${f2(Math.abs(c.abs))} จุด` : `${up ? '+' : '−'}${f2(Math.abs(c.pct))}%`}</span>${pts ? '' : html`<small class="nt">(${up ? '+' : '−'}${Number.isInteger(c.abs) ? num(Math.abs(c.abs)) : f2(Math.abs(c.abs))}${unit})</small>`}`;
};
const stale = (id) => { const s = D.store[id]; return s.err && s.data ? html`<span class="dash-stale" title="${s.err.message || ''}">Data Not Updated · ข้อมูล ณ ${dateShort(s.at)} ${time(s.at)}</span>` : ''; };
const failed = (id, label) => { const s = D.store[id]; if (s.data) return null; if (s.loading || !s.err) return html`<div class="dash-wait">กำลังโหลด${label ? ` ${label}` : ''}…</div>`;
  return html`<div class="dash-wait bad">โหลด ${label || 'ข้อมูล'} ไม่สำเร็จ <button type="button" class="linkbtn" data-retry="${id}">ลองใหม่</button><small>${s.err.message || ''}</small></div>`; };

function renderBody() {
  renderSync();
  const box = $('[data-body]', root); if (!box) return;
  const k = compute();
  st.k = k;
  box.innerHTML = String(html`
    <div class="dash-r1">
      <section class="dcard m1">${secHd(1, 'Clinical Service Performance', html`${stale('clinic')}<span class="dash-vs">เทียบ ${rangeText(st.cfrom, st.cto)}</span>`)}${sec1(k)}</section>
      <section class="dcard m2">${secHd(2, 'Operational Workload', stale('tasks'))}${sec2(k)}</section>
    </div>
    <div class="dash-r2">
      <section class="dcard m4">${secHd(3, 'Coordination', stale('tasks'))}${sec3(k)}</section>
      <section class="dcard m5">${secHd(4, 'Customer Satisfaction', stale('csat'))}${sec4(k)}</section>
    </div>
    ${insights(k)}`);
  $$('[data-retry]', box).forEach((b) => b.addEventListener('click', () => D.refresh([b.dataset.retry], renderBody)));
  $$('[data-open]', box).forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.open)));
}
const secHd = (n, t, extra = '') => html`<div class="sh"><i>${n}</i>${t}<span class="sh-x">${extra}</span></div>`;

// ตัวเลขยาวลดขนาดตัวอักษรให้อยู่ในการ์ด (เช่น ฿104,386)
const fit = (v) => { const n = typeof v === 'string' ? v.length : 0; return n >= 10 ? ' xs' : n >= 7 ? ' s' : ''; };
/* ป้ายกำกับแบบตัดบรรทัดสำหรับ B. Other Activities (span ครอบเพื่อให้ <br> ทำงานใน .tl ที่เป็น flex) */
const OTHER_ACT_LABEL = {
  'Health Education': raw('<span>Health<br>Education</span>'),
  'Workplace Health Support': raw('<span>Workplace<br>Health&nbsp;Support</span>'),
  'Other Activities': raw('<span>Other<br>Activities</span>'),
};

function tile({ ic, label, value, sub = '', open, warn = false, small = false }) {
  return html`<button type="button" class="dtile${small ? ' sm' : ''}" ${open ? raw(`data-open="${open}"`) : ''}>
    ${ic ? html`<span class="ti${warn ? ' warn' : ''}">${icon(ic)}</span>` : ''}<span class="tl">${label}</span><b class="tv${fit(value)}">${value}</b>${sub ? html`<span class="ts">${sub}</span>` : ''}</button>`;
}

function sec1(k) {
  const f = failed('clinic', 'ข้อมูลคลินิก'); if (f) return html`<div class="dbody">${f}</div>`;
  const c = k.cur, p = k.cmp;
  const cmp = (a, b) => C.compare(a, b, c.hasData, p.hasData);
  const tiles = [
    tile({ ic: 'stethoscope', label: 'Total Visits', value: num(c.total), sub: cmpHtml(cmp(c.total, p.total)), open: 'visits' }),
    tile({ ic: 'calendar', label: 'Avg. Daily Visits', value: c.avgDaily === null ? 'N/A' : f2(c.avgDaily), sub: c.avgDaily === null ? html`<span class="nt">ไม่มีวันเปิดบริการ</span>` : cmpHtml(C.compare(c.avgDaily, p.avgDaily, c.hasData, p.hasData && p.avgDaily !== null)), open: 'avg' }),
    tile({ ic: 'bed', label: 'Observe', value: num(c.observe.length), sub: cmpHtml(cmp(c.observe.length, p.observe.length)), open: 'observe' }),
    tile({ ic: 'alert', warn: true, label: 'Accident Cases', value: num(c.accident.length), sub: cmpHtml(cmp(c.accident.length, p.accident.length)), open: 'accident' }),
    tile({ ic: 'siren', warn: true, label: 'Emergency Cases', value: num(c.emergency.length), sub: cmpHtml(cmp(c.emergency.length, p.emergency.length)), open: 'emergency' }),
    tile({ ic: 'ambulance', label: 'Total Referrals', value: num(c.referrals.length), open: 'referrals' }),
    ...(st.showExpense ? [tile({ ic: 'medBag', label: 'Hospital Expense', value: k.exp ? `฿${Math.round(k.exp.total).toLocaleString('th-TH')}` : '–', open: 'expense' })] : []),
  ];
  const tot = c.total;
  const maxDx = Math.max(1, ...c.top5.map((d) => d.value));
  return html`<div class="dbody">
    <div class="dtiles kpis" style="--n:${tiles.length}">${tiles}</div>
    <div class="dash-split">
      <div class="dash-chart">
        <div class="ch-hd"><b>Service Trend (${{ day: 'รายวัน', week: 'รายสัปดาห์', month: 'รายเดือน' }[k.trend.gran]})</b>${trendPeak(k.trend)}</div>
        ${trendLegend(k.trendCmp)}
        ${trendSvg(k.trend, k.trendCmp)}
      </div>
      <div class="dash-dx">
        <div class="ch-hd"><b>Top 5 Diagnosis</b></div>
        ${c.top5.length ? html`<div class="dx-list">${c.top5.map((d) => html`<button type="button" class="dx-row" data-open="dx:${encodeURIComponent(d.label)}" title="${d.label}: ${d.value} ครั้ง">
          <span class="dx-l">${d.label}</span><span class="dx-bar"><span style="width:${(d.value / maxDx) * 100}%"></span></span><b>${f1(pctOf(d.value, tot))}%</b></button>`)}</div>
          <p class="dx-note">% ของการเข้ารับบริการทั้งหมด ${num(tot)} ครั้ง</p>` : html`<div class="dash-wait">No Data Available</div>`}
      </div>
    </div>
  </div>`;
}
const bucketLabel = (b, gran) => (gran === 'month' ? new Intl.DateTimeFormat('th-TH', { month: 'short', year: '2-digit' }).format(parseDay(b.from)) : dateShort(parseDay(b.from)).replace(/ \d+$/, ''));
function trendPeak(t) {
  const n = t.buckets.reduce((s, b) => s + b.n, 0);
  if (!n) return '';
  const pk = t.buckets.reduce((m, b) => (b.n > m.n ? b : m), t.buckets[0]);
  return html`<span class="ch-sub">รวม ${num(n)} ครั้ง · สูงสุด ${num(pk.n)} (${bucketLabel(pk, t.gran)})</span>`;
}
/** เส้น = งวดที่เลือก · พื้นแรเงา = งวดเทียบ วางตามลำดับช่วง (วันเปิดที่ 1 เทียบวันเปิดที่ 1) · งวดเทียบยาวกว่า = แรเงาเลยปลายเส้นไป */
function trendSvg(t, cmp) {
  const B = t.buckets, P = cmp?.buckets.some((b) => b.n) ? cmp.buckets : [];
  if (!B.length || !B.some((b) => b.n)) return html`<div class="dash-wait">No Data Available</div>`;
  const W = 520, H = 200, x0 = 34, x1 = W - 10, y0 = 14, y1 = H - 26;
  const N = Math.max(B.length, P.length);
  const max = niceMax(Math.max(...B.map((b) => b.n), ...P.map((b) => b.n)));
  const X = (i) => (N === 1 ? (x0 + x1) / 2 : x0 + (i * (x1 - x0)) / (N - 1));
  const Y = (v) => y1 - (v / max) * (y1 - y0);
  const ticks = [0, max / 2, max];
  const pt = (b, i) => `${X(i).toFixed(1)},${Y(b.n).toFixed(1)}`;
  const name = (b) => `${bucketLabel(b, t.gran)}${b.from !== b.to ? ` – ${dateShort(parseDay(b.to))}` : ''}`;
  // งวดเทียบมีช่วงเดียว → แรเงาเป็นแท่ง
  const area = P.length === 1 ? `M${X(0) - 14},${y1}V${Y(P[0].n)}H${X(0) + 14}V${y1}Z` : P.length ? `M${X(0)},${y1}L${P.map(pt).join('L')}L${X(P.length - 1)},${y1}Z` : '';
  const last = B.length - 1;
  const lbl = [...new Set([0, Math.floor(last / 2), last])].filter((i) => i === 0 || (X(i) - X(0) >= 70 && (i === last || X(last) - X(i) >= 70)));
  return raw(`<svg class="dash-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="จำนวนผู้รับบริการ ${rangeText(st.from, st.to)}${P.length ? ` เทียบกับ ${rangeText(st.cfrom, st.cto)}` : ''}">
    ${ticks.map((v) => `<line x1="${x0}" x2="${x1}" y1="${Y(v)}" y2="${Y(v)}" class="g"/><text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
    ${area ? `<path d="${area}" class="ar"/>${P.length > 1 ? `<polyline points="${P.map(pt).join(' ')}" class="arl"/>` : ''}` : ''}
    ${P.map((b, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(b.n).toFixed(1)}" r="5" class="ah"><title>งวดเทียบ ${esc(name(b))}: ${b.n} ครั้ง</title></circle>`).join('')}
    <polyline points="${B.map(pt).join(' ')}" class="ln"/>
    ${B.map((b, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(b.n).toFixed(1)}" r="${N > 40 ? 2 : 3.2}" class="pt" data-open="trend:${b.key}"><title>${esc(name(b))}: ${b.n} ครั้ง${P[i] ? `\nงวดเทียบ ${esc(name(P[i]))}: ${P[i].n} ครั้ง` : ''}</title></circle>`).join('')}
    ${lbl.map((i) => `<text x="${X(i)}" y="${H - 6}" text-anchor="${N === 1 ? 'middle' : i === 0 ? 'start' : i === N - 1 ? 'end' : 'middle'}">${esc(bucketLabel(B[i], t.gran))}</text>`).join('')}
  </svg>`);
}
const trendLegend = (cmp) => html`<div class="tr-lg"><span><i class="l"></i>${rangeText(st.from, st.to)}</span>${cmp?.buckets.some((b) => b.n)
  ? html`<span><i class="a"></i>เทียบกับ ${rangeText(st.cfrom, st.cto)}</span>` : html`<span class="nt">ไม่มีข้อมูลงวดเทียบ</span>`}</div>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function niceMax(v) { for (const x of [4, 6, 10, 16, 20, 30, 40, 60, 80, 100]) if (v <= x) return x; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; }

function sec2(k) {
  const f = failed('tasks', 'ข้อมูล Task Center');
  const fuTot = k.fu ? k.fu.total : 0; // Total Referrals ในงวด
  const fuTile = (label, list, open, cls) => tile({ label, value: html`<span class="${cls}">${fuTot ? `${f1(pctOf(list.length, fuTot))}%` : '–'}</span>`, sub: `(${num(list.length)})`, open, small: true });
  const d = k.disc, m = k.med;
  return html`<div class="dbody">
    <h3 class="sub">A. Referral Follow-up</h3>
    ${f || (!k.fu ? failed('clinic', 'ข้อมูลบันทึกการรักษา') || '' : html`<div class="dtiles three">${fuTile('Completed', k.fu.completed, 'fu:completed', 'c-ok')}${fuTile('Not Available', k.fu.exception, 'fu:exception', 'c-warn')}${fuTile('Pending', k.fu.open, 'fu:open', 'c-info')}</div>`)}
    <h3 class="sub">B. Other Activities</h3>
    <div class="dtiles three">${D.OTHER_ACTIVITY_TYPES.map((t, i) => {
      const pend = { label: OTHER_ACT_LABEL[t] || t, value: html`<span class="nt pend">รอเชื่อมต่อข้อมูล</span>`, small: true };
      if (!DASH_ACTIVITIES.includes(t)) return tile(pend); // Health Education — ยังรอแหล่งข้อมูลภายนอก
      return tile(f || !k.oa ? { ...pend, value: '–' } : { ...pend, value: num(k.oa[t].length), open: `oa:${i}` });
    })}</div>
    <h3 class="sub">C. Medication Management</h3>
    ${f || html`<div class="dtiles three">
      ${tile({ label: 'Inspection Completion', value: m.rate === null ? 'N/A' : `${f1(m.rate)}%`, sub: `(${m.done.length}/${m.due.length})`, open: 'med:insp', small: true })}
      ${tile({ label: 'Stock Discrepancy', value: d.stockRate === null ? 'N/A' : `${f2(d.stockRate)}%`, sub: d.stock.length ? `ยาหมด ${num(d.stockCount)}/${num(d.stock.length)} รายการ` : 'ยังไม่มีการตรวจในงวด', open: 'med:stock', small: true })}
      ${tile({ label: 'Expiry Discrepancy', value: d.expiryRate === null ? 'N/A' : `${f2(d.expiryRate)}%`, sub: d.expiry.length ? `ยาหมดอายุ ${num(d.expiryCount)}/${num(d.expiry.length)} รายการ` : 'ยังไม่มีการตรวจในงวด', open: 'med:expiry', small: true })}
    </div>`}
  </div>`;
}

function sec3(k) {
  const f = failed('tasks', 'ข้อมูล Task Center'); if (f) return html`<div class="dbody">${f}</div>`;
  const co = k.co;
  const max = Math.max(1, ...WORKSTREAMS.map((w) => co.byWs[w.id].length));
  return html`<div class="dbody">
    <div class="dtiles three">
      ${tile({ label: 'Total', value: num(co.work.length), open: 'co:work', small: true })}
      ${tile({ label: 'Completed', value: html`<span class="c-ok">${num(co.byStatus.completed.length)}</span>`, open: 'co:completed', small: true })}
      ${tile({ label: 'Pending', value: html`<span class="c-info">${num(co.open.length)}</span>`, open: 'co:open', small: true })}
    </div>
    <div class="ws-bars">${WORKSTREAMS.map((w) => html`<button type="button" class="ws-row" data-open="co:ws:${w.id}"><span>${w.label}</span><span class="ws-bar"><span style="width:${(co.byWs[w.id].length / max) * 100}%"></span></span><b>${num(co.byWs[w.id].length)}</b></button>`)}</div>
  </div>`;
}

const csPct = (v) => (v === null ? 'N/A' : `${f2(v)}%`);
/** ด้านที่เพิ่มในแบบประเมินปี 2027 — ไม่แสดงเมื่อช่วงนั้นไม่มีข้อมูล */
const csAspects = (c) => (c.hand === null && c.info === null ? [] : [['การล้างมือ', csPct(c.hand)], ['การให้ข้อมูล', csPct(c.info)]]);
function sec4(k) {
  const f = failed('csat', 'Google Sheets'); if (f) return html`<div class="dbody">${f}</div>`;
  const c = k.cs, p = k.csCmp;
  if (!c.hasData) return html`<div class="dbody"><div class="dash-wait">No Data Available — ไม่มีข้อมูลความพึงพอใจในช่วงนี้</div></div>`;
  const pass = c.meet !== null && c.meet >= CSAT_KPI_TARGET;
  return html`<div class="dbody cs">
    <div class="cs-side">
      ${tile({ label: 'Satisfaction', value: c.meet === null ? 'N/A' : `${f2(c.meet)}%`, sub: cmpHtml(C.compare(c.meet, p.meet, c.meet !== null, p.meet !== null), { pts: true }), open: 'csat', small: true })}
      ${tile({ label: 'Response Rate', value: c.rate === null ? 'N/A' : `${f2(c.rate)}%`, sub: `${num(c.responses)} / ${num(c.visits)}`, open: 'csat', small: true })}
    </div>
    <div class="dash-chart">
      <div class="ch-hd"><b>KPI ความพึงพอใจ (รายเดือน) ปี ${k.csYear + 543}</b>
        <span class="ch-sub"><b class="kval">${c.meet === null ? 'N/A' : `${f2(c.meet)}%`}</b> / เป้า ${CSAT_KPI_TARGET}% ${c.meet === null ? '' : pass ? html`<b class="up">✓ ผ่าน</b>` : html`<b class="dn">✕ ต่ำกว่าเป้า</b>`}</span></div>
      ${kpiSvg(k.csMonths)}
      ${c.hand === null && c.info === null ? '' : html`<div class="cs-asp">${[['การล้างมือของพยาบาล', c.hand], ['การให้ข้อมูลของพยาบาล', c.info]].map(([l, v]) => html`<button type="button" data-open="csat"><span>${l}</span><b>${csPct(v)}</b></button>`)}</div>`}
      ${c.blankVisits ? html`<p class="dx-note">⚠ ไม่มีจำนวนผู้รับบริการ ${c.blankVisits} วัน (Response Rate อาจสูงกว่าจริง)</p>` : ''}
    </div>
  </div>`;
}
const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function kpiSvg(M) {
  const has = M.filter((p) => p.pct !== null);
  if (!has.length) return html`<div class="dash-wait">No Data Available</div>`;
  const W = 620, H = 160, x0 = 44, x1 = W - 14, y0 = 20, y1 = H - 28;
  const lo = Math.min(80, Math.floor(Math.min(...has.map((p) => p.pct)) / 10) * 10);
  const X = (i) => x0 + 12 + (i * (x1 - x0 - 24)) / 11;
  const Y = (v) => y1 - ((v - lo) / (100 - lo)) * (y1 - y0);
  const ticks = [lo, (lo + 100) / 2, 100];
  // เส้นต่อเฉพาะเดือนที่มีข้อมูลติดกัน (เดือนที่ไม่มีข้อมูล = เว้นช่วง)
  const segs = []; let cur = [];
  M.forEach((p, i) => { if (p.pct === null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${X(i).toFixed(1)},${Y(p.pct).toFixed(1)}`); });
  if (cur.length) segs.push(cur);
  return raw(`<svg class="dash-svg kpi" viewBox="0 0 ${W} ${H}" role="img" aria-label="KPI ความพึงพอใจรายเดือนเทียบเป้า ${CSAT_KPI_TARGET}%">
    ${ticks.map((v) => `<line x1="${x0}" x2="${x1}" y1="${Y(v)}" y2="${Y(v)}" class="g"/><text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end">${v}%</text>`).join('')}
    <line x1="${x0}" x2="${x1}" y1="${Y(CSAT_KPI_TARGET)}" y2="${Y(CSAT_KPI_TARGET)}" class="tg"/>
    <text x="${x1}" y="${Y(CSAT_KPI_TARGET) + 14}" text-anchor="end" class="tgl">เป้า ${CSAT_KPI_TARGET}%</text>
    ${segs.map((sg) => (sg.length > 1 ? `<polyline points="${sg.join(' ')}" class="ln"/>` : '')).join('')}
    ${M.map((p, i) => (p.pct === null ? '' : `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.pct).toFixed(1)}" r="3.4" class="pt" data-open="csat:${p.key}"><title>${TH_MON[i]}: ${f2(p.pct)}%</title></circle><text x="${X(i).toFixed(1)}" y="${(Y(p.pct) - 8).toFixed(1)}" text-anchor="middle" class="pv">${f1(p.pct)}</text>`)).join('')}
    ${M.map((p, i) => `<text x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle"${p.pct === null ? ' class="na"' : ''}>${TH_MON[i]}</text>`).join('')}
  </svg>`);
}

/* ---------------- Key Insights (สร้างจากตัวเลข) ---------------- */
function insights(k) {
  const items = [];
  if (k.cur) {
    const c = C.compare(k.cur.total, k.cmp.total, k.cur.hasData, k.cmp.hasData);
    const top = k.cur.top5[0]?.label;
    if (c.pct !== null && c.abs) items.push(['activity', 'info', html`ผู้รับบริการ<b> ${c.abs > 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${f2(Math.abs(c.pct))}%</b><br>${num(k.cur.total)} จาก ${num(k.cmp.total)} ครั้ง${top ? ` · ${top} อันดับ 1` : ''}`]);
    else items.push(['activity', 'info', html`ผู้รับบริการ <b>${num(k.cur.total)} ครั้ง</b><br>${top ? `${top} อันดับ 1` : 'ช่วงที่เลือก'}`]);
    if (k.cur.emergency.length) items.push(['siren', 'warn', html`Emergency Cases <b>${k.cur.emergency.length} ราย</b><br>ทบทวนการดูแลผู้ป่วยฉุกเฉิน`]);
  }
  if (k.fu) items.push(k.fu.open.length ? ['info', 'info', html`Referral ยัง Pending <b>${k.fu.open.length} เคส</b><br>ติดตามผลการรักษาให้ครบ`] : ['checkCircle', 'ok', html`Referral Follow-up<br><b>ปิดครบทุกเคส</b>`]);
  if (k.disc && (k.disc.stockCount || k.disc.expiryCount)) items.push(['alert', 'warn', html`Stock Inspection พบยาหมด <b>${k.disc.stockCount}</b> · หมดอายุ <b>${k.disc.expiryCount}</b> รายการ<br>สั่งซื้อ / ตัดยาหมดอายุในคลังยา`]);
  if (k.cs?.meet !== null && k.cs?.meet !== undefined) items.push(k.cs.meet >= CSAT_KPI_TARGET ? ['checkCircle', 'ok', html`ความพึงพอใจ <b>${f2(k.cs.meet)}%</b><br>ผ่านเป้า ${CSAT_KPI_TARGET}%`] : ['alert', 'warn', html`ความพึงพอใจ <b>${f2(k.cs.meet)}%</b><br>ต่ำกว่าเป้า ${CSAT_KPI_TARGET}%`]);
  if (!items.length) return '';
  return html`<section class="dash-ins"><b class="di-t">Key Insights &amp; Actions</b>
    <div class="di-list">${items.slice(0, 3).map(([ic, tone, t]) => html`<div class="di ${tone}">${icon(ic)}<p>${t}</p></div>`)}</div></section>`;
}

/* ---------------- Drawer ---------------- */
const empOf = (id) => D.store.clinic.data?.emp.get(id);
const who = (c) => { const e = empOf(c.empId); return `${e?.cn || '-'}${e?.department ? ` · ${e.department}` : ''}`; };
const dt = (v) => { const d = toDate(v) || (isoOk(String(v).slice(0, 10)) ? parseDay(String(v).slice(0, 10)) : null); return d ? `${dateShort(d)}${/T\d/.test(String(v)) ? ` ${String(v).slice(11, 16)}` : ''}` : '-'; };

function visitRows(cards) {
  return cards.map((c) => ({
    key: c.id, sort: { date: String(c.visitDate || '') },
    cells: [dt(c.visitDate), who(c), serviceOf(c.serviceType)?.value || c.serviceType || '-', c.diagnosis || '-', esiOf(c.esiTriage) ? `ESI ${esiOf(c.esiTriage).n}` : '-'],
    text: `${who(c)} ${c.serviceType} ${c.diagnosis} ${c.chiefComplaint || ''}`,
    detail: () => kv([
      ['วันที่รับบริการ', dt(c.visitDate)], ['ผู้รับบริการ', who(c)], ['ประเภทบริการ', serviceOf(c.serviceType)?.value || c.serviceType || '-'],
      ['ESI Triage', c.esiTriage || '-'], ['อาการสำคัญ', c.chiefComplaint || '-'], ['Diagnosis', c.diagnosis || '-'],
      ['สัญญาณชีพ', [c.temperature && `T ${c.temperature}`, c.pulse && `P ${c.pulse}`, c.respiration && `R ${c.respiration}`, c.bloodPressure && `BP ${c.bloodPressure}`, c.oxygenSaturation && `SpO₂ ${c.oxygenSaturation}`].filter(Boolean).join(' · ') || '-'],
      ['ยา', (c.medicines || []).map((m) => `${m.name} × ${m.quantity} ${m.unit || ''}`).join('\n') || '-'],
      ['คำแนะนำ', c.advice || '-'], ...(c.referral ? [['ส่งต่อ', c.referral.hospital || '-']] : []), ['ผู้บันทึก', c.createdBy || '-'],
    ]),
  }));
}
const VISIT_COLS = ['วันที่', 'ผู้รับบริการ', 'ประเภทบริการ', 'Diagnosis', 'ESI'];
const FU_LABEL = { pending: 'Pending', completed: 'Completed', exception: 'Not Available', legacy: 'Referral เก่า (ใส่ย้อนหลัง)' };
const fuLabel = (f) => `${FU_LABEL[f.status] || f.status}${f.legacy && f.status !== 'legacy' ? ' (ย้อนหลัง)' : ''}`;
function fuRows(list) {
  return list.map((f) => ({
    key: f.id, sort: { date: f.referralDate || '' },
    cells: [dt(f.referralDate), who(f), f.hospital || '-', fuLabel(f), f.legacy ? '-' : f.diagnosisNA ? 'Not Available' : f.diagnosis || 'รอข้อมูล', ...(st.showExpense ? [f.expenseStatus === 'received' && f.expense !== null && f.expense !== '' ? baht(f.expense) : '-'] : [])],
    text: `${who(f)} ${f.hospital} ${f.diagnosis}`,
    detail: () => kv([
      ['วันที่ส่งต่อ', dt(f.referralDate)], ['ผู้รับบริการ', who(f)], ['โรงพยาบาล', f.hospital || '-'], ['Due Date', dt(f.dueDate)],
      ['สถานะ', fuLabel(f)], ['ปิดงานเมื่อ', f.closedAt ? `${dt(f.closedAt)} · ${f.closedBy || ''}` : '-'],
      ['Diagnosis (โรงพยาบาล)', f.legacy ? '-' : f.diagnosisNA ? 'Not Available' : f.diagnosis || 'รอข้อมูล'], ['ไม่ไปตามนัด', f.notAttended ? 'ใช่' : '-'],
      ...(st.showExpense ? [['Hospital Expense', f.expenseStatus === 'received' && f.expense !== null && f.expense !== '' ? baht(f.expense) : f.expenseStatus === 'na' ? 'Not Available' : 'รอข้อมูล']] : []),
    ]),
  }));
}
const FU_COLS = () => ['วันที่ส่งต่อ', 'ผู้รับบริการ', 'โรงพยาบาล', 'สถานะ', 'Diagnosis', ...(st.showExpense ? ['Expense'] : [])];
const TASK_TYPE = { quarterly: 'Stock Inspection', alert: 'Inventory Alert', procurement: 'Procurement' };
const taskState = (t) => (t.status === 'completed' ? (t.closedWithRemark ? 'Completed with Remark' : 'Completed') : t.status === 'sent' ? 'ส่งแล้ว · รอรับยา/จ่าย site' : 'Open');
function taskRows(list) {
  return list.map((t) => {
    const items = (t.items || []).filter((i) => !i.skipped);
    return {
      key: t.id, sort: { date: t.dueDate || C.day(toDate(t.createdAt) && ymd(toDate(t.createdAt))) },
      cells: [TASK_TYPE[t.type] || t.type, t.period || '-', dt(t.dueDate || (toDate(t.createdAt) && ymd(toDate(t.createdAt)))), taskState(t), `${items.length} รายการ`],
      text: `${TASK_TYPE[t.type]} ${t.period}`,
      detail: () => kv([['Card', TASK_TYPE[t.type] || t.type], ['รอบ', t.period || '-'], ['ครบกำหนด', dt(t.dueDate)], ['สถานะ', t.status === 'completed' ? `${taskState(t)} · ${dt(t.closedAt || t.completedAt)}` : taskState(t)],
        ...(t.closedWithRemark ? [['Remark', t.closeRemark || '-']] : []),
        ...(t.type === 'procurement' && t.sentAt ? [['ส่งฝ่ายจัดซื้อ', `${dt(t.sentAt)}${t.dueDate ? (C.day(toDate(t.sentAt) && ymd(toDate(t.sentAt))) <= t.dueDate ? ' · ตรงเวลา' : ' · เลยกำหนด') : ''}`]] : []),
        ['รายการยา', items.map((i) => i.name).join('\n') || '-']]),
    };
  });
}
/** ผลในรายการ: Stock = ยาหมด / คงเหลือที่นับได้ · Expiry = หมดอายุกี่ Lot */
const result = (x, kind) => (kind === 'stock' ? (x.disc ? 'ยาหมด' : `มียา ${num(x.qty)} ${x.unit || ''}`.trim()) : x.disc ? `หมดอายุ ${x.expLots.length} Lot` : 'ไม่มีหมดอายุ');
function discRows(list, kind) {
  return list.map((x, i) => ({
    key: `${x.taskId}-${i}`, sort: { date: String(x.at || '') },
    cells: [dt(x.at), x.name, result(x, kind), x.period || '-', x.by || '-'],
    text: `${x.name} ${x.by}`,
    detail: () => kv([['ยา', x.name], ['ประเภทการตรวจ', kind === 'stock' ? 'Stock' : 'Expiry'], ['รอบ', x.period || '-'], ['วันที่ตรวจ', dt(x.at)], ['ผู้ตรวจ', x.by || '-'], ['ผล', result(x, kind)],
      ...(kind === 'expiry' && x.expLots.length ? [['Lot หมดอายุ', x.expLots.map((l) => `${l.lotNo || '-'}: หมดอายุ ${dt(l.expiry)}${l.qty === null ? '' : ` · ${num(l.qty)} ${x.unit || ''}`}`).join('\n')]] : []),
      ['Lot', (x.lots || []).map((l) => kind === 'stock' ? `${l.lotNo || l.lotId}: ระบบ ${l.sys ?? '-'} · นับได้ ${l.actual ?? l.sys ?? '-'}` : `${l.lotNo || l.lotId}: ระบบ ${l.sys || '-'}${l.ok ? ' ✓' : ` → ${l.actual || '-'}`}`).join('\n') || '-'],
      ...(kind === 'stock' && x.found?.length ? [['พบ Lot เพิ่ม', x.found.map((l) => l.lotNo || '-').join(', ')]] : [])]),
  }));
}
function coRows(list) {
  return list.map((c) => ({
    key: c.id, sort: { date: C.day(toDate(c.createdAt) ? ymd(toDate(c.createdAt)) : '') },
    cells: [c.code || '-', wsOf(c.workstream)?.short || '-', c.subject || '-', c.party || '-', CO_STATUS[C.statusAt(c, st.to)] || c.status],
    text: `${c.code} ${c.subject} ${c.party} ${c.description}`,
    detail: () => kv([['Code', c.code || '-'], ['Workstream', `${wsOf(c.workstream)?.label || '-'}${c.subType ? ` · ${c.subType}` : ''}`], ['เรื่อง', c.subject || '-'], ['รายละเอียด', c.description || '-'],
      ['ผู้ประสานงาน', c.party || '-'], ['สถานะ ณ สิ้นงวด', CO_STATUS[C.statusAt(c, st.to)] || c.status], ['สร้างเมื่อ', `${dt(c.createdAt)} · ${c.createdBy || ''}`],
      ['Follow-up', (c.followups || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).map((f) => `${dt(f.date)} — ${f.action} → ${f.result}`).join('\n') || '-'],
      ...(c.status === 'completed' ? [['Completion Result', c.result || '-']] : [])]),
  }));
}
function csRows(list) {
  const sc = (v) => (v === null || v === undefined ? '-' : `${f2(v)} / 5 (${f2(v * 20)}%)`);
  const has = (r) => r.responses && r.score !== null;
  return list.map((r) => ({
    key: r.date, sort: { date: r.date },
    cells: [dt(r.date), r.visitsBlank ? 'ไม่ได้กรอก' : num(r.visits), num(r.responses), r.visits ? `${f2((r.responses / r.visits) * 100)}%` : '-', has(r) ? f2(r.score) : '-', has(r) ? `${f2(r.score * 20)}%` : '-'],
    text: r.date,
    detail: () => kv([['วันที่', dt(r.date)], ['ผู้รับบริการ', r.visitsBlank ? 'ไม่ได้กรอก' : num(r.visits)], ['ผู้ตอบแบบประเมิน', num(r.responses)], ['ความพึงพอใจโดยรวม', has(r) ? sc(r.score) : '-'], ...(r.hand === undefined ? [] : [['การล้างมือของพยาบาล', sc(r.hand)], ['การให้ข้อมูลของพยาบาล', sc(r.info)]]), ['แหล่งข้อมูล', `Google Sheets · ${r.src || 'Daily_Summary'}`]]),
  }));
}
const kv = (rows) => html`<dl class="dkv">${rows.map(([a, b]) => html`<dt>${a}</dt><dd>${b}</dd>`)}</dl>`;

function drawerSpec(id) {
  const k = st.k, per = rangeText(st.from, st.to);
  const v = (title, list, extra = []) => ({ title, sub: per, summary: [['จำนวน', `${num(list.length)} ครั้ง`], ...extra], cols: VISIT_COLS, rows: visitRows(list) });
  if (!k) return null;
  if (id === 'visits' && k.cur) return v('Total Visits', k.cur.visits, [['เทียบงวดก่อน', `${num(k.cmp.total)} ครั้ง`]]);
  if (id === 'avg' && k.cur) return v('Avg. Daily Visits', k.cur.visits, [['วันเปิดบริการ', `${k.cur.opDays.length} วัน${st.calOk ? '' : ' (โหลดวันหยุดไม่ได้)'}`], ['เฉลี่ย/วัน', k.cur.avgDaily === null ? 'N/A' : f2(k.cur.avgDaily)]]);
  if (id === 'observe' && k.cur) return v('Observe (ใช้ห้องสังเกตอาการ)', k.cur.observe, [['เทียบงวดก่อน', `${num(k.cmp.observe.length)} ครั้ง`]]);
  if (id === 'accident' && k.cur) return v('Accident Cases', k.cur.accident);
  if (id === 'emergency' && k.cur) return v('Emergency Cases (ESI 1–2)', k.cur.emergency);
  if (id === 'referrals' && k.cur) return { title: 'Total Referrals', sub: per, summary: [['จำนวน', `${num(k.cur.referrals.length)} ครั้ง`], ...(D.store.tasks.data ? [['Referral เก่า (ไม่มี Card)', `${k.cur.referrals.filter((c) => !fuCardOf(c.id)).length}`]] : [])], cols: REF_COLS, rows: referralRows(k.cur.referrals) };
  if (id.startsWith('dx:') && k.cur) { const d = decodeURIComponent(id.slice(3)); return v(`Diagnosis: ${d}`, k.cur.visits.filter((c) => String(c.diagnosis || '').trim() === d)); }
  if (id.startsWith('trend:') && k.trend) { const b = k.trend.buckets.find((x) => x.key === id.slice(6)); if (b) return { ...v('Service Trend', k.cur.visits.filter((c) => C.inRange(C.day(c.visitDate), b.from, b.to))), sub: rangeText(b.from, b.to) }; }
  if (id === 'expense' && k.exp && st.showExpense) { const n = legacyReferrals().length; return { title: 'Hospital Expense', sub: per, summary: [['รวม (Received)', baht(k.exp.total)], ['จำนวน', `${k.exp.rows.length} เคส`], ...(k.exp.legacyCount ? [['ใส่ย้อนหลัง', `${k.exp.legacyCount} เคส`]] : [])], actions: n ? [{ label: `ใส่ข้อมูลย้อนหลังให้ Referral เก่า (${n} เคส)`, open: 'legacyexp' }] : [], cols: FU_COLS(), rows: fuRows(k.exp.rows) }; }
  if (id === 'legacyexp' && st.showExpense && D.store.clinic.data && D.store.tasks.data) { const list = legacyReferrals(); const done = list.filter((c) => hasAmt(legacyOf(c.id))); return { title: 'ข้อมูลย้อนหลัง · Referral เก่า', sub: 'Referral ที่ไม่มี Follow-up Card (ทุกช่วงเวลา)', summary: [['Referral เก่า', `${list.length} เคส`], ['ใส่ Expense แล้ว', `${done.length} เคส`], ['ใส่สถานะแล้ว', `${list.filter((c) => legacyOf(c.id)?.status).length} เคส`], ['รวม', baht(done.reduce((a, c) => a + Number(legacyOf(c.id).amount || 0), 0))]], cols: ['วันที่', 'ผู้รับบริการ', 'Diagnosis', 'Expense', 'Follow-up'], rows: legacyRows(list) }; }
  if (id.startsWith('fu:') && k.fu) { const s = id.slice(3); const list = k.fu[s]; return { title: `Referral Follow-up · ${FU_LABEL[s === 'open' ? 'pending' : s]}`, sub: `Referral ในงวด ${per}`, summary: [['จำนวน', `${list.length} เคส`], ['Total Referrals', `${k.fu.total} เคส`]], cols: FU_COLS(), rows: fuRows(list) }; }
  if (id === 'med:insp' && k.med) return { title: 'Inspection Completion', sub: per, summary: [['Stock Inspection ครบกำหนด', `${k.med.due.length}`], ['เสร็จแล้ว', `${k.med.done.length}`]], cols: ['Card', 'รอบ', 'ครบกำหนด', 'สถานะ', 'รายการ'], rows: taskRows(k.med.due) };
  if (id === 'med:stock' && k.disc) return { title: 'Stock Discrepancy', sub: per, summary: [['ยาหมดตอนตรวจ', `${k.disc.stockCount} รายการ`], ['ตรวจ Stock ทั้งหมด', `${k.disc.stock.length} รายการ`], ['คิดเป็น', k.disc.stockRate === null ? 'N/A' : `${f2(k.disc.stockRate)}%`]], cols: ['วันที่ตรวจ', 'ยา', 'ผล', 'รอบ', 'ผู้ตรวจ'], rows: discRows(k.disc.stock.filter((x) => x.disc), 'stock') };
  if (id === 'med:expiry' && k.disc) return { title: 'Expiry Discrepancy', sub: per, summary: [['ยาหมดอายุตอนตรวจ', `${k.disc.expiryCount} รายการ`], ['ตรวจ Expiry ทั้งหมด', `${k.disc.expiry.length} รายการ`], ['คิดเป็น', k.disc.expiryRate === null ? 'N/A' : `${f2(k.disc.expiryRate)}%`]], cols: ['วันที่ตรวจ', 'ยา', 'ผล', 'รอบ', 'ผู้ตรวจ'], rows: discRows(k.disc.expiry.filter((x) => x.disc), 'expiry') };
  if (id.startsWith('co:') && k.co) {
    const s = id.slice(3);
    const [title, list] = s === 'work' ? ['Total', k.co.work] : s === 'completed' ? ['Completed', k.co.byStatus.completed] : s === 'open' ? ['Pending', k.co.open] : [wsOf(s.slice(3))?.label || '-', k.co.byWs[s.slice(3)] || []];
    return { title: `Coordination · ${title}`, sub: s === 'open' ? `ณ ${dateMedium(parseDay(st.to))}` : per, summary: [['จำนวน', `${list.length} เคส`]], cols: ['Code', 'Workstream', 'เรื่อง', 'ผู้ประสานงาน', 'สถานะ'], rows: coRows(list) };
  }
  if (id.startsWith('oa:') && k.oa) { const t = D.OTHER_ACTIVITY_TYPES[Number(id.slice(3))]; const list = k.oa[t]; if (list) return { title: `Other Activities · ${t}`, sub: per, summary: [['จำนวน', `${list.length} เคส`], ['แหล่งข้อมูล', 'Coordination ที่ติดแท็ก']], cols: ['Code', 'Workstream', 'เรื่อง', 'ผู้ประสานงาน', 'สถานะ'], rows: coRows(list) }; }
  if (id.startsWith('csat:') && D.store.csat.data) { const mk = id.slice(5); const [yy, mm] = mk.split('-').map(Number); const a = mk + '-01', b = ymd(new Date(yy, mm, 0)); const c = C.csat(D.store.csat.data.rows, a, b);
    return { title: `Customer Satisfaction · ${TH_MON[mm - 1]} ${yy + 543}`, sub: rangeText(a, b), summary: [['Satisfaction', c.meet === null ? 'N/A' : `${f2(c.meet)}%`], ['Response Rate', c.rate === null ? 'N/A' : `${f2(c.rate)}%`], ...csAspects(c), ['เป้า KPI', `${CSAT_KPI_TARGET}%`]], cols: ['วันที่', 'ผู้รับบริการ', 'ผู้ตอบ', 'Response', 'คะแนน', '%'], rows: csRows(c.rows) }; }
  if (id === 'csat' && k.cs) return { title: 'Customer Satisfaction', sub: per, summary: [['Satisfaction', k.cs.meet === null ? 'N/A' : `${f2(k.cs.meet)}% (${f2(k.cs.score)}/5)`], ['Response Rate', k.cs.rate === null ? 'N/A' : `${f2(k.cs.rate)}%`], ...csAspects(k.cs), ['เป้า KPI', `${CSAT_KPI_TARGET}%`]], cols: ['วันที่', 'ผู้รับบริการ', 'ผู้ตอบ', 'Response', 'คะแนน', '%'], rows: csRows(k.cs.rows) };
  return null;
}

/* Referral เก่า = บันทึกการรักษาที่เป็น Referral แต่ไม่มี Follow-up Card · ใส่ Expense และสถานะ Follow-up ย้อนหลังได้ (ไม่สร้าง Card) */
function legacyReferrals() {
  const cl = D.store.clinic.data, tk = D.store.tasks.data; if (!cl || !tk) return [];
  const fu = new Set(tk.followups.map((f) => f.id));
  return cl.cards.filter((c) => isReferral(c) && !fu.has(c.id));
}
const legacyOf = (id) => (D.store.tasks.data?.legacyExpenses || []).find((x) => x.id === id);
const hasAmt = (x) => x && x.amount !== null && x.amount !== undefined && x.amount !== '';
const fuCardOf = (id) => (D.store.tasks.data?.followups || []).find((f) => f.id === id);
/** สถานะ Follow-up ของ Referral (Card หรือข้อมูลย้อนหลัง) สำหรับคอลัมน์ในรายการ */
function refStatusCell(c) {
  if (!D.store.tasks.data) return '–';
  const f = fuCardOf(c.id);
  if (f) return FU_LABEL[f.status] || f.status;
  const x = legacyOf(c.id);
  return x?.status ? `${FU_LABEL[x.status]} (ย้อนหลัง)` : html`<span class="c-wait">ยังไม่ระบุ</span>`;
}
/** ฟอร์มข้อมูลย้อนหลังของ Referral เก่า: Expense (ถ้าเปิดแสดง Expense) + สถานะ Follow-up + วันที่ปิดงาน */
function legacyForm(c) {
  const x = legacyOf(c.id), visit = String(c.visitDate || '').slice(0, 10);
  return html`<form class="lx-form" data-lx>
    ${st.showExpense ? html`<label>Hospital Expense (บาท)<input type="number" min="0" step="0.01" inputmode="decimal" value="${hasAmt(x) ? x.amount : ''}" placeholder="ไม่ระบุ" data-amt></label>` : ''}
    <label>Referral Follow-up<select data-lst>${[['', '— ยังไม่ระบุ —'], ['completed', 'Completed'], ['exception', 'Not Available']].map(([v, l]) => html`<option value="${v}" ${(x?.status || '') === v ? 'selected' : ''}>${l}</option>`)}</select></label>
    <label data-lcd-wrap ${x?.status ? '' : 'hidden'}>วันที่ปิดงาน<input type="date" value="${x?.closedDate || visit}" min="${visit}" max="${today()}" data-lcd></label>
    <button type="submit" class="btn primary">บันทึก</button>
  </form>`;
}
function mountLegacy(c, box, refresh) {
  const f = $('[data-lx]', box); if (!f) return;
  const sel = $('[data-lst]', f);
  sel.addEventListener('change', () => { $('[data-lcd-wrap]', f).hidden = !sel.value; });
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); const btn = f.querySelector('[type=submit]'); btn.disabled = true;
    const x = legacyOf(c.id);
    try {
      const amt = $('[data-amt]', f);
      const saved = await D.saveLegacyReferral(c, { amount: amt ? amt.value : (hasAmt(x) ? x.amount : ''), status: sel.value, closedDate: $('[data-lcd]', f).value }, session.staff);
      const arr = D.store.tasks.data.legacyExpenses = (D.store.tasks.data.legacyExpenses || []).filter((y) => y.id !== c.id);
      if (saved) arr.push(saved);
      toast('บันทึกแล้ว', saved ? [saved.status && `${FU_LABEL[saved.status]} · ปิด ${dt(saved.closedDate)}`, hasAmt(saved) && baht(saved.amount)].filter(Boolean).join(' · ') : 'ล้างข้อมูลย้อนหลังแล้ว');
      refresh(); renderBody();
    } catch (err) { toast('บันทึกไม่สำเร็จ', err.message || '', 'err'); btn.disabled = false; }
  });
}
const legacyInfo = (x) => (x ? [['บันทึกย้อนหลังล่าสุด', `${x.updatedBy || ''} · ${dt(x.updatedAt)}`]] : []);

/** Total Referrals: Referral ที่ไม่มี Follow-up Card ใส่ Expense / สถานะย้อนหลังได้ในหน้ารายละเอียด */
function referralRows(cards) {
  const base = visitRows(cards);
  return base.map((r, i) => {
    const c = cards[i];
    const legacy = !!D.store.tasks.data && !fuCardOf(c.id);
    return {
      ...r, cells: [...r.cells.slice(0, 2), r.cells[3], refStatusCell(c)],
      detail: () => html`${r.detail()}${legacy ? html`${kv(legacyInfo(legacyOf(c.id)))}${legacyForm(c)}` : ''}`,
      ...(legacy ? { mount: (box, refresh) => mountLegacy(c, box, refresh) } : {}),
    };
  });
}
const REF_COLS = ['วันที่', 'ผู้รับบริการ', 'Diagnosis', 'Follow-up'];

function legacyRows(list) {
  return list.map((c) => {
    const x = legacyOf(c.id);
    return {
      key: c.id, sort: { date: String(c.visitDate || '') },
      cells: [dt(c.visitDate), who(c), c.diagnosis || '-', hasAmt(x) ? baht(x.amount) : html`<span class="c-wait">ยังไม่ใส่</span>`, refStatusCell(c)],
      text: `${who(c)} ${c.diagnosis}`,
      detail: () => html`${kv([['วันที่รับบริการ', dt(c.visitDate)], ['ผู้รับบริการ', who(c)], ['ประเภทบริการ', c.serviceType || '-'], ['Diagnosis', c.diagnosis || '-'], ['ผู้บันทึก', c.createdBy || '-'], ...legacyInfo(x)])}${legacyForm(c)}`,
      mount: (box, refresh) => mountLegacy(c, box, refresh),
    };
  });
}

const PAGE = 20;
function openDrawer(id) {
  let spec = drawerSpec(id);
  if (!spec) { toast('ยังไม่มีข้อมูล', 'รอโหลดข้อมูลสักครู่', 'warn'); return; }
  const ds = { q: '', sort: 'desc', page: 1, sel: null };
  openLayer({
    kind: 'panel', size: 'dash-drawer', light: true,
    content: String(html`<div class="dd-hd"><button type="button" class="btn sm" data-back hidden>${icon('arrowLeft', 'sm')}Back to List</button>
      <div class="dd-t"><small>${spec.sub}</small><h2 data-ttl>${spec.title}</h2></div><button type="button" class="iconbtn" data-close aria-label="ปิด">${icon('x')}</button></div>
      <div class="dd-body" data-dd></div>`),
    onMount(box, close) {
      const body = $('[data-dd]', box), back = $('[data-back]', box);
      back.addEventListener('click', () => { ds.sel = null; draw(); });
      const draw = () => {
        back.hidden = !ds.sel;
        $('[data-ttl]', box).textContent = ds.sel ? 'รายละเอียด' : spec.title;
        if (ds.sel) { body.innerHTML = String(html`<div class="dd-detail">${ds.sel.detail()}</div>${ds.sel.mount ? '' : html`<p class="dx-note">อ่านอย่างเดียว · ข้อมูลจากระบบต้นทาง</p>`}`); body.scrollTop = 0;
          ds.sel.mount?.(body, () => { spec = drawerSpec(id) || spec; ds.sel = spec.rows.find((r) => r.key === ds.sel.key) || null; draw(); }); return; }
        const q = ds.q.trim().toLowerCase();
        let rows = q ? spec.rows.filter((r) => String(r.text || '').toLowerCase().includes(q) || r.cells.join(' ').toLowerCase().includes(q)) : spec.rows.slice();
        rows.sort((a, b) => (ds.sort === 'desc' ? -1 : 1) * String(a.sort.date).localeCompare(String(b.sort.date)));
        const pages = Math.max(1, Math.ceil(rows.length / PAGE)); ds.page = Math.min(ds.page, pages);
        const view = rows.slice((ds.page - 1) * PAGE, ds.page * PAGE);
        body.innerHTML = String(html`
          <div class="dd-sum">${spec.summary.map(([a, b]) => html`<div><small>${a}</small><b>${b}</b></div>`)}</div>
          ${spec.actions?.length ? html`<div class="dd-acts">${spec.actions.map((a) => html`<button type="button" class="btn sm" data-act-open="${a.open}">${icon('edit', 'sm')}${a.label}</button>`)}</div>` : ''}
          <div class="dd-tools"><input type="search" placeholder="ค้นหา" value="${ds.q}" data-q aria-label="ค้นหา">
            <select data-sort aria-label="เรียง"><option value="desc" ${ds.sort === 'desc' ? 'selected' : ''}>ใหม่ → เก่า</option><option value="asc" ${ds.sort === 'asc' ? 'selected' : ''}>เก่า → ใหม่</option></select></div>
          ${rows.length ? html`<div class="dd-tbl"><table><thead><tr>${spec.cols.map((c) => html`<th>${c}</th>`)}</tr></thead>
            <tbody>${view.map((r, i) => html`<tr data-row="${i}" tabindex="0">${r.cells.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table></div>
            <div class="dd-pg"><span>แสดง ${(ds.page - 1) * PAGE + 1}–${(ds.page - 1) * PAGE + view.length} จาก ${num(rows.length)} รายการ</span>
              <span><button type="button" class="btn sm" data-pg="-1" ${ds.page <= 1 ? 'disabled' : ''}>‹</button> ${ds.page}/${pages} <button type="button" class="btn sm" data-pg="1" ${ds.page >= pages ? 'disabled' : ''}>›</button></span></div>`
            : html`<div class="dash-wait">No Data Available</div>`}`);
        const qi = $('[data-q]', body);
        qi.addEventListener('input', () => { ds.q = qi.value; ds.page = 1; const pos = qi.selectionStart; draw(); const n = $('[data-q]', body); n.focus(); n.setSelectionRange(pos, pos); });
        $('[data-sort]', body).addEventListener('change', (e) => { ds.sort = e.target.value; draw(); });
        $$('[data-act-open]', body).forEach((b) => b.addEventListener('click', () => { close(); openDrawer(b.dataset.actOpen); }));
        $$('[data-pg]', body).forEach((b) => b.addEventListener('click', () => { ds.page += Number(b.dataset.pg); draw(); }));
        $$('[data-row]', body).forEach((tr) => {
          const open = () => { ds.sel = view[Number(tr.dataset.row)]; draw(); };
          tr.addEventListener('click', open); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
        });
      };
      draw();
    },
  });
}

/* ---------------- Export PNG / PDF (ดาวน์โหลดไฟล์ทันที · ตัวเลขรวมเท่านั้น) ----------------
   โคลนหน้า Dashboard ไปจัด layout จอกว้างนอกจอ (div.print-dash) แล้วจับภาพด้วย html-to-image
   PNG = บันทึกภาพตรง ๆ · PDF = วางภาพลง A4 แนวนอน 1 หน้า (jsPDF) · โหลด library เมื่อกดครั้งแรกเท่านั้น */
const LIB_IMG = 'https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/+esm';
const LIB_PDF = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm';
let exporting = false;

async function exportFile(fmt, btn) {
  if (exporting) return;
  exporting = true; btn.disabled = true;
  // จับภาพจากสำเนาที่วางไว้นอกจอ (div.print-dash) → หน้าที่ผู้ใช้เห็นไม่เปลี่ยน
  const host = document.createElement('div');
  host.className = 'print-dash';
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none';
  const dash = $('.dash', root).cloneNode(true);
  host.append(dash);
  const at = new Date();
  $('.dash-print-meta', dash).innerHTML = String(html`<span>Exported ${dateMedium(at)} ${time(at)} · โดย ${session.staff?.name || '-'}</span>
    <span>Reporting Period ${rangeText(st.from, st.to)} · Comparison ${rangeText(st.cfrom, st.cto)}</span>
    <span>แหล่งข้อมูล: ${D.SOURCES.map((s) => `${s.label} ${D.store[s.id].at ? time(D.store[s.id].at) : '—'}${D.store[s.id].err && D.store[s.id].data ? ' (Data Not Updated)' : ''}`).join(' · ')}</span>`);
  document.body.append(host);
  try {
    const [{ toCanvas }, pdfLib] = await Promise.all([import(LIB_IMG), fmt === 'pdf' ? import(LIB_PDF) : null]);
    await document.fonts?.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const fontEmbedCSS = await fontCss();
    inlineSvgStyles(dash);
    const canvas = await toCanvas(dash, { pixelRatio: 2, backgroundColor: '#ffffff', width: dash.scrollWidth, height: dash.scrollHeight, fontEmbedCSS });
    const name = `dashboard_${st.from}_${st.to}`;
    if (fmt === 'png') {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      download(URL.createObjectURL(blob), `${name}.png`, true);
    } else {
      const { jsPDF } = pdfLib;
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      // พื้นที่พิมพ์ A4 แนวนอนหัก margin 8 มม. = 281×194 มม. · ย่อภาพให้พอดีแล้ววางกลางหน้า
      const W = 281, H = 194, k = Math.min(W / canvas.width, H / canvas.height);
      const w = canvas.width * k, h = canvas.height * k;
      doc.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 8 + (W - w) / 2, 8, w, h);
      doc.setProperties({ title: `${ORG_NAME} — Executive Summary ${rangeText(st.from, st.to)}` });
      doc.save(`${name}.pdf`);
    }
  } catch (e) {
    console.error(e);
    toast('Export ไม่สำเร็จ', e.message || '', 'err');
  } finally {
    host.remove();
    exporting = false; btn.disabled = false;
  }
}

/** กราฟ SVG ใช้สไตล์จาก class ใน app.css ซึ่ง html-to-image ไม่ได้คัดลอกให้ลูกของ <svg> ครบ
 *  (เส้นกราฟจึงกลายเป็นรูปทึบสีดำ) → เขียน computed style ลง style="" ของสำเนาที่ใช้จับภาพ */
const SVG_PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'opacity', 'font-size', 'font-weight', 'font-family'];
function inlineSvgStyles(el) {
  $$('svg *', el).forEach((n) => {
    const cs = getComputedStyle(n);
    SVG_PROPS.forEach((p) => n.style.setProperty(p, cs.getPropertyValue(p)));
  });
}

/** ฟอนต์ Prompt มาจาก Google Fonts (ข้ามโดเมน) html-to-image อ่าน stylesheet นั้นเองไม่ได้ จึงใช้ฟอนต์สำรองแทน
 *  → ดึง CSS + ไฟล์ woff2 (เฉพาะชุดอักษรไทยและละติน) มาแปลงเป็น data URL เอง · เก็บไว้ใช้ซ้ำ */
let fontCssCache;
function fontCss() {
  fontCssCache ||= (async () => {
    const link = [...document.querySelectorAll('link[rel="stylesheet"]')].find((l) => l.href.includes('fonts.googleapis.com'));
    if (!link) return '';
    const css = await (await fetch(link.href)).text();
    const faces = css.split(/(?=\/\*\s*[\w-]+\s*\*\/)/).filter((b) => /^\/\*\s*(thai|latin)\s*\*\//.test(b.trim()));
    const out = await Promise.all(faces.map(async (face) => {
      const url = face.match(/url\(([^)]+)\)/)?.[1];
      if (!url) return '';
      const blob = await (await fetch(url)).blob();
      const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
      return face.replace(url, data);
    }));
    return out.join('\n');
  })().catch((e) => { fontCssCache = null; console.warn('embed font failed', e); return ''; });
  return fontCssCache;
}

function download(href, filename, revoke) {
  const a = document.createElement('a');
  a.href = href; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(href), 1000);
}
