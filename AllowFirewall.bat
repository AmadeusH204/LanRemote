@echo off
echo Adding Windows Firewall rule for LanRemote (TCP 8080 + Node WebRTC UDP)...
netsh advfirewall firewall delete rule name="LanRemote TCP 8080" >nul 2>&1
netsh advfirewall firewall add rule name="LanRemote TCP 8080" dir=in action=allow protocol=TCP localport=8080 profile=private,domain
for /f "delims=" %%i in ('where node') do (
    netsh advfirewall firewall delete rule name="LanRemote Node WebRTC" >nul 2>&1
    netsh advfirewall firewall add rule name="LanRemote Node WebRTC" dir=in action=allow program="%%i" profile=private,domain
)
echo Done! If you got "Access Denied", right-click AllowFirewall.bat and choose "Run as administrator".
pause
