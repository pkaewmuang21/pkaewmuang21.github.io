// หน้า "Task Center" — #/tasks?tab=history&type=<kind>&id=<taskId>
// หน้า "งานประสานงาน" — #/coordination?tab=history&id=<id> (ใช้โค้ดเดียวกัน mode = 'coord' · แยกเมนูจาก Task Center)
// งาน: Referral Follow-up (ติ๊กส่งต่อในบันทึกการรักษา) + งานยา Task 2 (tasks-med.js): Stock Inspection / Inventory Alert / Procurement
//      + งานประสานงาน Task 3 (tasks-coord.js): Main Coordination Card + Reminder (แยกจาก Card)
import { html, icon, $, emptyState, toast, busy, confirmDialog, skelLines } from '../core/ui.js';
import { session } from '../core/session.js';
import { href, setParams } from '../core/router.js';
import { dateShort, dateChip, time, toDate, ymd, num } from '../core/format.js';
import { onTasks, retryTasks } from '../core/task-store.js';
import { refreshMedTasks } from '../data/med-tasks.js';
import { FOLLOWUP_WORKING_DAYS } from '../config.js';
import * as api from '../data/api.js';
import { medCardHtml, renderMedPanel, MED_KINDS, KIND_LABEL } from './tasks-med.js';
import { coordCardHtml, renderCoordPanel, openCoordForm } from './tasks-coord.js';
import { reminderOf } from '../data/coord.js';

// งานประสานงานสร้างที่เมนู Coordination Management แต่แสดงใน Task Center ด้วยทุกกรณี (Card + Reminder + ประวัติ)
// ไอคอนการ์ดตัวกรองแต่ละประเภท (สีตาม .k-<kind> ใน app.css)
const KIND_IC = { '': 'list', referral: 'ambulance', quarterly: 'clipboardCheck', alert: 'alert', procurement: 'medBag', coordination: 'chat' };
const KINDS = [['', 'ทั้งหมด'], ['referral', 'Referral Follow-up'], ...MED_KINDS.map((k) => [k, KIND_LABEL[k]]), ['coordination', 'Coordination']];

const STATUS = {
  pending: ['Pending Follow-up', 'c-mute'],
  completed: ['Completed', 'c-ok'],
  exception: ['Not Available', 'c-warn'],
};
const NOT_ATTENDED = 'Patient Did Not Attend';

let root, st, cleanup = [];

const view = (mode) => ({
  mount(el, params) { mount(el, params, mode); },
  update(params) { mount(root, params, mode); },
  unmount() { cleanup.forEach((fn) => fn()); cleanup = []; },
});
export default view('tasks');
export const coordinationView = view('coord');

