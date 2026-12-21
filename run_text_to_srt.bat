@echo off
setlocal
title Text to SRT - Studio Flow
cd /d "%~dp0"

echo ==============================================================================
echo                     Text to SRT - স্বাধীন সাবটাইটেল টুল
echo ==============================================================================
echo.
echo [*] Text to SRT টুলটি ডিফল্ট ব্রাউজারে খোলা হচ্ছে...
echo.

start "" "%~dp0text-to-srt.html"

echo [OK] টুলটি খোলা হয়েছে।
ping 127.0.0.1 -n 3 >nul
exit /b 0
