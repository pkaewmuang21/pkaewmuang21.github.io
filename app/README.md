# First Aid — Redesign

เว็บแอปบันทึกการรักษาห้องพยาบาล เวอร์ชันดีไซน์ใหม่ (ตาม `PG First Aid Redesign.html`)
ใช้ข้อมูล Firestore ชุดเดิมของระบบ `index.html` (collection และ field เหมือนเดิมทุกอย่าง)

- ไม่ต้อง build: HTML + CSS + JavaScript (ES modules) วางบน GitHub Pages ได้ทันที
- ไม่มีฟีเจอร์คิวรอตรวจในรอบนี้ (ทำภายหลัง)

## รันบนเครื่อง

ES modules ต้องเปิดผ่าน http (ดับเบิลคลิกเปิดไฟล์ตรงๆ ไม่ได้)

```bash
cd app
npx serve -l 5173
```

แล้วเปิด http://localhost:5173

| URL | โหมด |
|---|---|
| `/` | Firestore + Google login จริง (ค่าเริ่มต้น) |
| `/?mode=mock` | ข้อมูลจำลอง ไม่ต้อง login ข้อมูลหายเมื่อรีเฟรช — **ใช้ได้เฉพาะ localhost** บนโดเมนจริงจะถูกบังคับเป็นข้อมูลจริงเสมอ |
| `/?mode=emu` | Firestore Emulator บนเครื่อง (นำเข้าจาก backup) · login + Cloud Functions ใช้ของจริง — **เฉพาะ localhost** · วิธีใช้: [`emulator/README.md`](../emulator/README.md) |

## โครงสร้าง

```
app/
├─ index.html
├─ css/
│  ├─ base.css          design tokens + components จากไฟล์ดีไซน์
│  └─ app.css           layout, overlay และสไตล์เฉพาะหน้า
└─ js/
   ├─ main.js           เริ่มแอป: โหลด Firebase → login → router
   ├─ config.js         firebaseConfig, โหมดข้อมูล, ค่าเกณฑ์ต่างๆ
   ├─ core/             firebase, session (login/สิทธิ์/timeout), router, ui, icons, format, codes
   ├─ data/
   │  ├─ api.js         การอ่าน/เขียน Firestore ทั้งหมดอยู่ที่นี่ที่เดียว
   │  └─ cache.js       IndexedDB cache (CN เข้า/ถอดรหัส, รายชื่อพนักงาน)
   ├─ mock/mock-firebase.js   Firebase จำลอง + ข้อมูลตัวอย่าง
   └─ views/            หน้าจอแต่ละหน้า
```

## แผนพัฒนา (Phases)

