# เปิด Firestore Emulator สำหรับทดสอบ PG Firstaid (วิธีใช้: emulator/README.md)
#   ข้อมูลเก็บใน emulator/data — โหลดตอนเปิด และบันทึกเมื่อปิดด้วย Ctrl+C
#   -Fresh : เริ่มจากฐานข้อมูลว่าง (ไม่โหลด emulator/data · ตอนปิดจะเขียนทับ)
param([switch]$Fresh)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# firebase-tools 16 ต้องใช้ Java 25 ขึ้นไป
if (-not (Get-Command java -ErrorAction SilentlyContinue)) { Write-Host 'ไม่พบ java — ติดตั้ง Java 25: winget install EclipseAdoptium.Temurin.25.JDK' -ForegroundColor Red; exit 1 }
$javaLine = cmd /c 'java -version 2>&1' | Select-Object -First 1   # ผ่าน cmd: กัน PowerShell 5.1 มองข้อความ stderr ของ java เป็น error
if ("$javaLine" -match '"(\d+)') { if ([int]$Matches[1] -lt 25) { Write-Host "Java ที่เจอ: $javaLine — firebase-tools ต้องใช้ 25 ขึ้นไป" -ForegroundColor Red; exit 1 } }
if (-not (Get-Command firebase -ErrorAction SilentlyContinue)) { Write-Host 'ไม่พบ firebase — npm i -g firebase-tools' -ForegroundColor Red; exit 1 }

# ลบ log เก่า — โตได้หลาย GB (เช่นตอน seed ขณะเปิดแอปค้างไว้) ทำให้ emulator ช้า · emulator สร้างใหม่เอง
foreach ($log in @('firebase-debug.log', 'firestore-debug.log', 'ui-debug.log')) {
  if (Test-Path $log) {
    try { Remove-Item $log -Force -ErrorAction Stop }
    catch { Write-Host "ลบ $log ไม่ได้ (emulator ตัวเก่ายังเปิดอยู่?)" -ForegroundColor Yellow }
  }
}

$args2 = @('emulators:start', '--only', 'firestore', '--project', 'pg-firstaid', '--export-on-exit', './data')
if (-not $Fresh -and (Test-Path './data/firebase-export-metadata.json')) { $args2 += @('--import', './data'); Write-Host 'โหลดข้อมูลจาก emulator/data' -ForegroundColor Green }
else { Write-Host 'เริ่มจากฐานข้อมูลว่าง — นำเข้า backup ที่ import_export.html?emu=1' -ForegroundColor Yellow }
Write-Host 'Emulator UI: http://127.0.0.1:4000  ·  ปิดด้วย Ctrl+C (ข้อมูลจะถูกบันทึกลง emulator/data)' -ForegroundColor Cyan
& firebase @args2
