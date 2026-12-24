@echo off
cd /d "%~dp0"
".venv\Scripts\python.exe" "host\app.py" %*
pause