| Phase | ขอบเขต | สถานะ |
|---|---|---|
| **1. Foundation + พนักงาน** | โครงแอป (เมนู, แถบบน, router), design system, ชั้นข้อมูล Firebase/Mock, Google login + ตรวจสิทธิ์ staff + timeout, เปลี่ยน location (admin), ค้นหา CN, โปรไฟล์, timeline ประวัติ, รายละเอียดการรักษา, เพิ่ม/แก้ไขพนักงาน | ✅ เสร็จ |
| **2. บันทึกการรักษา (OPD card)** | ฟอร์มการเข้ารับบริการ, ESI, ประเภทบริการ, vital signs พร้อมเตือนค่าผิดปกติ, อาการ/ICD-10 (ค้นหาได้), รายการยา + วิธีใช้ + แนะนำตาม ICD, เตือนแพ้ยา/สต็อกไม่พอ, ตัดสต็อกเมื่อบันทึก, บันทึกร่างอัตโนมัติ | ✅ เสร็จ |
| **3. รายงาน** | ช่วงเวลา preset, location (admin), 5 รายงาน (ประเภทบริการ, แผนก, การวินิจฉัย + Disease system, การใช้ยา, รายผู้ใช้บริการ), KPI + กราฟ + ตาราง, Export Excel (ชีตข้อมูล + กราฟโดนัทแบบเดิม) | ✅ เสร็จ |
| **4. คลังยา** | KPI, ค้นหา/กรอง/เรียง, ตารางสถานะ, ประวัติเคลื่อนไหว, รับเข้า/จ่ายออก, แก้ไข/ลบยา, ตัดยาหมดอายุ | ✅ เสร็จ |
| **5. เตรียมขึ้นระบบ** | ตัดหน้า Dashboard (Looker + Sync Sheet) ออก, ค่าเริ่มต้นเป็นข้อมูลจริง, ล็อกโหมดจำลองไว้เฉพาะ localhost, workflow GitHub Actions deploy | ✅ เตรียมแล้ว — **ยังไม่ deploy** |
| **5.1 ทดสอบกับข้อมูลจริง + deploy** | ทดสอบ `?mode=firebase` บนเครื่องด้วยบัญชีจริง แล้วทำตามขั้นตอน Deploy ด้านล่าง | ⏳ รอยืนยัน |
| **Q1. คิวรอตรวจ** | collection ใหม่ `queue` + `queueCounter` (แยก location, เลขคิวรายวัน), หน้าคิว (สรุปรอตรวจ/กำลังตรวจ/ห้องสังเกต, แท็บสถานะ, เรียงตามความเร่งด่วน/เวลา — ไม่แสดงเวลารอ), เพิ่มคิว, เริ่มตรวจ, เปลี่ยน ESI, ย้ายห้องสังเกต, ยกเลิกคิว, ป้ายคิวบนแถบด้านบน, คีย์ลัด ↑↓ Enter T N | ✅ เสร็จ |
| **Q2** | เชื่อมกับบันทึกการรักษา (กรอกจากคิว + บันทึกและปิดคิว + ส่งต่อ + ย้ายห้องสังเกต, `opdCard.queueId`), เชื่อมหน้าค้นหาพนักงาน/ฟอร์มเพิ่มพนักงาน, มุมมอง Kanban | ✅ เสร็จ |
| **T1. Task Center — Referral Follow-up** | ช่องติ๊ก “ส่งต่อโรงพยาบาล” แยกจากประเภทบริการ — ใช้ร่วมกับประเภทใดก็ได้ (ปุ่มบันทึกสีส้ม + ไอคอนรถพยาบาล, กรอกโรงพยาบาล), Due Date = 3 วันทำการ (ไม่นับเสาร์-อาทิตย์ + วันหยุดจาก Google Calendar), สร้าง Follow-up Card อัตโนมัติ (1 Referral = 1 Card), หน้า Task Center (กำลังติดตาม/ประวัติ, กลุ่มตาม Due Date, panel บันทึก Hospital Diagnosis/Hospital Expense/Patient Did Not Attend, ปุ่ม Complete (ต้องกรอกหรือติ๊ก “ไม่มีข้อมูล” ทั้ง Diagnosis + ค่าใช้จ่าย หรือติ๊ก Patient Did Not Attend = ติดตามแล้ว) / Not Available (= exception ผู้ใช้กดเอง ไม่มีระบบคำนวณ; ช่องที่ว่างบันทึกเป็น diagnosisNA / expenseStatus na), ปิดแล้วแก้ไม่ได้) | ✅ เสร็จ — ยังไม่ทำ: แก้ไข/ยกเลิก Referral จากต้นทาง, Dashboard |
| **T2. Task Center — Medication Inventory & Procurement** | Lot ของยา (รับเข้าระบุ Lot/วันหมดอายุ, จ่ายออก FEFO หรือเลือก Lot, ตัดสต็อกจากบันทึกการรักษาแบบ FEFO, แก้ไข Lot), Monthly Full Stock Inspection (วันที่ 23 ของทุกเดือน · Due สิ้นเดือน · ตรวจ Stock ติ๊ก “ตรง” หรือใส่จำนวนจริง + ตรวจ Expiry ราย Lot · ปรับคลังยาทันที · แก้ไขผลที่บันทึกแล้วได้จนกว่า Card จะปิด), Inventory Alert (Low Stock / Near Expiry ตามเกณฑ์เดิม → Include / Do Not Include), Procurement (วันที่ 1 ของเดือน 1,3,5,7,9,11 · ดึงรายการ Include อัตโนมัติ · ติ๊ก “ส่งให้ฝ่ายจัดซื้อแล้ว” = Completed) | ✅ เสร็จ — ยังไม่ทำ: Dashboard, หน้า QA & RM (เก็บข้อมูล KPI ไว้แล้ว) |
| **T3. Task Center — Coordination Management** | งานประสานงาน 3 Workstream (Equipment / Hospital / Internal Company) · สร้างเอง (ปุ่ม “+ งานประสานงาน”) · Coordination ID `CO-YYMM-###` (ปี พ.ศ.) · Follow-up หลายครั้งต่อกรณี (เพิ่ม/แก้/ลบ) · สถานะ In Progress / Waiting for Others / Completed (ต้องมี Completion Result) · ไม่มี Due Date/Overdue · Reminder จาก Next Follow-up Date ของ Follow-up ล่าสุด (ขึ้นตั้งแต่วันนัดจนกว่าจะบันทึก Follow-up ใหม่ · ยกเลิกเมื่อ Completed/ลบ) · แก้ไขงาน Completed ได้ (ยังอยู่ในประวัติ) · Monthly Workload ในหน้ารายงาน (นับเดือนที่สร้างหรือมี Follow-up · 1 ครั้ง/เดือน/กรณี · แยก Workstream) | ✅ เสร็จ |
| **Q3** | จัดการคิวค้างข้ามวัน, ข้อความ error เมื่อติด Firestore rules, เอกสาร rules/index + checklist ทดสอบข้อมูลจริง | ✅ เสร็จ (รอทดสอบกับข้อมูลจริงตาม checklist) |