function mount(el, params, mode) {
    root = el;
    cleanup.forEach((fn) => fn()); cleanup = [];
    st = { mode, tab: params.tab === 'history' ? 'history' : 'active', kind: KINDS.some(([k]) => k && k === params.type) ? params.type : '', sel: params.id || null, form: null, emp: new Map(), items: null, err: null, saving: false };
    root.innerHTML = String(html`
      <div class="page tkc">
        <div class="page-head">
          ${mode === 'coord' ? html`<div><h1>Coordination Management</h1><p>Equipment · Hospital · Internal Company Coordination</p></div>`
            : html`<div><h1>Task Center</h1><p>งานติดตามของ location ${session.staff.location || '-'}</p></div>`}
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <div class="seg" role="tablist" aria-label="มุมมอง" data-tabs>
              <button type="button" role="tab" data-t="active">กำลังติดตาม <b data-n-active></b></button>
              <button type="button" role="tab" data-t="history">ประวัติ</button>
            </div>
            ${mode === 'coord' ? html`<button type="button" class="btn primary" data-new-co>${icon('plus')}สร้างงานประสานงาน</button>` : ''}
          </div>
        </div>
        <div class="tkc-kinds" data-kinds></div>
        <div data-med-err></div>
        <div class="tk-wrap"><div class="tk-list" data-list></div><div data-panel style="display:contents"></div></div>
      </div>`);
    if (mode === 'coord') {
      $('[data-new-co]', root).onclick = () => openCoordForm(null, coordItems());
      openCoordForm.onCreated = (id) => { if (!root?.isConnected || st.mode !== 'coord') return; st.tab = 'active'; st.sel = id; sync(); render(); };
    }
    $('[data-tabs]', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]'); if (!b || b.dataset.t === st.tab) return;
      st.tab = b.dataset.t; st.sel = null; st.form = null; sync(); render();
    });
    $('[data-kinds]', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]'); if (!b) return;
      st.kind = b.dataset.k; sync(); render();
    });
    $('[data-list]', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-id]'); if (b) select(b.dataset.id);
      if (e.target.closest('[data-retry]')) retryTasks();
    });
    const setEmp = (list) => { st.emp = new Map(list.map((x) => [x.id, x])); if (root?.isConnected) render(); };
    api.getEmployees({ onPartial: setEmp }).then(setEmp).catch((e) => console.error('employees', e));
    const off = onTasks((s) => { st.items = s.items; st.err = s.err; st.medErr = s.medErr; st.coErr = s.coErr; render(); });
    cleanup.push(off);
    // เปิดหน้า → ตรวจสต็อกล่าสุด (อาจเปลี่ยนจากเครื่องอื่น/ระบบเดิม) · Card เปลี่ยนจะเข้ามาทาง onTasks
    if (mode !== 'coord') {
      refreshMedTasks().then(() => {
        const k = (st.items || []).find((x) => x.id === st.sel)?.kind;
        if (root?.isConnected && st.mode !== 'coord' && MED_KINDS.includes(k)) renderPanel(); // ค่าแนะนำในรอบจัดซื้อ
      });
    }
}

function sync() { setParams({ tab: st.tab === 'history' ? 'history' : '', type: st.kind, id: st.sel || '' }); }
// mode 'coord' = เฉพาะงานประสานงาน · Task Center = งานอื่นทั้งหมด
const ofKind = (t) => (st.mode === 'coord' ? t.kind === 'coordination' : !st.kind || t.kind === st.kind);
const coordItems = () => (st.items || []).filter((t) => t.kind === 'coordination');
/** Reminder ที่ถึงวันแล้ว ของงานประสานงานที่ยังไม่ปิด — วันนัดเก่าก่อน */
const dueReminders = () => coordItems().filter((t) => t.status === 'pending').map((t) => ({ t, rem: reminderOf(t) })).filter((x) => x.rem).sort((a, b) => a.rem.date.localeCompare(b.rem.date));

const today = () => ymd(new Date());
// procurement ที่ส่งฝ่ายจัดซื้อแล้ว (rawStatus 'sent') ไม่นับว่าเลยกำหนด — รอรับยา / จ่ายให้ site
const isSent = (t) => t.rawStatus === 'sent';
const isLate = (t) => t.status === 'pending' && !isSent(t) && t.dueDate && t.dueDate <= today();
const empOf = (t) => st.emp.get(t.empId);
const cnOf = (t) => (empOf(t)?.cn ? `CN ${empOf(t).cn}` : 'CN …');
const hasExp = (v) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v));

