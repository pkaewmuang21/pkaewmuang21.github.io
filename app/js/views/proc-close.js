// หน้าต่าง "Completed with Remark" ของรอบจัดซื้อที่ส่งแล้ว (ปิดงานพร้อมหมายเหตุ เมื่อจะไม่รับ/ส่งตามใบสั่งครบ) — ใช้ร่วมกันใน Task Center / รับยาเข้า / จ่ายให้ site
import { html, icon, openLayer, toast, busy } from '../core/ui.js';
import { session } from '../core/session.js';
import { num } from '../core/format.js';
import * as api from '../data/api.js';
import * as mt from '../data/med-tasks.js';

/** รายการที่ค้าง (ใช้ทั้งตอนปิดและตอนดูย้อนหลัง) · rem = procRemaining() หรือ closeRemaining · medOf(id) → ยา */
export function remainingHtml(t, rem, medOf) {
  const name = (id) => medOf(id)?.name || id;
  const unit = (id) => medOf(id)?.unit || '';
  const pack = (id) => t.priceSnap?.[id]?.packUnit || medOf(id)?.purchase?.packUnit || unit(id);
  const site = (id) => (t.sitesSnap || []).find((s) => s.id === id)?.name || id;
  if (!rem.recv.length && !rem.dist.length) return html`<p class="small muted">ไม่มีรายการค้าง</p>`;
  return html`<div class="pc-rem">
    ${rem.recv.length ? html`<div><b>ยังไม่ได้รับเข้า HDQ (ตามใบสั่ง)</b><ul>${rem.recv.map((x) => html`<li>${name(x.medId)} · ${num(x.left)} ${unit(x.medId)}</li>`)}</ul></div>` : ''}
    ${rem.dist.length ? html`<div><b>ยังไม่ได้ส่งให้ site (ตามใบสั่ง)</b><ul>${rem.dist.map((x) => html`<li>${site(x.siteId)} · ${name(x.medId)}${x.buy ? ` · ซื้อ ${num(x.buy)} ${pack(x.medId)}` : ''}${x.hq ? ` · เบิก HDQ ${num(x.hq)} ${unit(x.medId)}` : ''}</li>`)}</ul></div>` : ''}
  </div>`;
}

/** เปิดหน้าต่างยืนยัน → mt.closeProcurement() · onDone() หลังปิดสำเร็จ */
export function openCloseWithRemark(t, medOf, onDone) {
  const rem = mt.procRemaining(t);
  openLayer({
    content: html`
      <div class="modal-h"><h2>ปิดงานเป็น Completed with Remark?</h2><button type="button" class="btn icon ghost" aria-label="ปิด" data-close>${icon('x')}</button></div>
      <div class="modal-b" style="display:flex;flex-direction:column;gap:14px">
        <p class="muted" style="margin:0">ใช้เมื่อจะไม่รับยาเข้า / จ่ายให้ site ตามใบสั่งครบ เช่น ปรับจำนวนภายหลัง หรือซื้อไม่ได้ · ไม่แตะสต็อก · รายการที่ยังไม่ได้รับ/ส่งด้านล่างจะเก็บไว้ดูย้อนหลัง และรับยาเข้า / จ่ายให้ site ต่อไม่ได้อีก</p>
        ${remainingHtml(t, rem, medOf)}
        <label class="field"><span class="label">หมายเหตุ (Remark) <span class="c-danger">*</span></span>
          <textarea class="input" rows="3" data-reason placeholder="เช่น ปรับจำนวนลงตามที่ฝ่ายจัดซื้อแจ้ง / ซื้อไม่ได้ ยกไปรอบหน้า / HDQ สต็อกไม่พอให้เบิก"></textarea></label>
      </div>
      <div class="modal-f">
        <button type="button" class="btn ghost" data-close>ยกเลิก</button>
        <button type="button" class="btn primary" data-ok disabled>Completed with Remark</button>
      </div>`,
    onMount: (box, close) => {
      const reason = box.querySelector('[data-reason]'), ok = box.querySelector('[data-ok]');
      reason.focus();
      reason.addEventListener('input', () => { ok.disabled = !reason.value.trim(); });
      ok.onclick = async () => {
        busy(ok, true, 'กำลังปิดงาน');
        try {
          await mt.closeProcurement(t.id, reason.value, session.staff);
          close();
          toast('ปิดงานแล้ว · Completed with Remark', reason.value.trim());
          onDone?.();
        } catch (e) {
          console.error(e); busy(ok, false);
          toast('ปิดงานไม่สำเร็จ', e.code === 'invalid' || e.code === 'not-sent' ? e.message : api.errorText(e), 'err');
        }
      };
    },
  });
}
