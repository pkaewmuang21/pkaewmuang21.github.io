# ทดสอบด้วย Firestore Emulator

ใช้ทดสอบแอปกับ **Firestore ตัวจริงที่รันบนเครื่อง** ด้วยข้อมูลจาก backup โดยไม่แตะฐานข้อมูลจริง

```
แอป (localhost, ?mode=emu)
 ├─ Login (Google)         → Firebase Auth จริง     (login ด้วยบัญชีจริงเหมือนเดิม)
 ├─ ถอด/เข้ารหัส CN        → Cloud Functions จริง   (แค่เข้า/ถอดรหัส ไม่เขียน Firestore)
 └─ อ่าน/เขียนข้อมูลทั้งหมด → Firestore Emulator บนเครื่อง (127.0.0.1:8080)
```

| ไฟล์ | |
|---|---|
| `firebase.json` | ตั้งค่า emulator (Firestore 8080 · UI 4000) |
| `start-emu.cmd` / `start-emu.ps1` | เปิด emulator + โหลด/บันทึกข้อมูลใน `emulator/data` |
| `seed.mjs` | นำ backup JSON เข้า emulator ผ่าน REST (ข้อ 3) |
| `data/` | ข้อมูลใน emulator (สร้างเองตอนปิดครั้งแรก) — **ไม่ขึ้น git** เพราะเป็นข้อมูลสุขภาพจริง |

---

## 0. ติดตั้ง (ครั้งเดียว)

```powershell
winget install EclipseAdoptium.Temurin.25.JDK   # firebase-tools 16 ต้องใช้ Java 25 ขึ้นไป
npm i -g firebase-tools
```

เปิด PowerShell ใหม่ แล้วตรวจ:

```powershell
java -version       # ต้องขึ้น 25 ขึ้นไป (ถ้าขึ้น 21 = PATH ชี้ไป Java ของ Android Studio ก่อน)
firebase --version
```

ไม่ต้อง `firebase login`

## 1. เปิด emulator

ดับเบิลคลิก **`emulator\start-emu.cmd`** หรือใน PowerShell:

```powershell
cd <โฟลเดอร์โปรเจกต์ PGFirstaid_V4>
.\emulator\start-emu.cmd
```

- รอจนขึ้น `All emulators ready!` แล้ว**เปิดหน้าต่างนี้ทิ้งไว้**
- ถ้ามี `emulator\data` อยู่แล้ว จะโหลดข้อมูลครั้งก่อนให้เอง
- อยากเริ่มจากฐานข้อมูลว่าง: `.\emulator\start-emu.cmd -Fresh`

## 2. เปิดเว็บ (อีกหน้าต่าง)

รันที่**โฟลเดอร์บนสุดของโปรเจกต์** (ไม่ใช่ `app`) เพื่อให้เปิดได้ทั้งแอปและหน้า import:

```powershell
cd <โฟลเดอร์โปรเจกต์ PGFirstaid_V4>
npx serve -l 5173
```

## 3. นำ backup เข้า (ครั้งแรก หรือหลังล้างข้อมูล)

**แบบแนะนำ — script** (~10 วินาที ไม่ต้อง login) ใน PowerShell อีกหน้าต่าง ที่โฟลเดอร์บนสุดของโปรเจกต์:

```powershell
node emulator\seed.mjs pg-firstaid_full_backup_2026-12-12_0737.json --clear
```

- `--clear` = ล้างข้อมูลใน emulator ก่อนนำเข้า (ไม่ใส่ = เขียนทับเฉพาะ doc id ที่ตรงกัน)
- script ยิงได้เฉพาะ emulator บนเครื่อง (127.0.0.1) — ไม่มีทางไปเขียนฐานข้อมูลจริง
- จบแล้วจะสรุปจำนวนต่อ collection เช่น `employees: 393`, `employees/opdCard: 1726`

**แบบหน้าเว็บ** (ช้ากว่ามาก — หลายนาที ต้อง login):

1. เปิด **http://localhost:5173/import_export?emu=1**
   - ⚠ พิมพ์ `import_export` **ไม่มี `.html`** — ถ้าใส่ `.html` ตัว serve จะ redirect แล้ว `?emu=1` หาย กลายเป็นต่อฐานข้อมูลจริง
   - ต้องเห็น**แถบสีเขียว "EMULATOR · 127.0.0.1:8080"** ด้านบน และชื่อแท็บขึ้นต้น `[EMULATOR]` — ไม่เห็น = **ห้ามกด Import**
2. กด **เข้าสู่ระบบ** (Google บัญชีจริง)
3. หัวข้อ **Import / Export All Tables (JSON)** → เลือกไฟล์ backup → Import → **กดครั้งเดียวแล้วรอ** ข้อความ "Import เสร็จสิ้น" (ระหว่างนั้นค้างที่ "กำลัง import employees…" นานได้ — ปกติ)

