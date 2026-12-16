// Task 3 — Coordination Management ใน Task Center: card, Reminder, panel, ฟอร์มสร้าง/แก้ไข
import { html, icon, $, $$, toast, busy, confirmDialog, openLayer } from '../core/ui.js';
import { session } from '../core/session.js';
import { dateShort, dateChip, time, ymd } from '../core/format.js';
import * as api from '../data/api.js';
import * as co from '../data/coord.js';

export const COORD_LABEL = 'Coordination';
const ST_CLS = { in_progress: 'c-info', waiting: 'c-warn', completed: 'c-ok' };
const day = (s) => (s ? dateChip(`${s}T00:00`) : '-');
const errText = (e) => (e?.code === 'invalid' || e?.code === 'gone' ? e.message : e?.code === 'closed' ? 'งานนี้ปิดไปแล้ว' : api.errorText(e));

/* ---------------- card / reminder ---------------- */
export function coordCardHtml(t, { selected } = {}) {
  const ws = co.wsOf(t.workstream);
  const closed = t.coStatus === 'completed';
  const n = (t.followups || []).length;
  const next = co.nextFollowupOf(t);
  const rem = co.reminderOf(t);
  const foot = closed ? [`ปิด ${dateShort(t.completedAt)} ${time(t.completedAt)} · ${t.completedBy || '-'}`, 'c-mute']
    : rem ? [`ถึงวันติดตาม ${day(rem.date)}`, 'c-info']
      : next ? [`ติดตามครั้งถัดไป ${day(next)}`, 'c-mute']
        : [n ? `Follow-up ${n} ครั้ง · ล่าสุด ${day(co.lastFollowup(t).date)}` : 'ยังไม่มี Follow-up', 'c-mute'];
  return html`<button type="button" class="tk-card${rem ? ' remind' : ''}${selected ? ' on' : ''}" data-id="${t.id}" aria-pressed="${!!selected}">
    <span class="top-r"><span class="tk-type coordination">${ws?.short || COORD_LABEL}</span>
      <span class="due ${ST_CLS[t.coStatus] || 'c-mute'}">${co.CO_STATUS[t.coStatus] || '-'}</span></span>
    <span class="ttl one">${t.subject || '-'}</span>
    <span class="ln"><span>หน่วยงาน</span><span class="one">${t.party || '-'}</span></span>
    <span class="ln"><span>รหัส</span><span class="one num">${t.code || '-'} · สร้าง ${dateShort(t.createdAt)}</span></span>
    <span class="ft ${foot[1]}">${foot[0]}</span>
  </button>`;
}

/** Reminder แยกจาก Main Card — คลิกแล้วเปิดงานต้นทาง (ไม่ใช่ Card และไม่นับเป็นงาน) */
export function reminderHtml(t, rem, { selected } = {}) {
  return html`<button type="button" class="tk-rem${selected ? ' on' : ''}" data-id="${t.id}">
    <span class="ic">${icon('alarm')}</span>
    <span style="min-width:0;flex:1">
      <span class="one" style="display:block;font-weight:600">${t.subject}</span>
      <span class="small muted one" style="display:block">ติดตาม ${day(rem.date)} · ${t.code} · ${t.party}</span>
      <span class="small one" style="display:block;color:var(--ink-2)">จาก Follow-up ${day(rem.fu.date)}: ${rem.fu.action}</span>
    </span>
  </button>`;
}

