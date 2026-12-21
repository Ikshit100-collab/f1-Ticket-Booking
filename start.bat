@echo off
title F1 Scroll Animation Server
cd /d "%~dp0"
echo Starting localhost server for F1 Scroll Animation...
start "" http://localhost:8080/
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8080
pause