/** ปิดเป็น Completed ได้หรือยัง (ได้ข้อมูล/ติ๊กไม่มีข้อมูลครบ หรือ ติดตามแล้วผู้รับบริการไม่ได้ไป รพ.) — ปิดเป็น Not Available (Exception) ผู้ใช้กดเองได้ทุกเมื่อ */
function assess(x) {
  // ติ๊ก "ไม่มีข้อมูล" = ได้คำตอบแล้วว่า รพ. ไม่มีข้อมูลช่องนั้น → นับว่าครบ ปิด Complete ได้
  const dxKnown = !!x.diagnosisNA || String(x.diagnosis || '').trim() !== '';
  const expKnown = !!x.expenseNA || hasExp(x.expense);
  const canDone = !!x.notAttended || (dxKnown && expKnown);
  const missing = !dxKnown && !expKnown ? 'Diagnosis และค่าใช้จ่าย' : !dxKnown ? 'Diagnosis' : 'ค่าใช้จ่าย';
  // คำแนะนำในกล่อง (บรรทัดละ 1 ข้อความ) — ข้อความคงที่ ไม่เปลี่ยนตามช่องที่กรอก
  const sug = x.notAttended ? ['done', [`${NOT_ATTENDED} — ติดตามแล้ว`, 'กด Complete เพื่อปิดงาน']]
    : ['pend', ['ติดต่อครบ 2 ครั้งแล้วยังไม่ได้ ให้เลือก Not Available']];
  return { dxKnown, expKnown, canDone, missing, sug };
}
const fromDoc = (t) => ({ id: t.id, notAttended: !!t.notAttended, diagnosis: t.diagnosis || '', diagnosisNA: !!t.diagnosisNA, expense: t.expense ?? '', expenseNA: t.expenseStatus === 'na' });

/* ---------------- render ---------------- */
function render() {
  if (!root?.isConnected) return;
  const items = st.items || [];
  const pending = items.filter((t) => t.status === 'pending');
  $('[data-n-active]', root).textContent = st.items ? pending.filter(ofKind).length : '';
  $('[data-kinds]', root).innerHTML = st.mode === 'coord' ? '' : String(html`${KINDS.map(([k, label]) => html`<button type="button" class="dtile tkc-k k-${k || 'all'}${st.kind === k ? ' on' : ''}" data-k="${k}" aria-pressed="${st.kind === k}"><span class="ti">${icon(KIND_IC[k])}</span><span class="tl">${label}</span><b class="tv">${st.items ? pending.filter((t) => !k || t.kind === k).length : '–'}</b></button>`)}`);
  $('[data-med-err]', root).innerHTML = String(html`${st.medErr && st.mode !== 'coord' ? html`<p class="hint err">${icon('alertCircle')}โหลดงานยาไม่สำเร็จ — ${api.errorText(st.medErr)}</p>` : ''}${st.coErr && st.mode === 'coord' ? html`<p class="hint err">${icon('alertCircle')}โหลดงานประสานงานไม่สำเร็จ — ${api.errorText(st.coErr)}</p>` : ''}`);
  root.querySelectorAll('[data-t]').forEach((b) => { b.classList.toggle('on', b.dataset.t === st.tab); b.setAttribute('aria-selected', b.dataset.t === st.tab); });
  renderList();
  renderPanel();
}

function renderList() {
  const box = $('[data-list]', root);
  if (st.err) { box.innerHTML = String(html`<div class="card">${emptyState({ ic: 'wifiOff', err: true, title: 'โหลดงานไม่สำเร็จ', text: api.errorText(st.err), action: html`<button class="btn" data-retry>${icon('refresh')}ลองอีกครั้ง</button>` })}</div>`); return; }
  if (!st.items) { box.innerHTML = String(html`<div class="card" style="padding:20px;display:flex;flex-direction:column;gap:12px">${skelLines(4, 20)}</div>`); return; }
  const groups = st.tab === 'active' ? activeGroups() : historyGroups();
  if (!groups.length) {
    box.innerHTML = String(html`<div class="card">${emptyState({ ic: 'clipboardCheck', title: st.tab === 'active' ? 'ไม่มีงานค้าง' : 'ยังไม่มีงานที่ปิดแล้ว', text: st.tab !== 'active' ? '' : st.mode === 'coord' ? 'กด “สร้างงานประสานงาน” เพื่อเริ่มบันทึกงานประสานงานใหม่' : 'Card จะขึ้นที่นี่เมื่อมีการส่งต่อ, Alert จากคลังยา หรือถึงรอบตรวจ/รอบจัดซื้อ' })}</div>`);
    return;
  }
  box.innerHTML = String(html`${groups.map((g, i) => html`
    <section class="dcard tk-group ${g.tone || 'g-n'}">
      <h2 class="sh"><i>${i + 1}</i>${g.label}<small>${g.items.length} งาน</small></h2>
      <div class="tk-grid">${g.items.map(cardHtml)}</div>
    </section>`)}`);
}

