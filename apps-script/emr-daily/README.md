# EMR → Google Sheet (ยอดบริการรายวัน)

เว็บ First Aid นับยอดทั้งวันใหม่ทุกครั้งที่บันทึกการรักษา แล้วส่งให้ Apps Script นี้เขียนลงแท็บ `EMR_Daily` (วันละ 1 แถวต่อสาขา) · ส่งเฉพาะตัวเลข ไม่มีข้อมูลผู้ป่วย

## ติดตั้ง

ใช้โปรเจกต์ Apps Script **แยกใหม่** เพื่อไม่ชนกับ `doPost` ของโค้ดเดิมในชีต

1. เข้า https://script.google.com ด้วยบัญชีที่แก้ไขชีตได้ → New project → วาง `Code.gs` ทับของเดิม → Save
2. Project Settings → Script Properties → เพิ่ม `SHEET_ID` = ส่วนที่อยู่ระหว่าง `/d/` กับ `/edit` ใน URL ของชีต
3. เลือกฟังก์ชัน `setupCheck` → Run → อนุญาตสิทธิ์ → Log ต้องขึ้นชื่อชีต
4. Deploy → New deployment → Web app → Execute as **Me** · Who has access **Anyone** → Deploy
5. นำ URL ที่ลงท้ายด้วย `/exec` ไปใส่ `EMR_SYNC_URL` ใน `app/js/config.js`

ทดสอบจากโหมด mock / emu: เพิ่ม Script Property `TEST_KEY` (อย่างน้อย 8 ตัว ห้ามใส่ใน repo) → ยอดจำลองลงแท็บ `EMR_Daily_TEST` เท่านั้น · ลบ property = ปิด

แก้โค้ดภายหลัง: Deploy → Manage deployments → Edit → New version (URL เดิม)

## คะแนนความพึงพอใจ (Dashboard)

`getSatisfaction` อ่านแท็บ `2027_VOC` (เปลี่ยนได้ที่ Script Property `CSAT_TAB`) แล้วส่งเฉพาะค่าเฉลี่ยรายวันของ 3 ด้าน · หาคอลัมน์จากคำในหัวตาราง: `โดยรวม` / `ทำความสะอาดมือ` / `ข้อมูลจากพยาบาล` — แก้ข้อคำถามแล้วคำเหล่านี้หาย ต้องแก้ `CSAT_COLS`

## รายงานเข้า LINE

ส่งเองรายวัน จ.–ศ. 17:15 และรายเดือนวันที่ 1 09:00 (ตรวจทุก 5 นาที · ไม่สำเร็จลองใหม่ถึง 20:00) เริ่ม `LINE_START` · พิมพ์ในแชต `รายงาน` / `รายงาน 25/12` / `รายเดือน` / `ความเสี่ยง ...` เพื่อขอฉบับล่าสุด

1. Script Properties: `LINE_TOKEN` (Channel access token), `LINE_USER_ID` (ขึ้นต้นด้วย U), `WEBHOOK_KEY` (ตั้งเอง a-z 0-9 ยาว ๆ) — ห้ามใส่ใน repo
2. Run `testReport` → ต้องได้ข้อความใน LINE · Run `startLine` → ตั้งเวลา (`stopLine` = หยุด)
3. Deploy เป็น New version แล้วตั้ง Webhook URL ใน LINE Developers = `<URL /exec>?k=<WEBHOOK_KEY>`
4. ลบตัวตั้งเวลา `sendDailyPrompt` ของสคริปต์เดิม

## นิยามยอด

| คอลัมน์ | นับจาก |
|---|---|
| ทำแผล | Diagnosis = Open wound of unspecified body region |
| ปรึกษา | Diagnosis = Counselling, unspecified |
| จ่ายยา | ที่เหลือทั้งหมด (แม้ไม่มีรายการยา) |
| นอนพัก | ประเภทบริการ "ใช้ห้องสังเกตอาการ" (นับแยก) |
| ส่งต่อ | เคสที่ส่งต่อโรงพยาบาล (นับแยก) |

ไม่มีแถวของวันนั้น = ยังไม่ได้รับยอดจากเว็บ (ไม่เท่ากับ 0)
