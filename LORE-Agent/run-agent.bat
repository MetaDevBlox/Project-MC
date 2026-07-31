@echo off
title LORE Agent (self-healing)
:: Supervisor loop: the agent exits itself if spawn hangs (stale ghost session);
:: relaunching immediately always recovers. Ctrl+C twice to stop for real.
:loop
call npm start
echo.
echo Agent exited — relaunching in 3 seconds (Ctrl+C to stop)...
timeout /t 3 /nobreak >nul
goto loop
