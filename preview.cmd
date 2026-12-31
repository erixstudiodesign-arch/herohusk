@echo off
cd /d "%~dp0"
echo Iniciando preview local...
echo Abra: http://localhost:4173
start "" http://localhost:4173
npx.cmd vite preview --host 127.0.0.1 --port 4173 --strictPort