ตรวจผลที่ http://127.0.0.1:4000 › Firestore

> ต้องมีอีเมลของคุณในตาราง `staff` ของ backup ไม่งั้น login เข้าแอปไม่ได้ (บัญชีไม่ได้รับสิทธิ์)

## 4. ใช้แอป

เปิด **http://localhost:5173/app/?mode=emu** → login ด้วย Google

- มุมบนต้องเห็นป้าย **Emulator** — ไม่เห็น = กำลังใช้ข้อมูลจริง
- เปิดครั้งแรกจะช้าสักพัก: ถอดรหัส CN ทุกคนผ่าน Cloud Functions จริง (cache แยกจากของจริง ชื่อขึ้นต้น `emu_`)
- กด save อะไรก็ลง emulator เท่านั้น

## 5. ดู / แก้ข้อมูล

**http://127.0.0.1:4000** › แท็บ **Firestore**

- ดูทุก collection และ subcollection เช่น `employees/{id}/opdCard`, `medicine/{id}/transactions`
- แก้ / ลบเอกสารได้ตรงๆ · **Clear all data** = ล้างทั้งหมด

## 6. ปิด

กด **Ctrl+C** ในหน้าต่าง emulator → บันทึกข้อมูลลง `emulator\data` แล้วปิด

- ⚠ ปิดด้วยปุ่ม X ของหน้าต่าง = **ข้อมูลไม่ถูกบันทึก**
- เปิดครั้งหน้า (ข้อ 1) ข้อมูลจะกลับมาเหมือนเดิม

## เริ่มใหม่จาก backup

- `node emulator\seed.mjs <backup.json> --clear` (ล้างแล้วนำเข้าใหม่ ไม่ต้องปิด emulator)
- `.\emulator\start-emu.cmd -Fresh` แล้วทำข้อ 3 ใหม่ (ตอนปิดจะเขียนทับ `emulator\data`)
- หรือ Clear all data ใน UI แล้วทำข้อ 3 ใหม่
- หรือปิด emulator แล้วลบโฟลเดอร์ `emulator\data`

---

## ข้อควรรู้

- **Security rules ไม่ถูกตรวจ** — emulator ไม่มีไฟล์ rules จึงอนุญาตทุกอย่าง ทดสอบเรื่องสิทธิ์ไม่ได้ (ถ้าต้องการ copy rules จาก Firebase Console มาใส่ `firestore.rules` แล้วเพิ่มใน `firebase.json`)
- **ข้อมูลสุขภาพจริง** อยู่ใน `emulator\data` บนเครื่องนี้ — ใช้บนเครื่องตัวเองเท่านั้น (`.gitignore` กันไว้แล้ว)
- **โหมด emu ใช้ได้เฉพาะ localhost** — บนเว็บจริงใส่ `?mode=emu` ก็ยังเป็นข้อมูลจริง
- **ตอนเปิดแอป** แอปส่งคำขอเปล่าไปปลุก `decryptText` (ไม่เกิน 1 ครั้ง / 15 นาที) อาจเห็น error 500 ใน Console ของ browser — ปกติ ไม่กระทบ
- หน้า import (`import_export.html`) อยู่นอก git (ระบบเดิม) — การแก้ `?emu=1` อยู่บนเครื่องนี้เท่านั้น

## แก้ปัญหา

| อาการ | ทางแก้ |
|---|---|
| `firebase-tools no longer supports Java version before 25` | ติดตั้ง Java 25 (ข้อ 0) แล้วเปิด PowerShell ใหม่ |
| `Port 8080 is not open` / `port taken` | มี emulator เปิดอยู่แล้ว (หรือโปรแกรมอื่นใช้พอร์ต) — ปิดหน้าต่าง emulator เดิมก่อน |
| หน้า import ไม่มีแถบสีเขียว | URL ต้องเป็น `/import_export?emu=1` (ไม่มี `.html`) และเปิดผ่าน `localhost` |
| แอปไม่มีป้าย Emulator | URL ต้องมี `?mode=emu` ก่อน `#` เช่น `/app/?mode=emu#/tasks` |
| Login แล้วขึ้น "บัญชีนี้ไม่ได้รับสิทธิ์" | ยังไม่ได้นำ backup เข้า หรือ backup ไม่มีอีเมลนี้ใน `staff` |
| แอปขึ้น "เชื่อมต่อระบบไม่สำเร็จ" / โหลดไม่จบ | emulator ยังไม่เปิดหรือปิดไปแล้ว — ทำข้อ 1 |
| หน้า import ค้างนาน / log emulator มี `Transaction lock timeout` | กด Import ซ้ำหรือรีเฟรชระหว่างนำเข้า ทำให้ชนกันเอง — รอให้จบ หรือใช้ `seed.mjs --clear` แทน |
| `seed.mjs` ขึ้น "ต่อ emulator ไม่ได้" | emulator ยังไม่เปิด — ทำข้อ 1 |
