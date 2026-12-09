@echo off
chcp 65001 >nul
rem JCode voice module for Windows: wake word, dictation and speech, all local
where uv >nul 2>nul || powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
set "PATH=%USERPROFILE%\.local\bin;%PATH%"
uv run --no-project --python 3.12 "%~dp0setup_voice.py" || goto :fail
echo.
echo Готово. Закройте JCode через значок в трее и запустите снова.
pause
exit /b 0
:fail
echo.
echo Установка не удалась. Пришлите текст выше.
pause
exit /b 1