function activeGroups() {
  const pending = (st.items || []).filter((t) => t.status === 'pending' && ofKind(t)).sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')) || (toDate(a.createdAt) - toDate(b.createdAt)));
  const due = pending.filter((t) => t.dueDate && !isSent(t));
  const coord = pending.filter((t) => t.kind === 'coordination');
  // งานประสานงานที่ถึงวันติดตาม (Reminder) → ย้าย Card ตัวจริงขึ้นไปแสดงในกลุ่มที่ถึงวันแล้ว (ไม่สร้าง Card ซ้ำ)
  const remCards = (st.mode === 'coord' || !st.kind || st.kind === 'coordination' ? dueReminders() : []).map((x) => x.t);
  const remIds = new Set(remCards.map((t) => t.id));
  const rest = coord.filter((t) => !remIds.has(t.id)).sort((a, b) => (toDate(b.updatedAt) || 0) - (toDate(a.updatedAt) || 0));
  if (st.mode === 'coord') {
    const by = (s) => rest.filter((t) => t.coStatus === s);
    return [
      { label: 'ถึงวันติดตาม', tone: 'g-late', items: remCards },
      { label: 'In Progress', tone: 'g-co', items: by('in_progress') },
      { label: 'Waiting for Others', tone: 'g-soon', items: by('waiting') },
    ].filter((g) => g.items.length);
  }
  const G = [
    { label: 'ถึง Due Date แล้ว', tone: 'g-late', items: [...due.filter(isLate), ...remCards] },
    { label: 'ยังไม่ถึงกำหนด', tone: 'g-n', items: due.filter((t) => !isLate(t)) },
    { label: 'Inventory Alert รอตรวจสอบ', tone: 'g-alert', items: pending.filter((t) => !t.dueDate && t.kind !== 'coordination') },
    { label: 'ส่งฝ่ายจัดซื้อแล้ว · รอรับยาเข้า / จ่ายให้ site', tone: 'g-n', items: pending.filter(isSent) },
    { label: 'งานประสานงาน', tone: 'g-co', items: rest },
  ];
  return G.filter((g) => g.items.length);
}
function historyGroups() {
  const closed = (st.items || []).filter((t) => (t.status === 'completed' || t.status === 'exception') && ofKind(t))
    .sort((a, b) => (toDate(b.closedAt) || 0) - (toDate(a.closedAt) || 0));
  // จัดกลุ่มตามประเภทงาน (ลำดับเดียวกับตัวกรอง) · ในกลุ่มปิดล่าสุดอยู่หน้าสุด
  return KINDS.filter(([k]) => k).map(([k, label]) => ({ label, tone: 'g-n', items: closed.filter((t) => t.kind === k) }))
    .filter((g) => g.items.length);
}

function lines(t) {
  const dx = t.diagnosis ? [t.diagnosis, 'c-ok'] : t.diagnosisNA ? ['ไม่มีข้อมูล', 'c-mute'] : ['รอข้อมูล', 'c-wait'];
  const ex = hasExp(t.expense) ? [`฿${num(t.expense)}`, 'c-ok'] : t.expenseStatus === 'na' ? ['ไม่มีข้อมูล', 'c-mute'] : ['รอข้อมูล', 'c-wait'];
  if (t.notAttended) return [['ผู้รับบริการ', NOT_ATTENDED, 'c-warn'], ['Diagnosis', '—', 'c-mute']];
  return [['Diagnosis', ...dx], ['ค่าใช้จ่าย', ...ex]];
}

