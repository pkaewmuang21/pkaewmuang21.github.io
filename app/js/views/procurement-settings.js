// หน้า "ตั้งค่าใบสั่งยา" — #/procurement-settings?f=all|noprice|inactive (เฉพาะ admin)
// รายชื่อ site (taskMeta/procurement) + ราคา / หน่วยสั่ง / ขนาดบรรจุ ของยา (medicine.purchase)
// นำเข้าค่าตั้งต้นจากไฟล์ ขออนุมัติซื้อยา.xlsx → หน้า verify ก่อนบันทึก
import { html, icon, $, emptyState, skelLines, toast, busy, openLayer, confirmDialog } from '../core/ui.js';
import { session } from '../core/session.js';
import { href, setParams } from '../core/router.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';
import { need } from '../core/excel.js';
import { readWorkbook, buildImportRows, guessPack } from '../core/procure-import.js';
import { setActiveNav } from './shell.js';

const FILTERS = [
  { id: 'all', label: 'ใช้งานอยู่' },
  { id: 'noprice', label: 'ยังไม่มีราคา' },
  { id: 'inactive', label: 'Inactive' },
];
const PACK_UNITS = ['แผง', 'กล่อง', 'ขวด', 'หลอด', 'ซอง', 'แพ็ค', 'ห่อ', 'ม้วน', 'ตลับ', 'ชิ้น', 'ชุด'];
const baht = (v) => (v == null ? '—' : '฿' + Number(v).toLocaleString('th-TH', { maximumFractionDigits: 2 }));
const numOrBlank = (v) => (v == null ? '' : String(v));

let root, st;

export default {
  async mount(el, params) {
    root = el;
    setActiveNav('inventory');
    document.title = 'ตั้งค่าใบสั่งยา · First Aid';
    if (!session.staff.isAdmin) {
      root.innerHTML = String(html`<div class="page">${emptyState({ ic: 'lock', title: 'เฉพาะ admin', text: 'หน้านี้ใช้ตั้งรายชื่อ site และราคายาสำหรับใบสั่งยา', action: html`<a class="btn" href="${href('inventory')}">${icon('arrowLeft')}กลับไปคลังยา</a>` })}</div>`);
      return;
    }
    st = { meds: null, sites: null, draft: null, err: false, f: FILTERS.some((x) => x.id === params.f) ? params.f : 'all', q: '', edit: {} };
    root.innerHTML = String(html`
      <div class="page">
        <div class="page-head">
          <div><a class="ps-back" href="${href('inventory')}">${icon('arrowLeft', 'sm')}คลังยา</a><h1>ตั้งค่าใบสั่งยา</h1><p data-sub>กำลังโหลด...</p></div>
          <div class="tools"><button type="button" class="btn" data-import>${icon('upload')}นำเข้าจาก Excel</button></div>
        </div>
        <div class="ps-grid">
          <section class="card ps-sites" aria-labelledby="ps-sites-h">
            <div class="ps-h"><h2 id="ps-sites-h">Site</h2><span class="small muted">คอลัมน์ในใบสั่งยา เรียงตามนี้</span></div>
            <div data-sites>${skelLines(5, 32)}</div>
          </section>
          <section class="card ps-prices" aria-labelledby="ps-prices-h">
            <div class="ps-h"><h2 id="ps-prices-h">ราคา และหน่วยสั่งซื้อ</h2><span class="small muted" data-psub></span></div>
            <div class="inv-tools" style="padding:0 16px">
              <label class="search">${icon('search')}<input type="text" placeholder="ค้นหาชื่อยา" aria-label="ค้นหาชื่อยา" data-page-search></label>
              <div style="display:flex;gap:8px;flex-wrap:wrap" data-chips></div>
            </div>
            <div data-table style="margin-top:12px">${skelLines(6, 28)}</div>
          </section>
        </div>
        <div class="savebar" data-savebar hidden>
          <span data-savecount></span><span class="spacer" style="flex:1"></span>
          <button type="button" class="btn ghost" data-discard>ยกเลิก</button>
          <button type="button" class="btn primary" data-save>${icon('check')}บันทึกราคา</button>
        </div>
        <datalist id="ps-units">${PACK_UNITS.map((u) => html`<option value="${u}"></option>`)}</datalist>
      </div>`);
    const q = $('[data-page-search]', root);
    q.addEventListener('input', () => { st.q = q.value.trim().toLowerCase(); renderTable(); });
    $('[data-chips]', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-f]'); if (!b) return;
      st.f = b.dataset.f; setParams({ f: st.f === 'all' ? '' : st.f }); renderChips(); renderTable();
    });
    $('[data-import]', root).onclick = openImport;
    $('[data-discard]', root).onclick = () => { st.edit = {}; renderTable(); renderSavebar(); };
    $('[data-save]', root).onclick = savePrices;
    bindSites();
    bindTable();
    await load();
  },
  unmount() { st = null; },
};