## Firestore สำหรับคิวรอตรวจ

### Collection ใหม่

| Collection | Document | ใช้ทำอะไร |
|---|---|---|
| `queue` | 1 คิว | `date`, `location`, `no`, `employeeDocId`, `chiefComplaint`, `esi`, `esiHistory`, `status` (waiting / in_progress / observe / done / referred / cancelled), `arrivedAt`, `startedAt`, `observeAt`, `closedAt`, `assignedTo`, `closedBy`, `cancelReason`, `opdCardId`, `walkIn` (true = บันทึกการรักษาโดยไม่ผ่านคิว — สร้างคิวที่ปิดแล้วให้อัตโนมัติ), `createdBy`, `createdAt`, `updatedAt` |
| `queueCounter` | `{location}_{YYYY-MM-DD}` | `last` = เลขคิวล่าสุดของวัน (เพิ่มด้วย transaction) |
| `followups` | id = `opdCardId` (1 Referral = 1 Card) | `type` (referral), `opdCardId`, `empId`, `hospital`, `referralDate`, `dueDate`, `dueCalendarOk`, `visitDate`, `location`, `status` (pending / completed / exception), `diagnosis`, `diagnosisNA`, `expense`, `expenseStatus` (received / pending / na), `notAttended`, `createdAt/By`, `updatedAt/By`, `closedAt/By` — ไม่เก็บ CN |
| `tasks` | `inspection_YYYY-MM` (เดิม `quarterly_YYYY-Qn`) / `alert_…` / `procurement_YYYY-MM` | งานยาใน Task Center: `type` (quarterly = Stock Inspection รายเดือน / alert / procurement), `status` (pending / sent / completed — `sent` เฉพาะ procurement หลาย site), `items[]` — quarterly: `{ medId, name, stock: { lots[{ lotId, sys, actual, diff }], found[], discrepancy }, expiry: { lots[{ lotId, sys, actual, changed }], discrepancy }, skipped }` · alert: `{ key, kind (low/exp), medId, lotId, qty, expiry, decision (include/exclude), procId }` · procurement: `{ medId, name, qty (ซื้อของ HDQ · หน่วยสั่ง), sites: { [siteId]: { buy (หน่วยสั่ง), hq (เบิกจาก HDQ · หน่วยสั่ง เมื่อ `hqUnit: 'pack'` → ตัดสต็อก hq × packSize) } } (site อื่น), reasons[], source (alert/manual) }` + `sent`, `sentAt/By` · `orderSheet: true` = บันทึกจากหน้าใบสั่งยา `#/procurement?id=` (ส่ง / รับยาเข้า `#/procurement-receive` / จ่ายให้ site `#/procurement-distribute`) (qty เป็นหน่วยสั่ง · Card เก่าที่ไม่มี field นี้ qty เป็นหน่วยสต็อก) · ส่งแบบหลาย site (`sendProcurement`): `status: sent` + `sitesSnap`, `priceSnap { [medId]: purchase }`, `received { [medId]: qty }`, `distributed { [siteId]: { [medId]: { buy (หน่วยสั่ง), hq (หน่วยสต็อกที่ตัดแล้ว) } } }`, `receiveLog[]`, `distributeLog[]` → `completed` เมื่อรับยาเข้า (qty × packSize) และส่งให้ทุก site ครบ หรือกด "Completed with Remark" (`closedWithRemark`, `closeRemark`, `closeRemaining { recv[], dist[] }`); `dueDate`, `createdAt`, `closedAt/By` |
| `taskMeta` | `alerts` | `keys` = Alert ที่สร้างงานแล้ว (กันซ้ำ — หายจากเกณฑ์แล้วจะถูกลบ) · `openCardId` = Alert Card ที่เปิดอยู่ |
| `taskMeta` | `procurement` | `sites: [{ id, name, hq }]` = รายชื่อ site ของใบสั่งยา (ไม่มีเอกสาร = `PROC_DEFAULT_SITES` ใน `js/config.js`) · `updatedAt/By` |
| `taskMeta` | `migrations` | `inactiveZeroStock` = ผลการตั้ง Inactive ครั้งเดียว (ยาคงเหลือ 0 ที่ไม่เคยรับ/จ่าย) `{ at, by, count, ids }` — มีแล้วหน้าคลังยาจะไม่ถามอีก |
| `coordinations` | auto id | งานประสานงาน 1 กรณี `{ code, workstream, subType, subject, description, party, dashActivity ('' \| Workplace Health Support \| Other Activities — นับใน Dashboard › B. Other Activities), status: in_progress\|waiting\|completed, result, completedAt, completedBy, followups: [{ id, date, action, result, next, createdBy, createdAt, updatedBy, updatedAt }], createdBy, createdAt, updatedBy, updatedAt }` — Reminder และ Workload คำนวณจาก followups (ไม่เก็บแยก) · ลบ = ลบถาวร |
| `coordinationCounter` | `YYMM` (พ.ศ.) | `{ n }` ลำดับ Coordination ID ต่อเดือน |
| `referralExpenses` | id = `opdCardId` | ข้อมูลย้อนหลังของ Referral เก่าที่ไม่มี Follow-up Card (ไม่สร้าง Card) `{ opdCardId, empId, visitDate, location, amount (null = ไม่ใส่), status ('' \| completed \| exception), closedDate, closedBy, createdBy/At, updatedBy/At }` — ใส่/แก้ที่ Dashboard › Total Referrals › รายละเอียด หรือ Hospital Expense › “ใส่ข้อมูลย้อนหลัง” (ล้างทั้ง Expense และสถานะ = ลบเอกสาร) · Expense นับใน Hospital Expense ตามวันรับบริการ · status นับใน A. Referral Follow-up ตามวันรับบริการ (ไม่ใส่ = Pending) · Referral ที่มี Card แล้วใส่ไม่ได้ (กันนับซ้ำ) |