/* ---------------- ฟอร์มสร้าง/แก้ไข Main Card ---------------- */
export function openCoordForm(t = null, all = []) {
  const editing = !!t, closed = t?.coStatus === 'completed';
  const f = { workstream: t?.workstream || '', subType: t?.subType || '', subject: t?.subject || '', description: t?.description || '', party: t?.party || '', dashActivity: t?.dashActivity || '', result: t?.result || '' };
  const parties = [...new Set(all.map((x) => x.party).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th'));
  openLayer({
    content: html`
      <div class="modal-h"><h2>${editing ? `แก้ไขงานประสานงาน · ${t.code}` : 'สร้างงานประสานงาน'}</h2><button type="button" class="btn icon ghost" aria-label="ปิด" data-close>${icon('x')}</button></div>
      <form class="modal-b" style="display:flex;flex-direction:column;gap:14px" data-form novalidate>
        <div class="field"><span class="label">Workstream <span class="req">*</span></span>
          <div class="co-ws" role="radiogroup" data-ws>${co.WORKSTREAMS.map((w) => html`<button type="button" role="radio" data-w="${w.id}" class="${f.workstream === w.id ? 'on' : ''}" aria-checked="${f.workstream === w.id}">${w.label}</button>`)}</div>
        </div>
        <label class="field"><span class="label">ประเภทย่อย <span class="muted" style="font-weight:400">(ไม่บังคับ)</span></span><select class="input" name="subType" data-sub></select></label>
        <label class="field"><span class="label">Subject <span class="req">*</span></span><input class="input" name="subject" value="${f.subject}" placeholder="หัวข้อการประสานงาน" maxlength="200"></label>
        <label class="field"><span class="label">Description <span class="req">*</span></span><textarea class="input" name="description" rows="3" placeholder="รายละเอียดเรื่องที่ต้องประสานงาน">${f.description}</textarea></label>
        <label class="field"><span class="label">Related Party / Department <span class="req">*</span></span><input class="input" name="party" value="${f.party}" list="co-parties" placeholder="หน่วยงานหรือฝ่ายที่เกี่ยวข้อง"><datalist id="co-parties">${parties.map((p) => html`<option value="${p}">`)}</datalist></label>
        <label class="field"><span class="label">Activity Type <span class="muted" style="font-weight:400">(ไม่บังคับ)</span></span>
          <select class="input" name="dashActivity"><option value="">— ไม่ระบุ —</option>${co.DASH_ACTIVITIES.map((a) => html`<option value="${a}" ${a === f.dashActivity ? 'selected' : ''}>${a}</option>`)}</select></label>
        ${closed ? html`<label class="field"><span class="label">Completion Result <span class="req">*</span></span><textarea class="input" name="result" rows="2">${f.result}</textarea></label>` : ''}
        <span class="hint err" data-err hidden></span>
      </form>
      <div class="modal-f"><button type="button" class="btn ghost" data-close>ยกเลิก</button><button type="button" class="btn primary" data-save>${icon('check')}${editing ? 'บันทึก' : 'สร้างงาน'}</button></div>`,
    onMount(box, close) {
      const form = $('[data-form]', box), el = form.elements;
      const subs = () => {
        const w = co.wsOf(f.workstream);
        $('[data-sub]', box).innerHTML = String(html`<option value="">${w ? '— ไม่ระบุ —' : 'เลือก Workstream ก่อน'}</option>${(w?.subs || []).map((s) => html`<option value="${s}" ${s === f.subType ? 'selected' : ''}>${s}</option>`)}`);
        $('[data-sub]', box).disabled = !w;
      };
      subs();
      $('[data-ws]', box).onclick = (e) => {
        const b = e.target.closest('[data-w]'); if (!b) return;
        if (f.workstream !== b.dataset.w) f.subType = '';
        f.workstream = b.dataset.w;
        $$('[data-w]', box).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
        subs();
      };
      form.addEventListener('submit', (e) => e.preventDefault());
      $$('[data-close]', box).forEach((b) => (b.onclick = close));
      $('[data-save]', box).onclick = async (e) => {
        const data = { workstream: f.workstream, subType: el.subType.value, subject: el.subject.value, description: el.description.value, party: el.party.value, dashActivity: el.dashActivity.value, ...(closed ? { result: el.result.value } : {}) };
        const miss = [!data.workstream && 'Workstream', !data.subject.trim() && 'Subject', !data.description.trim() && 'Description', !data.party.trim() && 'Related Party', closed && !data.result.trim() && 'Completion Result'].filter(Boolean);
        const errEl = $('[data-err]', box);
        if (miss.length) { errEl.innerHTML = String(html`${icon('alertCircle')}กรุณากรอก: ${miss.join(', ')}`); errEl.hidden = false; return; }
        const btn = e.currentTarget; busy(btn, true, 'กำลังบันทึก...');
        try {
          if (editing) { await co.updateCoordination(t.id, data, session.staff); toast('บันทึกแล้ว', t.code); close(); }
          else { const r = await co.createCoordination(data, session.staff); toast('สร้างงานประสานงานแล้ว', r.code); close(); openCoordForm.onCreated?.(r.id); }
        } catch (err) { console.error(err); busy(btn, false); errEl.innerHTML = String(html`${icon('alertCircle')}${errText(err)}`); errEl.hidden = false; }
      };
    },
  });
}

/* ---------------- panel ---------------- */
const ui = { forId: null, fu: null, result: '' }; // fu = null | { id: 'new'|fuId, date, action, result, next }

export function renderCoordPanel(box, t, ctx) {
  if (ui.forId !== t.id) { ui.forId = t.id; ui.fu = null; ui.result = ''; }
  const closed = t.coStatus === 'completed';
  const ws = co.wsOf(t.workstream);
  const next = co.nextFollowupOf(t);
  const rem = co.reminderOf(t);
  const fus = co.sortedFollowups(t).reverse();
  const facts = [
    ['Coordination ID', t.code || '-'],
    ['Created Date', `${dateShort(t.createdAt)} ${time(t.createdAt)}`],
    ['Related Party', t.party || '-'],
    closed ? ['Completed Date', `${dateShort(t.completedAt)} ${time(t.completedAt)}`] : ['ติดตามครั้งถัดไป', next ? day(next) : '—'],
  ];
  box.innerHTML = String(html`
    <aside class="tk-panel" aria-label="รายละเอียดงานประสานงาน">
      <div class="ph">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tk-type coordination">${ws?.label || COORD_LABEL}</span><span class="small ${ST_CLS[t.coStatus]}" style="font-weight:500">${co.CO_STATUS[t.coStatus]}</span></div>
          <h2 style="margin-top:4px">${t.subject}</h2>
          ${t.subType ? html`<div class="small muted">${t.subType}</div>` : ''}
          ${t.dashActivity ? html`<div class="small muted">Activity Type: ${t.dashActivity}</div>` : ''}
        </div>
        <button type="button" class="btn icon ghost" title="แก้ไข" aria-label="แก้ไขงาน" data-edit>${icon('edit')}</button>
        <button type="button" class="btn icon ghost" title="ลบ" aria-label="ลบงาน" data-del>${icon('trash')}</button>
        <button type="button" class="btn icon ghost" aria-label="ปิดรายละเอียด" data-x>${icon('x')}</button>
      </div>
      <div class="facts">${facts.map(([k, v]) => html`<div><div class="k">${k}</div><div class="v num">${v}</div></div>`)}</div>
      <div class="pb">
        <div><div class="small muted">Description</div><div style="white-space:pre-line">${t.description}</div></div>
        ${closed ? html`<div class="tk-sug done"><b>Completion Result</b><br><span style="white-space:pre-line">${t.result}</span><br><span class="small muted">ปิดโดย ${t.completedBy || '-'}</span></div>`
          : html`<div class="field"><span class="label">สถานะ</span>
            <div class="tk-seg two" role="radiogroup" data-st>${['in_progress', 'waiting'].map((k) => html`<button type="button" role="radio" data-k="${k}" class="${t.coStatus === k ? 'on' : ''}" aria-checked="${t.coStatus === k}">${co.CO_STATUS[k]}</button>`)}</div></div>`}
        ${rem ? html`<div class="tk-sug pend">${icon('alarm', 'sm')} <b>ถึงวันติดตาม ${day(rem.date)}</b> — บันทึก Follow-up ใหม่เพื่อเคลียร์ Reminder</div>` : ''}
        <div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b style="flex:1">Follow-up <span class="muted" style="font-weight:400">${fus.length}</span></b>
            ${closed || ui.fu ? '' : html`<button type="button" class="btn sm" data-fu-new>${icon('plus', 'sm')}บันทึก Follow-up</button>`}</div>
          ${ui.fu?.id === 'new' ? fuForm() : ''}
          ${fus.length ? html`<ol class="co-fus">${fus.map((f) => (ui.fu?.id === f.id ? html`<li>${fuForm()}</li>` : fuItem(f, t)))}</ol>`
            : ui.fu ? '' : html`<p class="small muted">ยังไม่มี Follow-up — บันทึกทุกครั้งที่ติดต่อหรือดำเนินการ</p>`}
        </div>
        ${closed ? '' : html`<div class="field co-close"><span class="label">ปิดงาน — Completion Result <span class="req">*</span></span>
          <textarea class="input" rows="2" data-result placeholder="ผลสรุปเมื่อปิดงาน (บรรลุวัตถุประสงค์ / ได้รับคำตอบ / มีข้อสรุปแล้ว)">${ui.result}</textarea></div>`}
      </div>
      ${closed ? html`<div class="pf" style="justify-content:flex-start;color:var(--ink-3);font-size:12.5px;align-items:center">แก้ไขล่าสุด ${dateShort(t.updatedAt)} ${time(t.updatedAt)} · ${t.updatedBy || '-'}</div>`
        : html`<div class="pf"><span class="small muted" style="margin-right:auto;align-self:center">แก้ไขล่าสุด ${dateShort(t.updatedAt)} · ${t.updatedBy || '-'}</span><button type="button" class="btn primary" data-complete ${ui.result.trim() ? '' : 'disabled'}>${icon('checkCircle')}ปิดงาน (Completed)</button></div>`}
    </aside>`);
  bind($('.tk-panel', box), t, ctx);
}

function fuItem(f, t) {
  return html`<li class="co-fu">
    <div style="display:flex;gap:8px;align-items:baseline"><b class="num" style="flex:1">${day(f.date)}</b>
      <button type="button" class="btn icon ghost sm" title="แก้ไข" aria-label="แก้ไข Follow-up" data-fu-edit="${f.id}">${icon('edit', 'sm')}</button>
      <button type="button" class="btn icon ghost sm" title="ลบ" aria-label="ลบ Follow-up" data-fu-del="${f.id}">${icon('trash', 'sm')}</button></div>
    <div><span class="muted small">การดำเนินการ</span> ${f.action}</div>
    <div><span class="muted small">ผล/คำตอบ</span> ${f.result}</div>
    ${f.next ? html`<div class="small ${t.coStatus !== 'completed' && co.lastFollowup(t)?.id === f.id ? 'c-info' : 'muted'}">${icon('alarm', 'sm')} นัดติดตาม ${day(f.next)}${co.lastFollowup(t)?.id !== f.id || t.coStatus === 'completed' ? ' · ดำเนินการแล้ว' : ''}</div>` : ''}
    <div class="small muted">${f.createdBy || '-'}${f.updatedAt && f.updatedBy && (f.updatedBy !== f.createdBy || String(f.updatedAt?.seconds) !== String(f.createdAt?.seconds)) ? ` · แก้ไขโดย ${f.updatedBy}` : ''}</div>
  </li>`;
}

function fuForm() {
  const f = ui.fu;
  return html`<div class="co-fuf" data-fuf>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <label class="field" style="width:170px"><span class="label">Follow-up Date</span><input class="input num" type="date" data-f="date" value="${f.date}" max="${ymd(new Date())}"></label>
      <label class="field" style="width:170px"><span class="label">Next Follow-up <span class="muted" style="font-weight:400">(ไม่บังคับ)</span></span><input class="input num" type="date" data-f="next" value="${f.next}" min="${f.date || ''}"></label>
    </div>
    <label class="field"><span class="label">Action / Contact <span class="req">*</span></span><textarea class="input" rows="2" data-f="action" placeholder="ดำเนินการ/ติดต่ออะไร กับใคร">${f.action}</textarea></label>
    <label class="field"><span class="label">Result / Response <span class="req">*</span></span><textarea class="input" rows="2" data-f="result" placeholder="ผลหรือคำตอบที่ได้รับ">${f.result}</textarea></label>
    <span class="hint err" data-fu-err hidden></span>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn ghost" data-fu-cancel>ยกเลิก</button><button type="button" class="btn primary" data-fu-save>${icon('check')}บันทึก Follow-up</button></div>
  </div>`;
}

function bind(aside, t, ctx) {
  const redraw = () => ctx.rerender();
  $('[data-x]', aside).onclick = () => { ui.fu = null; ctx.close(); };
  $('[data-edit]', aside).onclick = () => openCoordForm(t, ctx.all());
  $('[data-del]', aside).onclick = async () => {
    const ok = await confirmDialog({
      title: `ลบงานประสานงาน ${t.code}?`,
      message: `“${t.subject}” — Follow-up ${(t.followups || []).length} รายการและ Reminder จะถูกลบด้วย ไม่นับใน Monthly Workload และกู้คืนไม่ได้`,
      okText: 'ลบถาวร', danger: true,
    });
    if (!ok) return;
    try { await co.deleteCoordination(t.id); toast('ลบงานแล้ว', t.code); ui.fu = null; ctx.close(); }
    catch (e) { console.error(e); toast('ลบไม่สำเร็จ', errText(e), 'err'); }
  };
  $('[data-st]', aside)?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-k]'); if (!b || b.dataset.k === t.coStatus) return;
    try { await co.setCoordStatus(t.id, b.dataset.k, session.staff); toast('เปลี่ยนสถานะแล้ว', co.CO_STATUS[b.dataset.k]); }
    catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ', errText(err), 'err'); }
  });
  $('[data-fu-new]', aside)?.addEventListener('click', () => { ui.fu = { id: 'new', date: ymd(new Date()), action: '', result: '', next: '' }; redraw(); document.querySelector('[data-fuf] [data-f="action"]')?.focus(); });
  aside.addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-fu-edit]');
    if (ed) { const f = (t.followups || []).find((x) => x.id === ed.dataset.fuEdit); if (f) { ui.fu = { id: f.id, date: f.date, action: f.action, result: f.result, next: f.next || '' }; redraw(); } return; }
    const del = e.target.closest('[data-fu-del]');
    if (del) {
      const f = (t.followups || []).find((x) => x.id === del.dataset.fuDel); if (!f) return;
      const ok = await confirmDialog({ title: 'ลบ Follow-up นี้?', message: `${day(f.date)} · ${f.action}${f.next ? ' — Reminder ที่นัดไว้จะถูกยกเลิก' : ''}`, okText: 'ลบ', danger: true });
      if (!ok) return;
      try { await co.deleteFollowup(t.id, f.id, session.staff); toast('ลบ Follow-up แล้ว'); }
      catch (err) { console.error(err); toast('ลบไม่สำเร็จ', errText(err), 'err'); }
      return;
    }
    if (e.target.closest('[data-fu-cancel]')) { ui.fu = null; redraw(); return; }
    const save = e.target.closest('[data-fu-save]');
    if (save) {
      const f = ui.fu; const er = $('[data-fu-err]', aside);
      const miss = [!f.action.trim() && 'Action / Contact', !f.result.trim() && 'Result / Response', !f.date && 'Follow-up Date'].filter(Boolean);
      if (miss.length) { er.textContent = `กรุณากรอก: ${miss.join(', ')}`; er.hidden = false; return; }
      if (f.next && f.next < f.date) { er.textContent = 'Next Follow-up ต้องไม่ก่อน Follow-up Date'; er.hidden = false; return; }
      busy(save, true, 'กำลังบันทึก...');
      try {
        if (f.id === 'new') await co.addFollowup(t.id, f, session.staff); else await co.updateFollowup(t.id, f.id, f, session.staff);
        toast('บันทึก Follow-up แล้ว', f.next ? `นัดติดตาม ${day(f.next)}` : t.code);
        ui.fu = null; redraw();
      } catch (err) { console.error(err); busy(save, false); er.textContent = errText(err); er.hidden = false; }
    }
  });
  aside.addEventListener('input', (e) => {
    const k = e.target.dataset.f; if (k && ui.fu) { ui.fu[k] = e.target.value; if (k === 'date') { const n = $('[data-f="next"]', aside); if (n) n.min = e.target.value; } }
    if (e.target.matches('[data-result]')) { ui.result = e.target.value; $('[data-complete]', aside).disabled = !e.target.value.trim(); }
  });
  $('[data-complete]', aside)?.addEventListener('click', async (e) => {
    const result = $('[data-result]', aside).value.trim(); if (!result) return;
    const pendingRem = co.nextFollowupOf(t);
    const ok = await confirmDialog({
      title: `ปิดงาน ${t.code} เป็น Completed?`,
      message: `ย้ายไปประวัติทันที${pendingRem ? ` · Reminder ที่นัดไว้ ${day(pendingRem)} จะถูกยกเลิก` : ''} — แก้ไขข้อมูลภายหลังได้ (สถานะยังเป็น Completed)`,
      okText: 'ปิดงาน',
    });
    if (!ok) return;
    const btn = e.currentTarget; busy(btn, true, 'กำลังบันทึก...');
    try { await co.completeCoordination(t.id, result, session.staff); toast('ปิดงานแล้ว', `${t.code} · ย้ายไปประวัติ`); ui.fu = null; ui.result = ''; ctx.close(); }
    catch (err) { console.error(err); busy(btn, false); toast('ปิดงานไม่สำเร็จ', errText(err), 'err'); }
  });
}
