@echo off
cd /d "%~dp0"
echo [1/2] Installing Node.js dependencies...
call npm install
echo [2/2] Creating Python virtual environment and installing packages...
python -m venv .venv
".venv\Scripts\pip.exe" install -r requirements.txt
echo.
echo Setup complete!
echo Note: Place ffmpeg.exe in bin\ffmpeg.exe (or ensure ffmpeg is in your system PATH).
echo Run AllowFirewall.bat as administrator once, then launch LanRemote.vbs!
pause