/* ---------------- data ---------------- */
async function load() {
  try {
    const [meds, sites] = await Promise.all([api.listMedicines({ refresh: true }), mt.getProcSites()]);
    if (!st) return;
    st.meds = meds; st.sites = sites; st.draft = sites.map((s) => ({ ...s })); st.err = false;
  } catch (e) { console.error(e); if (st) st.err = true; }
  if (!st) return;
  renderSub(); renderSites(); renderChips(); renderTable(); renderSavebar();
}

function renderSub() {
  const act = (st.meds || []).filter((m) => m.active);
  const priced = act.filter((m) => m.purchase.price != null).length;
  $('[data-sub]', root).textContent = st.err ? 'โหลดข้อมูลไม่สำเร็จ' : `${st.sites.length} site · ยาใช้งานอยู่ ${act.length} รายการ`;
  $('[data-psub]', root).textContent = st.meds ? `ตั้งราคาแล้ว ${priced} / ${act.length}` : '';
}

/* ---------------- site ---------------- */
const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
function newSiteId(name) {
  const used = new Set(st.draft.map((s) => s.id));
  let base = slug(name) || 'site', id = base, n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}
const sitesDirty = () => JSON.stringify(st.draft) !== JSON.stringify(st.sites);

function renderSites() {
  const box = $('[data-sites]', root);
  if (st.err) { box.innerHTML = String(emptyState({ ic: 'wifiOff', title: 'โหลดไม่สำเร็จ', err: true, cls: 'sm', action: html`<button class="btn" type="button" data-reload>${icon('refresh')}ลองอีกครั้ง</button>` })); return; }
  const last = st.draft.length - 1;
  box.innerHTML = String(html`
    <ol class="ps-site-list">
      ${st.draft.map((s, i) => html`
        <li class="ps-site${s.hq ? ' hq' : ''}">
          <input class="input" value="${s.name}" aria-label="ชื่อ site ลำดับ ${i + 1}" data-sname="${i}">
          <label class="ps-hq" title="site หลัก = มีสต็อก (HDQ)"><input type="radio" name="ps-hq" data-hq="${i}"${s.hq ? ' checked' : ''}>หลัก</label>
          <button type="button" class="btn icon sm ghost" aria-label="เลื่อน ${s.name} ขึ้น" data-move="${i}" data-dir="-1"${i === 0 ? ' disabled' : ''}>${icon('arrowUp', 'sm')}</button>
          <button type="button" class="btn icon sm ghost" aria-label="เลื่อน ${s.name} ลง" data-move="${i}" data-dir="1"${i === last ? ' disabled' : ''}>${icon('arrowDown', 'sm')}</button>
          <button type="button" class="btn icon sm ghost" aria-label="ลบ ${s.name}" data-del="${i}"${s.hq ? ' disabled' : ''}>${icon('trash', 'sm')}</button>
        </li>`)}
    </ol>
    <form class="ps-add" data-addsite>
      <input class="input" placeholder="ชื่อ site ใหม่" aria-label="ชื่อ site ใหม่" data-newsite>
      <button type="submit" class="btn">${icon('plus')}เพิ่ม</button>
    </form>
    <div class="ps-site-f">
      <span class="small muted" data-site-msg>${sitesDirty() ? 'ยังไม่ได้บันทึก' : ''}</span>
      <button type="button" class="btn ghost sm" data-site-reset${sitesDirty() ? '' : ' disabled'}>ยกเลิก</button>
      <button type="button" class="btn primary sm" data-site-save${sitesDirty() ? '' : ' disabled'}>บันทึก site</button>
    </div>`);
}
function bindSites() {
  const box = $('[data-sites]', root);
  const paintDirty = () => {
    const d = sitesDirty();
    $('[data-site-msg]', box).textContent = d ? 'ยังไม่ได้บันทึก' : '';
    $('[data-site-save]', box).disabled = !d; $('[data-site-reset]', box).disabled = !d;
  };
  box.addEventListener('input', (e) => {
    const i = e.target.dataset.sname; if (i === undefined) return;
    st.draft[+i].name = e.target.value; paintDirty();
  });
  box.addEventListener('change', (e) => {
    const i = e.target.dataset.hq; if (i === undefined) return;
    st.draft.forEach((s, k) => { s.hq = k === +i; }); renderSites();
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = $('[data-newsite]', box), name = inp.value.trim();
    if (!name) { inp.focus(); return; }
    st.draft.push({ id: newSiteId(name), name, hq: false });
    renderSites(); $('[data-newsite]', box).focus();
  });
  box.addEventListener('click', async (e) => {
    if (e.target.closest('[data-reload]')) { load(); return; }
    const mv = e.target.closest('[data-move]');
    if (mv) {
      const i = +mv.dataset.move, j = i + +mv.dataset.dir;
      [st.draft[i], st.draft[j]] = [st.draft[j], st.draft[i]];
      renderSites(); $(`[data-move="${j}"][data-dir="${mv.dataset.dir}"]`, box)?.focus();
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      const s = st.draft[+del.dataset.del];
      if (!await confirmDialog({ title: `ลบ site "${s.name}"?`, message: 'ใบสั่งยาที่ส่งไปแล้วยังเก็บรายชื่อ site ของรอบนั้นไว้ ส่วนใบสั่งยาที่ยังไม่ส่ง จำนวนของ site นี้จะไม่ถูกนำไปใช้', okText: 'ลบ', danger: true })) return;
      st.draft.splice(+del.dataset.del, 1); renderSites();
      return;
    }
    if (e.target.closest('[data-site-reset]')) { st.draft = st.sites.map((s) => ({ ...s })); renderSites(); return; }
    const sv = e.target.closest('[data-site-save]');
    if (sv) {
      busy(sv, true, 'กำลังบันทึก');
      try {
        st.sites = await mt.saveProcSites(st.draft, session.staff);
        st.draft = st.sites.map((s) => ({ ...s }));
        toast('บันทึกรายชื่อ site แล้ว', `${st.sites.length} site`);
        renderSites(); renderSub();
      } catch (err) { console.error(err); busy(sv, false); toast('บันทึกไม่สำเร็จ', err.code === 'invalid' ? err.message : 'ลองอีกครั้ง', 'err'); }
    }
  });
}

