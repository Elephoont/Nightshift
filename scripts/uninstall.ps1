# Removes Nightshift from your Windows account. Installed apps in Windows Settings runs this.
# Your routines, memory and history stay unless you say otherwise. The Claude CLI and its sign-in always stay.
param(
  [string]$Root = $PSScriptRoot,
  [string]$Key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Nightshift',
  [switch]$Yes,        # don't ask anything, and keep your data
  [switch]$RemoveData
)
$ErrorActionPreference = 'Stop'
function Stop-Here([string]$text, [int]$code) {
  $text
  if (-not $Yes) { Read-Host 'Press Enter to close this window' | Out-Null }
  exit $code
}
try {
  $marker = Join-Path $Root 'current.txt'
  if (-not (Test-Path -LiteralPath $marker)) { Stop-Here "Nightshift isn't installed in $Root." 1 }
  $app = Join-Path $Root (Get-Content -Raw -LiteralPath $marker).Trim()
  $data = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $app 'installed.json') | ConvertFrom-Json).data
  if (-not $Yes) {
    if ((Read-Host 'Remove Nightshift from this PC? [y/N]') -notmatch '^\s*y') { Stop-Here 'Nothing has changed.' 0 }
    $RemoveData = (Read-Host "Also delete your routines, their memory and all history in $data? You can't get them back. [y/N]") -match '^\s*y'
  }

  # Out of the folder, or Windows wouldn't let it go.
  Set-Location $env:TEMP
  $said = & (Join-Path $app 'runtime\node\node.exe') '--disable-warning=ExperimentalWarning' (Join-Path $app 'src\launch.ts') '--quit'
  if ($LASTEXITCODE -ne 0) { Stop-Here "Nightshift didn't stop, so nothing was removed. $said" 1 }

  $menu = if ($env:NIGHTSHIFT_TEST_SHORTCUTS) { $env:NIGHTSHIFT_TEST_SHORTCUTS } else { Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs' }
  foreach ($link in 'Nightshift.lnk', 'Startup\Nightshift.lnk') { Remove-Item -LiteralPath (Join-Path $menu $link) -Force -ErrorAction SilentlyContinue }

  # Only what the installer put there, in case there's something of yours next to it.
  Get-ChildItem -LiteralPath $Root -Directory -Filter 'app-*' | ForEach-Object {
    for ($n = 1; (Test-Path -LiteralPath $_.FullName); $n++) {
      try { Remove-Item -LiteralPath $_.FullName -Recurse -Force } catch { if ($n -ge 10) { throw }; Start-Sleep -Milliseconds 500 }
    }
  }
  foreach ($file in 'nightshift.cmd', 'nightshift.ico', 'current.txt', 'uninstall.ps1') { Remove-Item -LiteralPath (Join-Path $Root $file) -Force -ErrorAction SilentlyContinue }
  if (-not (Get-ChildItem -LiteralPath $Root -Force)) { Remove-Item -LiteralPath $Root }
  if ($RemoveData -and (Test-Path -LiteralPath (Join-Path $data 'nightshift.db'))) {
    foreach ($name in 'routines', 'trash', 'sandboxes', 'homes', 'copies', 'undo', 'updates', 'backups', 'secrets', 'claude', 'codex', 'antigravity', 'browsers', 'screenshots', 'pictures', 'nightshift.db', 'nightshift.db-wal', 'nightshift.db-shm', 'nightshift.log', 'nightshift.log.old', 'about-me.md', 'ui-token') {
      $at = Join-Path $data $name
      if (Test-Path -LiteralPath $at) { Remove-Item -LiteralPath $at -Recurse -Force }
    }
    if (-not (Get-ChildItem -LiteralPath $data -Force)) { Remove-Item -LiteralPath $data }
  }
  if (Test-Path -LiteralPath $Key) { Remove-Item -LiteralPath $Key -Recurse }
} catch { Stop-Here "Removing Nightshift didn't work completely: $($_.Exception.Message)" 1 }
Stop-Here "Nightshift is gone.$(if (-not $RemoveData) { " Your routines and history are still in $data." })" 0