function cardHtml(t) {
  if (t.kind === 'coordination') return coordCardHtml(t, { selected: t.id === st.sel });
  if (t.kind !== 'referral') return medCardHtml(t, { selected: t.id === st.sel, late: isLate(t) });
  const closed = t.status !== 'pending';
  const a = assess(fromDoc(t));
  const foot = closed ? [`ปิด ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'}`, 'c-mute']
    : t.notAttended ? [`${NOT_ATTENDED} — พร้อมปิดงาน`, 'c-ok']
      : a.canDone ? ['✓ ข้อมูลครบ พร้อมปิดงาน', 'c-ok']
        : [`ยังรอ${a.missing}`, 'c-mute'];
  const late = isLate(t);
  return html`<button type="button" class="tk-card${!closed && late ? ' late' : ''}${t.id === st.sel ? ' on' : ''}" data-id="${t.id}" aria-pressed="${t.id === st.sel}">
    <span class="top-r"><span class="tk-type referral">Referral Follow-up</span>
      ${closed ? html`<span class="due ${STATUS[t.status][1]}">${t.status === 'completed' ? 'Completed' : 'Not Available'}</span>`
        : html`<span class="due${late ? ' late' : ''}" title="Due Date">${icon('calendar')}${dateChip(t.dueDate + 'T00:00')}</span>`}</span>
    <span class="ttl one">${cnOf(t)} · ${t.hospital || '-'}</span>
    ${lines(t).map(([k, v, c]) => html`<span class="ln"><span>${k}</span><span class="one ${c}">${v}</span></span>`)}
    <span class="ft ${foot[1]}">${foot[0]}</span>
  </button>`;
}

/* ---------------- panel ---------------- */
function select(id) {
  if (st.sel === id) return;
  st.sel = id;
  const t = (st.items || []).find((x) => x.id === id);
  st.form = t && t.status === 'pending' ? fromDoc(t) : null;
  sync(); render();
}

function renderPanel() {
  const box = $('[data-panel]', root);
  const t = (st.items || []).find((x) => x.id === st.sel);
  if (!t || (st.tab === 'active') !== (t.status === 'pending')) { box.innerHTML = ''; return; }
  if (t.kind === 'coordination') {
    return renderCoordPanel(box, t, {
      close: () => { st.sel = null; sync(); render(); },
      rerender: () => renderPanel(),
      all: coordItems,
    });
  }
  if (t.kind !== 'referral') {
    return renderMedPanel(box, t, {
      close: () => { st.sel = null; sync(); render(); },
      getTask: (id) => (st.items || []).find((x) => x.id === id),
      rerender: () => renderPanel(),
    });
  }
  if (t.status === 'pending' && (!st.form || st.form.id !== t.id)) st.form = fromDoc(t);
  const emp = empOf(t);
  const facts = [
    ['Referral Date', dateChip(t.referralDate + 'T00:00')],
    [`Due Date (${FOLLOWUP_WORKING_DAYS} วันทำการ)`, dateChip(t.dueDate + 'T00:00') + (t.dueCalendarOk === false ? ' *' : '')],
    ['การรักษาต้นทาง', `${dateShort(t.visitDate)} ${String(t.visitDate || '').slice(11, 16)}`],
    ['แผนก', emp?.department || '-'],
  ];
  const closed = t.status !== 'pending';
  box.innerHTML = String(html`
    <aside class="tk-panel" aria-label="รายละเอียดงาน">
      <div class="ph">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tk-type referral">Referral Follow-up</span><span class="small ${STATUS[t.status][1]}" style="font-weight:500">${STATUS[t.status][0]}</span></div>
          <h2 style="margin-top:4px">${cnOf(t)} · ${t.hospital || '-'}</h2>
          <a class="small" href="${href('patients', { q: emp?.cn || '', id: t.empId })}">ดูประวัติการรักษา</a>
        </div>
        <button type="button" class="btn icon ghost" aria-label="ปิดรายละเอียด" data-x>${icon('x')}</button>
      </div>
      <div class="facts">${facts.map(([k, v]) => html`<div><div class="k">${k}</div><div class="v num">${v}</div></div>`)}</div>
      ${t.dueCalendarOk === false ? html`<p class="small muted" style="padding:8px 18px 0">* ตอนสร้าง Card โหลดปฏิทินวันหยุดไม่ได้ — Due Date นับเฉพาะเสาร์-อาทิตย์</p>` : ''}
      ${closed ? closedBody(t) : openBody()}
    </aside>`);
  const aside = $('.tk-panel', box);
  $('[data-x]', aside).onclick = () => { st.sel = null; st.form = null; sync(); render(); };
  if (!closed) bindForm(aside, t);
}

