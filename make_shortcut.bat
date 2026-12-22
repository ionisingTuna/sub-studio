@echo off
rem Puts a "Subtitle Studio" shortcut with the app's icon on the desktop.
rem Another folder: make_shortcut.bat "D:\Some folder"
set "SS_DIR=%~dp0"
set "SS_TO=%~1"
powershell -NoProfile -Command "$d=$env:SS_DIR.TrimEnd('\'); $to=$env:SS_TO; if(-not $to){$to=[Environment]::GetFolderPath('Desktop')}; $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $to 'Subtitle Studio.lnk')); $s.TargetPath=(Join-Path $d 'run.bat'); $s.WorkingDirectory=$d; $s.IconLocation=(Join-Path $d 'static\icon.ico'); $s.WindowStyle=7; $s.Description='Subtitle Studio'; $s.Save(); Write-Host ('Shortcut created: ' + $s.FullName)"
if not defined SS_QUIET pause
