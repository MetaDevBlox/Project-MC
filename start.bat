@echo off
setlocal enabledelayedexpansion
title Project LORE - Launcher
color 0A

echo ============================================
echo   PROJECT LORE - Full Stack Launcher
echo ============================================
echo.

:: ---------- Phase 1: Minecraft server ----------
call :checkport 55555
if !PORTOPEN!==1 (
    echo [server] Already running on port 55555 - skipping.
    goto AGENT
)
echo [server] Starting Minecraft server...
:: 1.20.1: the whole stack (mineflayer, prismarine-viewer, ViaProxy) supports it
:: natively — 1.20.4 fell in the viewer's support gap and rendered garbage blocks.
:: The server directory contains only the active 1.20.1 runtime.
:: `start /d <dir>` sets the child's working directory natively. The old form —
:: cmd /k "cd /d "%~dp0sub" && program" — nests quotes inside an already-quoted /k
:: string on a path containing a space ("Project MC"); the windows opened but their
:: programs never ran, so the agent silently never joined the world.
start "Minecraft Server" /d "%~dp0minecraft-server" cmd /k java -Xmx4G -Xms2G -jar server-1.20.1.jar nogui
set /a TRIES=0
:WAIT_SERVER
call :checkport 55555
if !PORTOPEN!==1 goto SERVER_UP
set /a TRIES+=1
if !TRIES! GEQ 40 (
    echo [server] ERROR: port 55555 never opened after 2 minutes.
    echo          Check the "Minecraft Server" window for the actual error.
    pause
    exit /b 1
)
timeout /t 3 /nobreak >nul
goto WAIT_SERVER
:SERVER_UP
echo [server] Online!
echo.

:: ---------- Phase 2: LORE agent (self-healing supervisor) ----------
:AGENT
call :checkport 3008
if !PORTOPEN!==1 (
    echo [agent] Already running - skipping.
    goto PROXY
)
echo [agent] Starting LORE agent...
start "LORE Agent" /d "%~dp0LORE-Agent" cmd /k run-agent.bat
set /a TRIES=0
:WAIT_AGENT
call :checkport 3008
if !PORTOPEN!==1 goto AGENT_UP
set /a TRIES+=1
if !TRIES! GEQ 60 (
    echo [agent] WARNING: dashboard not up after 3 minutes.
    echo         The agent auto-restarts on failures - check the "LORE Agent" window.
    goto PROXY
)
timeout /t 3 /nobreak >nul
goto WAIT_AGENT
:AGENT_UP
echo [agent] Online!
echo.

:: ---------- Phase 3: ViaProxy (lets ANY Minecraft version join) ----------
:PROXY
call :checkport 25565
if !PORTOPEN!==1 (
    echo [proxy] Already running - skipping.
    goto GEYSER
)
echo [proxy] Starting ViaProxy...
start "ViaProxy" /d "%~dp0viaproxy" cmd /k run-proxy.bat
echo.

:: ---------- Phase 4: Geyser (lets BEDROCK clients join the Java server) ----------
:: ViaProxy does NOT do this. ViaProxy translates between JAVA versions; the
:: viabedrock files in that folder go the other way (a Java client joining a Bedrock
:: server). Bedrock -> Java needs Geyser, which is a separate process on UDP 19132.
:GEYSER
call :checkudp 19132
if !PORTOPEN!==1 (
    echo [geyser] Already running - skipping.
    goto DONE
)
echo [geyser] Starting Geyser (Bedrock gateway)...
start "Geyser" /d "%~dp0geyser" cmd /k run-geyser.bat
echo.

:DONE
echo ============================================
echo   All systems launched.
echo.
echo   Java, ANY version   : localhost         port 25565   (ViaProxy)
echo   Java 1.20.1 direct  : localhost         port 55555
echo   BEDROCK  (phone/console/Win10) : YOUR-PC-IP  port 19132  (Geyser)
echo.
echo   Agent Dashboard + HUD           : http://localhost:3008
echo   Raw Agent Camera                : http://localhost:3007
echo.
echo   Phone (same Wi-Fi): http://YOUR-PC-IP:3008  (run ipconfig for the IP)
echo   Bedrock on THIS PC (Win10/11 Edition) needs a loopback exemption:
echo     CheckNetIsolation LoopbackExempt -a -n=Microsoft.MinecraftUWP_8wekyb3d8bbwe
echo   Joining from a phone or console instead? Then you do not need that.
echo.
echo   To stop: type "stop" in the Server window; close other windows.
echo ============================================
echo.
pause
exit /b 0

:: ---------- helper: sets PORTOPEN=1 if 127.0.0.1:%1 accepts connections ----------
:checkport
powershell -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %1); $c.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (set PORTOPEN=0) else (set PORTOPEN=1)
exit /b

:: ---------- helper: sets PORTOPEN=1 if UDP %1 is already bound ----------
:: Bedrock is UDP, so the TcpClient probe above cannot see it — a connectionless
:: socket has nothing to connect TO. Ask the OS for its UDP listener table instead.
:checkudp
powershell -Command "if (Get-NetUDPEndpoint -LocalPort %1 -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (set PORTOPEN=0) else (set PORTOPEN=1)
exit /b