function closedBody(t) {
  const rows = t.notAttended ? [['ผู้รับบริการ', NOT_ATTENDED]] : [];
  rows.push(['Hospital Diagnosis', t.diagnosis || (t.diagnosisNA ? 'ไม่มีข้อมูล' : '—')]);
  rows.push(['Hospital Expense', hasExp(t.expense) ? '฿' + num(t.expense) : t.expenseStatus === 'na' ? 'ไม่มีข้อมูล' : '—']);
  return html`
    <div class="pb">${rows.map(([k, v]) => html`<div><div class="small muted">${k}</div><div style="font-weight:500">${v}</div></div>`)}</div>
    <div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">${icon('lock', 'sm')}ปิดงาน ${dateShort(t.closedAt)} ${time(t.closedAt)} · ${t.closedBy || '-'} · อ่านอย่างเดียว</div>`;
}

function openBody() {
  const f = st.form;
  return html`
    <div class="pb">
      <label style="display:flex;gap:10px;align-items:center;min-height:40px;cursor:pointer"><input type="checkbox" data-na ${f.notAttended ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--warn)"><span><b style="font-weight:500">${NOT_ATTENDED}</b></span></label>
      ${f.notAttended ? '' : html`
        <div class="field">
          <div style="display:flex;align-items:center"><label class="label" for="tk-dx" style="flex:1">Hospital Diagnosis</label><label style="display:inline-flex;gap:6px;align-items:center;min-height:40px;font-size:13px;color:var(--ink-2);cursor:pointer"><input type="checkbox" data-dxna ${f.diagnosisNA ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--navy)">ไม่มีข้อมูล</label></div>
          <input id="tk-dx" class="input" data-dx value="${f.diagnosisNA ? '' : f.diagnosis}" ${f.diagnosisNA ? 'disabled' : ''} placeholder="กรอกตามที่ได้รับจากโรงพยาบาล">
          <span class="hint">(ไม่นำไปคำนวณสถิติโรค)</span>
        </div>
        <div class="field">
          <div style="display:flex;align-items:center"><label class="label" for="tk-exp" style="flex:1">Hospital Expense</label><label style="display:inline-flex;gap:6px;align-items:center;min-height:40px;font-size:13px;color:var(--ink-2);cursor:pointer"><input type="checkbox" data-expna ${f.expenseNA ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--navy)">ไม่มีข้อมูล</label></div>
          <input id="tk-exp" class="input num" data-exp inputmode="decimal" value="${f.expenseNA ? '' : f.expense}" ${f.expenseNA ? 'disabled' : ''} placeholder="ยอดจริงจากโรงพยาบาล (บาท)">
          <span class="hint err" data-exp-err hidden></span>
        </div>`}
      <div data-sug></div>
    </div>
    <div class="pf" data-actions></div>`;
}

function renderDynamic(aside) {
  const a = assess(st.form);
  $('[data-sug]', aside).innerHTML = String(html`<div class="tk-sug ${a.sug[0]}"><b style="font-weight:600">คำแนะนำ</b>${a.sug[1].map((l) => html`<br>${l}`)}</div>`);
  $('[data-actions]', aside).innerHTML = String(html`
    <button type="button" class="btn" data-act="save">บันทึกข้อมูล</button>
    ${st.form.notAttended ? '' : html`<button type="button" class="btn refer" data-act="exception">Not Available</button>`}
    <button type="button" class="btn primary" data-act="completed" ${a.canDone ? '' : 'disabled'} title="${a.canDone ? '' : 'ต้องกรอกหรือติ๊ก “ไม่มีข้อมูล” ทั้ง Hospital Diagnosis และ Hospital Expense ก่อน (หรือติ๊ก Patient Did Not Attend)'}">Complete</button>`);
}

