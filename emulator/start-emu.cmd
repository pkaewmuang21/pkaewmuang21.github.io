@echo off
rem Double-click to start the Firestore Emulator (add -Fresh to start from an empty database). See README.md
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-emu.ps1" %*
pause