> **เพิ่ม collection ใหม่ (หรือ subcollection) ต้องเพิ่มใน `ALL_COLLECTIONS` ของ `/import_export.html` (ไฟล์ที่ root — ไม่ขึ้น git) ด้วยทุกครั้ง** ไม่งั้น Export All / Backup จะไม่มี collection นั้น · เพิ่มแค่ field ใน collection เดิมไม่ต้องแก้ (export ทั้งเอกสาร)

field ที่เพิ่มใน collection เดิม: `medicine/{id}.minStock` (จุดสั่งซื้อขั้นต่ำที่ตั้งเอง · ROP = max(คำนวณ, minStock)), `medicine/{id}.active` (false = Inactive: ไม่แสดงในบันทึกการรักษา ไม่สร้าง Alert ไม่อยู่ในรอบตรวจ/จัดซื้อ · เปิด/ปิดที่หน้าคลังยา), `medicine/{id}.lots` `[{ id, lotNo, expiry, qty }]` (ยาเดิมที่ยังไม่มี lots = 1 Lot จาก qty/expiry เดิม · `qty`/`expiry` ยังเขียนเป็นยอดรวม/วันหมดอายุเร็วสุดให้หน้าเว็บเก่าใช้ได้ ถ้าหน้าเว็บเก่าเปลี่ยน `qty` ระบบปรับ Lot ให้ตรงอัตโนมัติ), `medicine/{id}.purchase` `{ price (ต่อหน่วยสั่ง · null = ยังไม่ตั้ง), packUnit, packSize (1 หน่วยสั่ง = กี่หน่วยสต็อก), orderName, seq (ลำดับในใบสั่งจากไฟล์ที่นำเข้า) }` + `purchaseBy/At` (ราคาสำหรับใบสั่งยา · ตั้ง/นำเข้าจาก Excel ที่ คลังยา › ราคา / ใบสั่งยา `#/procurement-settings` เฉพาะ admin · ยาใหม่จากการนำเข้าสร้างด้วย field เดียวกับระบบเดิม คงเหลือ 0), `medicine/{id}/transactions` เพิ่ม `lotId`/`lotNo`/`expiry`, `note` (ไม่บังคับ เช่น รอบจัดซื้อ / site ที่จ่ายให้) และ type `adjust-in`/`adjust-out` (ปรับยอดจาก Lot/Stock Inspection), `employees/{id}/opdCard.queueId` (optional — มีเฉพาะการรักษาที่มาจากคิว), `employees/{id}/opdCard.referral` `{ hospital, referralDate, dueDate }` (มีเมื่อติ๊กส่งต่อ — ข้อมูลเก่าใช้ประเภทบริการ “ส่งต่อ/แนะนำ” แทน)

