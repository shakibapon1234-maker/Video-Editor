@echo off
setlocal
title Studio Flow - স্বাধীন টুল লঞ্চার
cd /d "%~dp0"

echo ==============================================================================
echo                  Studio Flow - স্বাধীন টুল লঞ্চার
echo ==============================================================================
echo.
echo [*] সব স্বাধীন টুলের লঞ্চার খোলা হচ্ছে...
echo.

start "" mshta.exe "%~dp0standalone-tools-launcher.hta"

echo [OK] লঞ্চার খোলা হয়েছে।
ping 127.0.0.1 -n 2 >nul
exit /b 0