/* ---------------- ราคา ---------------- */
function shown() {
  return (st.meds || [])
    .filter((m) => (st.f === 'inactive' ? !m.active : m.active))
    .filter((m) => st.f !== 'noprice' || m.purchase.price == null)
    .filter((m) => !st.q || (m.name || '').toLowerCase().includes(st.q) || (m.purchase.orderName || '').toLowerCase().includes(st.q))
    .sort((a, b) => (a.type || '').localeCompare(b.type || '') || (a.purchase.seq ?? 1e9) - (b.purchase.seq ?? 1e9) || (a.name || '').localeCompare(b.name || ''));
}
function renderChips() {
  const meds = st.meds || [];
  const n = { all: meds.filter((m) => m.active).length, noprice: meds.filter((m) => m.active && m.purchase.price == null).length, inactive: meds.filter((m) => !m.active).length };
  $('[data-chips]', root).innerHTML = String(html`${FILTERS.map((f) => html`<button type="button" class="fchip sm${st.f === f.id ? ' on' : ''}" aria-pressed="${st.f === f.id}" data-f="${f.id}">${f.label} <b>${n[f.id]}</b></button>`)}`);
}
const val = (m, k) => (st.edit[m.id] && k in st.edit[m.id] ? st.edit[m.id][k] : k === 'price' ? numOrBlank(m.purchase.price) : String(m.purchase[k] ?? ''));
function renderTable() {
  const box = $('[data-table]', root);
  if (st.err) { box.innerHTML = String(emptyState({ ic: 'wifiOff', title: 'โหลดข้อมูลยาไม่สำเร็จ', err: true, action: html`<button class="btn" type="button" data-reload>${icon('refresh')}ลองอีกครั้ง</button>` })); return; }
  if (!st.meds) return;
  const list = shown();
  if (!list.length) { box.innerHTML = String(emptyState({ ic: 'pill', title: st.q ? 'ไม่พบยาที่ค้นหา' : st.f === 'noprice' ? 'ตั้งราคาครบทุกรายการแล้ว' : 'ไม่มีรายการ', cls: 'sm' })); return; }
  let type = null;
  box.innerHTML = String(html`
    <div class="scroll-x">
      <table class="table ps-t">
        <thead><tr><th>ยาในคลัง</th><th>ชื่อในใบสั่ง</th><th>หน่วยสั่ง</th><th>ขนาดบรรจุ</th><th class="r">ราคา / หน่วยสั่ง</th></tr></thead>
        <tbody>${list.map((m) => {
          const grp = m.type !== type ? html`<tr class="grp"><td colspan="5">${m.type || 'ไม่ระบุประเภท'}</td></tr>` : '';
          type = m.type;
          return html`${grp}<tr data-row="${m.id}" class="${st.edit[m.id] ? 'dirty' : ''}">
            <td><div class="ps-name">${m.name}</div><div class="small muted">หน่วยสต็อก ${m.unit || '-'}</div></td>
            <td><input class="input" data-k="orderName" value="${val(m, 'orderName')}" placeholder="${m.name}" aria-label="ชื่อในใบสั่ง ${m.name}"></td>
            <td><input class="input ps-unit" data-k="packUnit" value="${val(m, 'packUnit')}" placeholder="${m.unit || ''}" list="ps-units" aria-label="หน่วยสั่ง ${m.name}"></td>
            <td><div class="ps-pack"><span class="small muted">1 =</span><input class="input ps-num" data-k="packSize" inputmode="numeric" value="${val(m, 'packSize')}" aria-label="ขนาดบรรจุ ${m.name}"><span class="small muted">${m.unit || ''}</span></div></td>
            <td class="r"><input class="input ps-num ps-price" data-k="price" inputmode="decimal" value="${val(m, 'price')}" placeholder="—" aria-label="ราคา ${m.name}"></td>
          </tr>`;
        })}</tbody>
      </table>
    </div>`);
}
function bindTable() {
  const box = $('[data-table]', root);
  box.addEventListener('click', (e) => { if (e.target.closest('[data-reload]')) load(); });
  box.addEventListener('input', (e) => {
    const k = e.target.dataset.k, tr = e.target.closest('[data-row]');
    if (!k || !tr) return;
    const m = st.meds.find((x) => x.id === tr.dataset.row);
    const ed = (st.edit[m.id] ||= {});
    ed[k] = e.target.value;
    const same = ['orderName', 'packUnit', 'packSize', 'price'].every((f) => !(f in ed) || ed[f].trim() === (f === 'price' ? numOrBlank(m.purchase.price) : String(m.purchase[f] ?? '')));
    if (same) delete st.edit[m.id];
    tr.classList.toggle('dirty', !!st.edit[m.id]);
    renderSavebar();
  });
}
function renderSavebar() {
  const n = Object.keys(st.edit).length;
  $('[data-savebar]', root).hidden = !n;
  $('[data-savecount]', root).textContent = `แก้ไขราคา ${n} รายการ`;
}
async function savePrices() {
  const btn = $('[data-save]', root);
  const ids = Object.keys(st.edit);
  busy(btn, true, 'กำลังบันทึก');
  const failed = [];
  for (const id of ids) {
    const m = st.meds.find((x) => x.id === id);
    const info = { ...m.purchase, ...Object.fromEntries(Object.entries(st.edit[id]).map(([k, v]) => [k, v.trim()])) };
    try { m.purchase = await api.updatePurchaseInfo(id, info, session.staff); delete st.edit[id]; }
    catch (e) { console.error(e); failed.push(`${m.name}: ${e.code === 'invalid' ? e.message : 'บันทึกไม่สำเร็จ'}`); }
  }
  busy(btn, false);
  renderSub(); renderChips(); renderTable(); renderSavebar();
  if (failed.length) toast(`บันทึกไม่สำเร็จ ${failed.length} รายการ`, failed.slice(0, 3).join(' · '), 'err', 8000);
  else toast('บันทึกราคาแล้ว', `${ids.length} รายการ`);
}