function bindForm(aside, t) {
  const f = st.form;
  renderDynamic(aside);
  aside.addEventListener('change', (e) => {
    if (e.target.matches('[data-na]')) { f.notAttended = e.target.checked; renderPanel(); }
    if (e.target.matches('[data-dxna]')) { f.diagnosisNA = e.target.checked; if (f.diagnosisNA) f.diagnosis = ''; renderPanel(); }
    if (e.target.matches('[data-expna]')) { f.expenseNA = e.target.checked; if (f.expenseNA) f.expense = ''; renderPanel(); }
  });
  aside.addEventListener('input', (e) => {
    if (e.target.matches('[data-dx]')) f.diagnosis = e.target.value;
    if (e.target.matches('[data-exp]')) { e.target.value = e.target.value.replace(/[^\d.,]/g, ''); f.expense = e.target.value.replace(/,/g, ''); $('[data-exp-err]', aside).hidden = true; }
    renderDynamic(aside);
  });
  aside.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b || st.saving) return;
    await submit(aside, t, b.dataset.act === 'save' ? null : b.dataset.act, b);
  });
}

async function submit(aside, t, close, btn) {
  const f = st.form;
  if (!f.notAttended && !f.expenseNA && f.expense !== '' && isNaN(Number(f.expense))) {
    const er = $('[data-exp-err]', aside); er.textContent = 'ค่าใช้จ่ายต้องเป็นตัวเลข'; er.hidden = false; return;
  }
  if (close === 'completed' && !assess(f).canDone) return;
  if (close === 'exception' && f.notAttended) return;
  if (close) {
    const ok = await confirmDialog({
      title: `ปิดงานเป็น ${close === 'completed' ? 'Completed' : 'Not Available'} ?`,
      message: `${cnOf(t)} · ${t.hospital} — ปิดแล้ว Card ย้ายไปประวัติทันที แก้ไขหรือเปลี่ยนสถานะไม่ได้อีก`,
      okText: 'ยืนยันปิดงาน', danger: close === 'exception',
    });
    if (!ok) return;
  }
  // diagnosisNA / expenseStatus 'na' = ติ๊ก "ไม่มีข้อมูล" หรือปิดเป็น Not Available แล้วช่องนั้นว่าง (รายงานยังใช้ field เดิม)
  const exc = close === 'exception';
  const data = f.notAttended
    ? { diagnosis: t.diagnosis || '', diagnosisNA: !!t.diagnosisNA, expense: hasExp(t.expense) ? Number(t.expense) : null, expenseStatus: t.expenseStatus || 'pending', notAttended: true }
    : (() => {
      const dx = f.diagnosisNA ? '' : f.diagnosis.trim();
      const exp = !f.expenseNA && f.expense !== '' ? Number(f.expense) : null;
      return {
        diagnosis: dx, diagnosisNA: f.diagnosisNA || (!dx && exc),
        expense: exp, expenseStatus: exp !== null ? 'received' : f.expenseNA || exc ? 'na' : 'pending',
        notAttended: false,
      };
    })();
  st.saving = true;
  busy(btn, true, 'กำลังบันทึก...');
  try {
    await api.saveFollowup(t.id, data, close, session.staff);
    toast(close ? 'ปิดงานแล้ว' : 'บันทึกข้อมูลแล้ว', `${cnOf(t)} · ${close ? STATUS[close][0] : 'ยังติดตามต่อ'}`);
    if (close) { st.sel = null; st.form = null; sync(); }
  } catch (e) {
    console.error(e);
    toast(e.code === 'closed' ? 'Card นี้ปิดงานไปแล้ว' : 'บันทึกไม่สำเร็จ', e.code === 'closed' ? 'มีผู้ใช้อื่นปิดงานนี้ก่อน' : api.errorText(e), 'err', 6000);
  } finally {
    st.saving = false;
    render();
  }
}