วันหยุดนักขัตฤกษ์มาจากปฏิทินสาธารณะของ Google (`en.th#holiday@group.v.calendar.google.com`, ไฟล์ `.ics` ไม่ต้องใช้ API key, เฉพาะ event ที่เป็น *Public holiday*) — `scripts/fetch-holidays.mjs` แปลงเป็น `app/data/holidays.json` ตอน deploy (workflow รันทุกวันจันทร์ด้วย) เพราะเบราว์เซอร์ดึง `.ics` ของ Google ตรงไม่ได้ (CORS) · รันเองบนเครื่อง: `node scripts/fetch-holidays.mjs` · ถ้าโหลดไม่ได้หรือไม่มีข้อมูลของปีนั้น Due Date จะนับเฉพาะเสาร์-อาทิตย์และ Card ถูกทำเครื่องหมายไว้

### Security Rules

ถ้า rules ปัจจุบันเขียนแยกราย collection ต้องเพิ่ม 2 collection นี้ (ใช้เงื่อนไขเดียวกับที่ใช้กับ `employees`) — ตัวอย่างถ้าเงื่อนไขเดิมคือ “login แล้ว”:

```
match /queue/{id}        { allow read, write: if request.auth != null; }
match /queueCounter/{id} { allow read, write: if request.auth != null; }
match /followups/{id}    { allow read, create, update: if request.auth != null; allow delete: if false; }
match /tasks/{id}        { allow read, create, update: if request.auth != null; allow delete: if false; }
match /taskMeta/{id}     { allow read, write: if request.auth != null; }
match /coordinations/{id}       { allow read, write: if request.auth != null; }
match /coordinationCounter/{id} { allow read, write: if request.auth != null; }
match /referralExpenses/{id}    { allow read, write: if request.auth != null; }
```

ถ้า rules ปัจจุบันเป็นแบบครอบทุก collection (`match /{document=**}`) ไม่ต้องแก้