/* ---------------- นำเข้าจาก Excel ---------------- */
function openImport() {
  if (!st.meds) return;
  if (Object.keys(st.edit).length) { toast('บันทึกหรือยกเลิกการแก้ราคาก่อน', '', 'warn'); return; }
  const meds = st.meds;
  const byId = new Map(meds.map((m) => [m.id, m]));
  const medOpts = [...meds].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const types = [...new Set(meds.map((m) => m.type).filter(Boolean))].sort();
  const S = { rows: null, file: '', view: 'check' };
  const dupIds = () => {
    const c = {};
    S.rows.filter((r) => r.include && r.medId && r.medId !== '__new').forEach((r) => { c[r.medId] = (c[r.medId] || 0) + 1; });
    return new Set(Object.keys(c).filter((k) => c[k] > 1));
  };
  const statusOf = (r, dups) => {
    if (r.include && dups.has(r.medId)) return ['danger', 'ซ้ำ'];
    if (r.medId === '__new') return ['info', 'ยาใหม่'];
    if (!r.medId) return ['warn', 'ไม่พบ'];
    if (r.status === 'exact') return ['ok', 'ตรง'];
    if (r.status === 'near') return ['caution', 'ใกล้เคียง'];
    return ['navy', 'เลือกเอง'];
  };
  const needsCheck = (r, dups) => r.status !== 'exact' || r.medId === '__new' || dups.has(r.medId);

  openLayer({
    size: 'xl',
    content: html`
      <div class="modal-h"><h2>นำเข้าราคาจาก Excel</h2><button type="button" class="btn icon ghost" aria-label="ปิด" data-close>${icon('x')}</button></div>
      <div class="modal-b" style="display:flex;flex-direction:column;gap:14px" data-ib>
        <label class="field" style="max-width:520px"><span class="label">ไฟล์ขออนุมัติซื้อยา (.xlsx)</span><input type="file" class="input" accept=".xlsx" data-file style="padding-top:7px"></label>
        <p class="small muted">อ่านชีต Price: ชื่อยา หมวด และราคา (Price Samrong) แล้วจับคู่กับยาในคลัง ขนาดบรรจุเดาจากท้ายชื่อ เช่น "10 tabs" "1x100 pcs" · ตรวจและแก้ได้ก่อนบันทึก ยาที่ไม่ได้ติ๊กจะไม่ถูกเปลี่ยน</p>
        <div data-iresult></div>
      </div>
      <div class="modal-f">
        <span class="small muted" style="margin-right:auto" data-isum></span>
        <button type="button" class="btn ghost" data-close>ยกเลิก</button>
        <button type="button" class="btn primary" data-iok disabled>${icon('check')}ยืนยันนำเข้า</button>
      </div>`,
    onMount: (box, close) => {
      const q = (s) => box.querySelector(s);
      const paint = () => {
        const out = q('[data-iresult]');
        if (!S.rows) { out.innerHTML = ''; return; }
        const dups = dupIds();
        const cnt = { exact: 0, near: 0, none: 0 };
        S.rows.forEach((r) => { cnt[r.status]++; });
        const check = S.rows.filter((r) => needsCheck(r, dups)).length;
        const list = S.view === 'check' ? S.rows.filter((r) => needsCheck(r, dups)) : S.rows;
        out.innerHTML = String(html`
          <div class="ps-note${cnt.none || dups.size ? ' warn' : ''}" role="status">${icon('info')}<span>${S.file}: ${S.rows.length} รายการ · ตรง ${cnt.exact} · ใกล้เคียง ${cnt.near} · ไม่พบ ${cnt.none}${dups.size ? html` · <b>เลือกยาซ้ำ ${dups.size} รายการ</b>` : ''} — รายการที่ไม่พบให้เลือกยาในคลังเอง หรือเพิ่มเป็นยาใหม่ (คงเหลือ 0)</span></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="fchip sm${S.view === 'check' ? ' on' : ''}" data-view="check" aria-pressed="${S.view === 'check'}">ต้องตรวจ <b>${check}</b></button>
            <button type="button" class="fchip sm${S.view === 'all' ? ' on' : ''}" data-view="all" aria-pressed="${S.view === 'all'}">ทั้งหมด <b>${S.rows.length}</b></button>
          </div>
          ${list.length ? html`<div class="scroll-x"><table class="table ps-t ps-imp">
            <thead><tr><th><span class="sr">นำเข้า</span></th><th>ชื่อใน Excel</th><th>ยาในคลัง</th><th>หน่วยสั่ง</th><th>ขนาดบรรจุ</th><th class="r">ราคา</th><th>สถานะ</th></tr></thead>
            <tbody>${list.map((r) => {
              const med = byId.get(r.medId), [tone, label] = statusOf(r, dups);
              const unit = r.medId === '__new' ? r.newUnit : med?.unit || '';
              return html`<tr data-k="${r.key}" class="${r.include ? '' : 'off'}">
                <td><input type="checkbox" aria-label="นำเข้า ${r.excelName}" data-f="include"${r.include ? ' checked' : ''}></td>
                <td><div class="ps-name">${r.excelName}</div><div class="small muted">${r.category || ''} · ลำดับ ${r.seq}</div></td>
                <td style="min-width:240px">
                  <select class="input" data-f="medId" aria-label="ยาในคลังของ ${r.excelName}">
                    <option value=""${r.medId ? '' : ' selected'}>— เลือกยา —</option>
                    <option value="__new"${r.medId === '__new' ? ' selected' : ''}>+ เพิ่มเป็นยาใหม่ (คงเหลือ 0)</option>
                    ${medOpts.map((m) => html`<option value="${m.id}"${m.id === r.medId ? ' selected' : ''}>${m.name}${m.active ? '' : ' (Inactive)'}</option>`)}
                  </select>
                  ${r.medId === '__new' ? html`<div class="ps-new">
                    <input class="input" data-f="newName" value="${r.newName}" aria-label="ชื่อยาใหม่" placeholder="ชื่อยาในคลัง">
                    <input class="input ps-unit" data-f="newUnit" value="${r.newUnit}" aria-label="หน่วยสต็อกของยาใหม่" placeholder="หน่วยสต็อก" list="ps-units">
                    <select class="input" data-f="newType" aria-label="ประเภทของยาใหม่">${[...new Set([r.newType, ...types])].filter(Boolean).map((t) => html`<option${t === r.newType ? ' selected' : ''}>${t}</option>`)}</select>
                  </div>` : ''}
                </td>
                <td><input class="input ps-unit" data-f="packUnit" value="${r.packUnit}" list="ps-units" aria-label="หน่วยสั่ง ${r.excelName}"></td>
                <td><div class="ps-pack"><span class="small muted">1 =</span><input class="input ps-num" data-f="packSize" inputmode="numeric" value="${r.packSize}" aria-label="ขนาดบรรจุ ${r.excelName}"><span class="small muted">${unit}</span></div></td>
                <td class="r"><input class="input ps-num ps-price" data-f="price" inputmode="decimal" value="${numOrBlank(r.price)}" placeholder="—" aria-label="ราคา ${r.excelName}">${r.oldPrice != null && Number(r.price) !== r.oldPrice ? html`<div class="small muted">เดิม ${baht(r.oldPrice)}</div>` : ''}</td>
                <td><span class="pill ${tone}">${label}</span></td>
              </tr>`;
            })}</tbody></table></div>` : html`<p class="muted">ไม่มีรายการที่ต้องตรวจ — ดูทั้งหมดได้ที่ "ทั้งหมด"</p>`}`);
        paintSum();
      };
      const paintSum = () => {
        if (!S.rows) return;
        const inc = S.rows.filter((r) => r.include);
        const ready = inc.filter((r) => r.medId);
        const dups = dupIds();
        const newN = ready.filter((r) => r.medId === '__new').length;
        const missing = inc.length - ready.length;
        q('[data-isum]').textContent = `จะบันทึก ${ready.length} รายการ${newN ? ` · เพิ่มยาใหม่ ${newN}` : ''}${missing ? ` · ติ๊กไว้แต่ยังไม่เลือกยา ${missing}` : ''}${dups.size ? ' · มียาที่เลือกซ้ำ' : ''}`;
        q('[data-iok]').disabled = !ready.length || dups.size > 0 || missing > 0;
      };
      q('[data-file]').onchange = async (e) => {
        const f = e.target.files[0]; if (!f) return;
        q('[data-iresult]').innerHTML = String(html`<div style="display:flex;flex-direction:column;gap:8px">${skelLines(4, 24)}</div>`);
        try {
          const ExcelJS = await need('ExcelJS');
          const { items } = await readWorkbook(f, ExcelJS);
          if (!items.length) throw Object.assign(new Error('ไม่พบรายการยาในไฟล์'), { code: 'format' });
          S.rows = buildImportRows(items, meds); S.file = f.name; S.view = 'check';
          paint();
        } catch (err) {
          console.error(err); S.rows = null;
          q('[data-iresult]').innerHTML = String(html`<div class="alertbar" role="alert">${icon('alertCircle')}อ่านไฟล์ไม่สำเร็จ: ${err.code === 'format' ? err.message : 'ตรวจว่าเป็นไฟล์ .xlsx แบบใบขออนุมัติซื้อยา'}</div>`);
          q('[data-iok]').disabled = true; q('[data-isum]').textContent = '';
        }
      };
      box.addEventListener('click', (e) => { const v = e.target.closest('[data-view]'); if (v) { S.view = v.dataset.view; paint(); } });
      const rowOf = (t) => { const tr = t.closest('[data-k]'); return tr && S.rows.find((r) => r.key === tr.dataset.k); };
      box.addEventListener('input', (e) => {
        const f = e.target.dataset.f, r = f && rowOf(e.target);
        if (!r || f === 'include' || f === 'medId' || f === 'newType') return;
        r[f] = e.target.value;
        paintSum();
      });
      box.addEventListener('change', (e) => {
        const f = e.target.dataset.f, r = f && rowOf(e.target);
        if (!r) return;
        if (f === 'include') { r.include = e.target.checked; e.target.closest('tr').classList.toggle('off', !r.include); paint(); }
        else if (f === 'medId') {
          r.medId = e.target.value; r.include = !!r.medId; r.status = r.medId ? (r.medId === '__new' ? r.status : 'picked') : 'none';
          const med = byId.get(r.medId);
          r.oldPrice = med?.purchase?.price ?? null;
          if (med) Object.assign(r, guessPack(r.excelName, med.unit));
          paint();
          box.querySelector(`[data-k="${r.key}"] [data-f="${r.medId === '__new' ? 'newName' : 'medId'}"]`)?.focus();
        } else if (f === 'newType') r.newType = e.target.value;
      });
      q('[data-iok]').onclick = async () => {
        const rows = S.rows.filter((r) => r.include && r.medId);
        const bad = [];
        const names = new Set(meds.map((m) => (m.name || '').trim().toLowerCase()));
        for (const r of rows) {
          const ps = String(r.packSize).trim(), pr = String(r.price ?? '').trim();
          if (!/^\d+$/.test(ps) || Number(ps) < 1) bad.push(`${r.excelName}: ขนาดบรรจุต้องเป็นจำนวนเต็มตั้งแต่ 1`);
          if (pr !== '' && !(Number(pr) >= 0)) bad.push(`${r.excelName}: ราคาไม่ถูกต้อง`);
          if (r.medId === '__new') {
            const n = String(r.newName || '').trim().toLowerCase();
            if (!n) bad.push(`${r.excelName}: ยาใหม่ต้องมีชื่อ`);
            else if (names.has(n)) bad.push(`${r.excelName}: มียาชื่อ "${r.newName.trim()}" ในคลังแล้ว ให้เลือกยานั้นแทน`);
            else names.add(n);
          }
        }
        if (bad.length) { toast('ตรวจข้อมูลก่อนนำเข้า', bad.slice(0, 3).join(' · '), 'err', 9000); return; }
        const btn = q('[data-iok]');
        const failed = [];
        let done = 0, added = 0;
        busy(btn, true, `กำลังบันทึก 0/${rows.length}`);
        for (const r of rows) {
          try {
            let id = r.medId;
            if (id === '__new') { id = await api.addMedicine({ name: r.newName, type: r.newType, unit: r.newUnit }, session.staff); added++; r.medId = id; }
            await api.updatePurchaseInfo(id, { price: String(r.price ?? '').trim(), packUnit: r.packUnit, packSize: String(r.packSize).trim(), orderName: r.excelName, seq: r.seq }, session.staff);
            done++;
          } catch (err) { console.error(err); failed.push(`${r.excelName}: ${err.message}`); }
          btn.innerHTML = String(html`<span class="spin" style="width:16px;height:16px;border-top-color:currentColor"></span>กำลังบันทึก ${done + failed.length}/${rows.length}`);
        }
        close();
        if (failed.length) toast(`นำเข้า ${done} รายการ · ไม่สำเร็จ ${failed.length}`, failed.slice(0, 3).join(' · '), 'err', 10000);
        else toast('นำเข้าราคาแล้ว', `${done} รายการ${added ? ` · เพิ่มยาใหม่ ${added}` : ''}`);
        load();
      };
    },
  });
}
