@echo off
rem Runs the AI Node with the Node.js it came with: makework-ai start, code, token, devices, forget, hardware.
rem Opened from Explorer with nothing to do, it starts the AI Node and keeps the window open.
if "%~1"=="" (
  "%~dp0runtime\node.exe" "%~dp0makework-ai.mjs" start
  pause
) else (
  "%~dp0runtime\node.exe" "%~dp0makework-ai.mjs" %*
)