### Index

query ที่ใช้มีแค่เงื่อนไขเท่ากับ / `in` → **ไม่ต้องสร้าง composite index**
- คิววันนี้: `location ==` + `date ==` (ฟังแบบ real-time)
- คิวค้าง: `location ==` + `status in [waiting, in_progress, observe]`

ถ้า Firestore แจ้งให้สร้าง index (error `failed-precondition`) ใน console ของเบราว์เซอร์จะมีลิงก์สร้าง index ให้กดได้ทันที

## Checklist ทดสอบกับข้อมูลจริง (ก่อน deploy)

เปิด http://localhost:5173 (โหมดข้อมูลจริง) แล้ว login ด้วยบัญชี staff — แนะนำใช้พนักงานทดสอบ 1 คน

1. **Login / สิทธิ์** — ชื่อ + location ถูกต้อง, admin เปลี่ยน location ได้
2. **ค้นหาพนักงาน** — Enter แสดงทั้งหมด, CN ถอดรหัสถูก, ประวัติการรักษาตรงกับระบบเดิม
3. **คิว** — เพิ่มคิว (ได้เลข #1 ของวัน), เปิดอีกเครื่อง/อีกแท็บเห็นคิวทันที, เปลี่ยน ESI, ย้ายห้องสังเกต, ยกเลิก
   - ถ้าขึ้น “ไม่มีสิทธิ์เข้าถึงข้อมูลนี้” → เพิ่ม rules ด้านบน
4. **เริ่มตรวจ → บันทึกและปิดคิว** — ข้อมูลจากคิวถูกกรอก, บันทึกแล้วคิวเป็น “เสร็จสิ้น”, เปิดระบบเดิมเห็นการรักษาครั้งนี้ปกติ, สต็อกยาถูกตัด
5. **รายงาน** — ตัวเลขตรงกับรายงานระบบเดิมในช่วงเดียวกัน, Export Excel เปิดได้
6. **คลังยา** — รับเข้า/จ่ายออก, ประวัติเคลื่อนไหว
7. **คิวค้างข้ามวัน** — วันถัดไปหน้าคิวต้องแจ้ง “มีคิวค้างจากวันก่อน” ถ้ามีคิวที่ไม่ได้ปิด

## Deploy บน GitHub Pages (ยังไม่ได้ทำ)

ไฟล์ workflow อยู่ที่ `.github/workflows/deploy-pages.yml` — deploy เฉพาะโฟลเดอร์ `app/` เมื่อ push เข้า branch `main`

1. ทดสอบบนเครื่องกับข้อมูลจริงก่อน: เปิด http://localhost:5173 แล้ว login ด้วยบัญชี staff
2. สร้าง repo บน GitHub แล้ว push โฟลเดอร์โปรเจกต์นี้ขึ้น branch `main`
   - ระวัง: `index.html` (ระบบเดิม) และ `index-mock.html` จะถูก push ขึ้นไปด้วยถ้าอยู่ในโฟลเดอร์เดียวกัน แม้ workflow จะ deploy แค่ `app/` — ถ้า repo เป็น public ควรแยกออกหรือใส่ `.gitignore`
3. GitHub → Settings → Pages → Build and deployment → Source: **GitHub Actions**
4. Firebase Console → Authentication → Settings → Authorized domains → เพิ่ม `<user>.github.io` (ไม่งั้น Google login จะขึ้น error `auth/unauthorized-domain`)
5. เปิด `https://<user>.github.io/<repo>/` แล้วทดสอบ login, ค้นหาพนักงาน, บันทึกการรักษา, รายงาน, คลังยา

หมายเหตุ: GitHub Pages cache ไฟล์ประมาณ 10 นาที หลัง deploy ผู้ใช้อาจต้องรีเฟรช (Ctrl+F5) ถึงจะเห็นเวอร์ชันใหม่


### Safety Stock / จุดสั่งซื้อ (js/core/safety-stock.js)

คำนวณจากยาที่จ่ายให้ผู้ป่วย + จ่ายให้สาขาอื่น (transactions subType “Distribute to Other site”) ใน 52 สัปดาห์ล่าสุด (ไม่นับเบิกใช้ภายใน/ตัดหมดอายุ) · d = ใช้เฉลี่ย/สัปดาห์, σ = SD รายสัปดาห์

- Safety Stock = 1.65 × σ × √2 (ระดับบริการ 95%, รอยา 2 สัปดาห์)
- จุดสั่งซื้อ (ROP) = d × 2 + SS → คงเหลือ ≤ ROP = “ใกล้หมด” + Low Stock Alert (แทนเกณฑ์ LOW_STOCK = 25 เดิม)
- เป้าหมายรอบจัดซื้อ = d × (8.7 + 2) + 1.65 × σ × √10.7 · จำนวนแนะนำ = เป้าหมาย − คงเหลือ (เติมให้ในรอบจัดซื้อ)
- ค่าคงที่อยู่ใน config.js (SS_*)

### ส่งยอดรายวันไป Google Sheet
`js/data/emr-sync.js` + `js/core/daily-counts.js` · ฝั่งรับ: `apps-script/emr-daily/` (วิธีติดตั้ง + นิยามยอด)

- เปิดใช้โดยใส่ `EMR_SYNC_URL` ใน `config.js` (ว่าง = ปิด) · โหมด mock / emu ลงแท็บ `EMR_Daily_TEST` โดยใส่รหัสทดสอบเมื่อกด "ส่งยอดใหม่" ครั้งแรก
- ส่งเมื่อ login และทุกครั้งที่บันทึกการรักษา (นับใหม่ทั้งวันตามวันรับบริการ) · ส่งไม่สำเร็จ = ส่งซ้ำเอง · ปุ่ม "ส่งยอดใหม่" ที่หน้ารายงาน

### Dashboard — Executive Summary (#/dashboard)
อ่านอย่างเดียว · หน้าเดียวแนวนอน · ไฟล์: `js/views/dashboard.js` (หน้าจอ + Drawer + PDF), `js/core/dashboard-calc.js` (Business Rules), `js/data/dashboard-data.js` (โหลดข้อมูล)

- **แหล่งข้อมูล** (แต่ละแหล่ง retry 3 ครั้ง · ล้มเหลว = แสดงข้อมูลล่าสุดพร้อม "Data Not Updated" + เวลา)
  - Clinic Web App: `opdCard` + `employees` · Task Center: `followups`, `tasks`, `coordinations` — Refresh อัตโนมัติทุก `DASH_REFRESH_MIN` (5) นาที
  - ความพึงพอใจตั้งแต่ `CSAT_NEW_FROM` (28 ธ.ค. 2026): ชีต `2027_VOC` + ยอดผู้รับบริการจาก `EMR_Daily` ผ่าน Apps Script (เฉพาะค่าเฉลี่ยรายวัน · 3 ด้าน) · โหมด mock / emu ใช้ตั้งแต่คำตอบแรก เมื่อใส่รหัสทดสอบแล้ว
  - ก่อนหน้านั้น: Google Sheets `CSAT_SHEET_ID` แท็บ `Daily_Summary` + `OLD_Summary` (ข้อมูลย้อนหลัง · ใช้เฉพาะวันก่อนวันแรกของ `Daily_Summary` — ช่วงที่ซ้อนกันใช้ `Daily_Summary`) (ต้องแชร์ลิงก์ให้ดูได้) — ทุก `DASH_CSAT_REFRESH_MIN` (15) นาที · ใช้เฉพาะแถวที่มี Helper Column
  - ผู้ใช้ทั่วไปเห็นเฉพาะ location ของตัวเอง (opdCard/followups) · Admin เห็นทุก location
- **KPI**: Total Visits · Avg. Daily Visits = Visits ÷ วันเปิดบริการ (`CLINIC_OPEN_WEEKDAYS` ไม่นับวันหยุดนักขัตฤกษ์) · Observe = ประเภทบริการ "ใช้ห้องสังเกตอาการ" · Accident = ประเภทบริการ "อุบัติเหตุ" · Emergency = ESI 1–2 · Referrals · Hospital Expense = เฉพาะ `expenseStatus = received` ตามวันส่งต่อ + Expense ย้อนหลังของ Referral เก่า (`referralExpenses`) ตามวันรับบริการ (ซ่อน/แสดงด้วยสวิตช์ จำค่าใน localStorage)
- **Service Trend**: เส้น = งวดที่เลือก · พื้นแรเงา = งวดเทียบ (วางตามลำดับวัน/สัปดาห์/เดือนที่เปิดบริการ ไม่ใช่วันที่ตรงกัน)
- **เปรียบเทียบ**: ค่าเปลี่ยน + % · ฐานเป็น 0 = "N/A Zero Baseline" · ไม่มีข้อมูลงวดเทียบ = "No Comparison Data" · ค่าเริ่มต้น = เดือน/ไตรมาส/ปีก่อนหน้า หรือช่วงยาวเท่ากันก่อนหน้า
- **Service Trend**: ≤31 วัน รายวัน · ≤90 วัน รายสัปดาห์ · >90 วัน รายเดือน · วันปิดที่ไม่มีผู้รับบริการไม่แสดง
- **Operational Workload**: A. Referral Follow-up (ฐาน = Total Referrals ในงวด · แต่ละ Referral นับครั้งเดียวตามสถานะปัจจุบัน: Completed / Not Available (= exception) / Pending (ยังเปิด หรือ Referral เก่าที่ยังไม่ระบุสถานะ); ผลรวม 100%) · B. Other Activities: Workplace Health Support / Other Activities = งาน Coordination ที่เลือก "แสดงใน Dashboard" และมี Action ในงวด (ยังนับใน Coordination ตามเดิม) · Health Education = รอเชื่อมต่อแหล่งข้อมูลภายนอก · C. Medication: Inspection Completion = Stock Inspection (quarterly) ที่ปิดแล้ว ÷ Stock Inspection ของงวด (ครบกำหนดในงวด หรือปิดงานในงวด) (ไม่นับ Alert / Procurement); Stock Discrepancy = จำนวนยาที่หมดตอน Stock Inspection (นับได้รวม 0) · Expiry Discrepancy = จำนวนยาที่มี Lot หมดอายุตอน Stock Inspection (≤ วันที่ตรวจ และยังมีของ) — แสดง % = จำนวน ÷ ยาที่ตรวจ (Stock / Expiry) · นับเฉพาะผลตรวจ Stock Inspection ตามวันที่ตรวจ (ไม่นับ Inventory Alert) · รายละเอียดแสดงเฉพาะยาที่หมด/หมดอายุ
- **Coordination**: Total = เคสที่สร้างหรือมี Follow-up ในงวด · สถานะ ณ วันสิ้นงวด · Pending = ยังไม่ปิด ณ วันสิ้นงวด
- **Customer Satisfaction** (สูตรเดียวกับสรุปรายเดือนในชีต): Satisfaction = ค่าเฉลี่ยคะแนนรายวัน (วันที่มีผู้ตอบ) ÷ 5 × 100 · Response Rate = Σผู้ตอบ ÷ Σผู้รับบริการ · KPI เทียบเป้า `CSAT_KPI_TARGET` (95%)
- **Export PNG / PDF**: ดาวน์โหลดไฟล์ทันที (ไม่ผ่านหน้าต่างพิมพ์) · PNG = ภาพเต็มหน้า · PDF = A4 แนวนอน 1 หน้า (ตัวเลขรวมเท่านั้น ไม่มี CN/ชื่อ) พร้อม Exported by / เวลา / ช่วงเวลา / เวลาแหล่งข้อมูล
- ตั้งค่าใน `js/config.js`: `ORG_NAME`, `CLINIC_OPEN_WEEKDAYS`, `CSAT_SHEET_ID`, `CSAT_SHEET_TAB`, `CSAT_SHEET_OLD_TAB`, `CSAT_KPI_TARGET`, `DASH_REFRESH_MIN`, `DASH_CSAT_REFRESH_MIN`
