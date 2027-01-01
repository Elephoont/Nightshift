# Installs Nightshift for your Windows account, or updates the copy that's there. install.cmd runs this.
#   1. Offers to install the Claude CLI, if you don't have it.
#   2. Puts the new version in a folder of its own, next to the one you're using.
#   3. Stops the old one, saves the database and starts the new one. If that doesn't work, it goes back.
#   4. Adds Nightshift to the Start menu, to what starts when you sign in, and to Installed apps.
# Nothing here needs admin rights, and the Node installed on this PC isn't touched.
param(
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'Programs\Nightshift'),
  [string]$Data = (Join-Path $env:LOCALAPPDATA 'Nightshift'),
  [string]$Key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Nightshift',
  [string]$Origin,     # where later updates come from, if that isn't the folder this script is in
  [switch]$Yes,        # don't ask anything
  [switch]$SkipClaude, # leave the Claude CLI as it is
  [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$source = Split-Path $PSScriptRoot -Parent
if (-not $Origin) { $Origin = $source }
$flag = '--disable-warning=ExperimentalWarning'

function Confirm-Step([string]$question) {
  if ($Yes) { return $true }
  (Read-Host "$question [Y/n]") -notmatch '^\s*n'
}
function Write-Text([string]$file, [string]$text) { [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $false)) }
# Runs launch.ts of one version, and returns what it said and how it ended.
function Invoke-Version([string]$app, [string[]]$options) {
  $said = & (Join-Path $app 'runtime\node\node.exe') $flag (Join-Path $app 'src\launch.ts') @options
  [pscustomobject]@{ Text = ($said -join "`n").Trim(); Code = $LASTEXITCODE }
}
function Save-Launcher([string]$app) {
  Write-Text (Join-Path $Root 'nightshift.cmd') (@(
    '@echo off'
    'rem Starts the installed Nightshift. The installer rewrites this with every update.'
    'rem   --background  without opening the browser    --quit  stops it'
    'setlocal'
    'title Nightshift'
    'if defined NO_PROXY set "NO_PROXY=%NO_PROXY%,"'
    'set "NO_PROXY=%NO_PROXY%localhost,127.0.0.1"'
    "cd /d `"%~dp0$(Split-Path $app -Leaf)`""
    "`"runtime\node\node.exe`" $flag src\launch.ts %*"
    'if errorlevel 1 pause'
    ''
  ) -join "`r`n")
}

if ([IO.Path]::GetPathRoot($Root) -eq $Root -or $Data -eq $Root) { throw "That isn't a folder Nightshift can be installed in: $Root" }
$package = Get-Content -Raw -LiteralPath (Join-Path $source 'package.json') | ConvertFrom-Json
$marker = Join-Path $Root 'current.txt'
$old = if (Test-Path -LiteralPath $marker) { Join-Path $Root (Get-Content -Raw -LiteralPath $marker).Trim() }
if ($old -and -not (Test-Path -LiteralPath $old)) { $old = $null }
"$(if ($old) { 'Updating' } else { 'Installing' }) Nightshift $($package.version)"
"  Program: $Root"
"  Your routines, memory and history: $Data"
''

# 1. The Claude CLI
if (-not $SkipClaude) {
  $claude = Get-Command claude.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
  $usual = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
  if (-not $claude -and (Test-Path -LiteralPath $usual)) { $claude = $usual }
  if ($claude) { "The Claude CLI is here: $claude" }
  elseif (Confirm-Step "The Claude CLI isn't installed. Get it now with Anthropic's own installer, from claude.ai?") {
    powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = 'Tls12'; irm https://claude.ai/install.ps1 | iex"
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $usual)) { "That didn't work. Nightshift goes on without it. You can install it later, see Settings." }
  }
}

# 2. The new version, in a folder of its own
$app = Join-Path $Root "app-$($package.version)-$(Get-Date -Format 'yyyyMMddHHmmss')"
New-Item -ItemType Directory -Force $app | Out-Null
$switched = $false
$stopped = $false
$backup = $null
try {
  foreach ($item in 'package.json', 'package-lock.json', 'nightshift.cmd', 'README.md', 'PLAN.md', 'LICENSE', 'src', 'ui', 'templates', 'scripts', 'server-watch') {
    # A version before 1.18.44 doesn't know about this file, so an update that it prepares comes without.
    if ($item -eq 'LICENSE' -and -not (Test-Path -LiteralPath (Join-Path $source $item))) { continue }
    Copy-Item -LiteralPath (Join-Path $source $item) -Destination $app -Recurse
  }
  # Not needed to run it, but an update shows you what changed in the tests too.
  if (Test-Path -LiteralPath (Join-Path $source 'test')) { Copy-Item -LiteralPath (Join-Path $source 'test') -Destination $app -Recurse }
  # What was already downloaded to the source folder needn't be downloaded again. setup.ps1 gets the rest.
  $setup = Get-Content -Raw -LiteralPath (Join-Path $source 'scripts\setup.ps1')
  $wanted = [regex]::Match($setup, "version = '([\d.]+)'").Groups[1].Value
  $node = Join-Path $source 'runtime\node\node.exe'
  if ((Test-Path -LiteralPath $node) -and (& $node --version) -eq "v$wanted") {
    New-Item -ItemType Directory -Force (Join-Path $app 'runtime') | Out-Null
    Copy-Item -LiteralPath (Join-Path $source 'runtime\node') -Destination (Join-Path $app 'runtime') -Recurse
  }
  foreach ($name in $package.dependencies.PSObject.Properties.Name) {
    $from = Join-Path $source "node_modules\$name"
    if (-not (Test-Path -LiteralPath $from)) { continue }
    $to = Join-Path $app "node_modules\$name"
    New-Item -ItemType Directory -Force (Split-Path $to -Parent) | Out-Null
    Copy-Item -LiteralPath $from -Destination $to -Recurse
  }
  Write-Text (Join-Path $app 'installed.json') (@{ root = $Root; data = $Data; source = $Origin } | ConvertTo-Json)
  powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $app 'scripts\setup.ps1')
  if ($LASTEXITCODE -ne 0) { throw "Getting the new version ready didn't work. The lines above say why." }

  # 3. Switch over
  $state = (Invoke-Version $app '--status').Text
  if ($state -eq 'other') { throw "Another copy of Nightshift is running, such as one started from its own folder. Quit it with its icon next to the clock, then run this again." }
  if ($state -match '^running (\d+)$') {
    if ([int]$Matches[1] -gt 0 -and -not (Confirm-Step "Nightshift is working on $($Matches[1]) run(s), which will be cut off. Go on?")) { throw 'Stopped, as you asked. Nothing has changed.' }
    $stopped = $true
    $quit = Invoke-Version $app '--quit'
    if ($quit.Code -ne 0) { throw "The old version didn't stop. $($quit.Text)" }
  }

  New-Item -ItemType Directory -Force $Data | Out-Null
  $database = Join-Path $Data 'nightshift.db'
  $earlier = Join-Path $source 'data'
  if (Test-Path -LiteralPath $database) {
    $folder = Join-Path $Data 'backups'
    New-Item -ItemType Directory -Force $folder | Out-Null
    $backup = Join-Path $folder "before-$(Split-Path $app -Leaf)"
    New-Item -ItemType Directory $backup | Out-Null
    foreach ($end in '', '-wal', '-shm') { if (Test-Path -LiteralPath "$database$end") { Copy-Item -LiteralPath "$database$end" -Destination $backup } }
    Get-ChildItem -LiteralPath $folder -Directory -Filter 'before-app-*' | Sort-Object CreationTime -Descending | Select-Object -Skip 5 | Remove-Item -Recurse -Force
  } elseif ((Test-Path -LiteralPath (Join-Path $earlier 'nightshift.db')) -and (Confirm-Step "Copy the routines and history you made in $source too?")) {
    Get-ChildItem -LiteralPath $earlier -Force | Where-Object Name -ne 'copies' | Copy-Item -Destination $Data -Recurse -Force
  }

  $switched = $true
  $start = Invoke-Version $app $(if ($NoBrowser) { '--background' } else { @() })
  if ($start.Code -ne 0) { throw "The new version didn't start. $($start.Text)" }
  Save-Launcher $app
  Write-Text $marker (Split-Path $app -Leaf)
} catch {
  $problem = $_.Exception.Message
  if ($switched -and $backup) {
    foreach ($end in '', '-wal', '-shm') { Remove-Item -LiteralPath "$database$end" -Force -ErrorAction SilentlyContinue }
    Get-ChildItem -LiteralPath $backup -File | Copy-Item -Destination $Data -Force
  }
  Remove-Item -LiteralPath $app -Recurse -Force -ErrorAction SilentlyContinue
  if (-not $old -and -not (Get-ChildItem -LiteralPath $Root -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $Root -ErrorAction SilentlyContinue }
  ''
  $problem
  if ($old) {
    if ($stopped) {
      $back = Invoke-Version $old '--background'
      if ($back.Code -eq 0) { 'The version you had is running again, with everything as it was.' } else { "The version you had didn't start again either. $($back.Text)" }
    } else { 'The version you had is still there.' }
  }
  exit 1
}

# 4. Where Windows shows it. If any of this fails, Nightshift itself works all the same.
try {
  Copy-Item -LiteralPath (Join-Path $app 'ui\nightshift.ico') -Destination $Root -Force
  Copy-Item -LiteralPath (Join-Path $app 'scripts\uninstall.ps1') -Destination $Root -Force
  $menu = if ($env:NIGHTSHIFT_TEST_SHORTCUTS) { $env:NIGHTSHIFT_TEST_SHORTCUTS } else { Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs' }
  $link = Join-Path $app 'scripts\shortcut.ps1'
  # An update leaves these as you've set them.
  if (-not $old) {
    & $link -Link (Join-Path $menu 'Nightshift.lnk')
    & $link -Link (Join-Path $menu 'Startup\Nightshift.lnk') -Background
  }
  New-Item -Path $Key -Force | Out-Null
  $uninstall = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $Root 'uninstall.ps1')`""
  $size = [int]((Get-ChildItem -LiteralPath $app -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
  $about = @{ DisplayName = 'Nightshift'; DisplayVersion = $package.version; Publisher = 'You'; DisplayIcon = (Join-Path $Root 'nightshift.ico'); InstallLocation = $Root; DataLocation = $Data; UninstallString = $uninstall }
  foreach ($name in $about.Keys) { New-ItemProperty -Path $Key -Name $name -Value $about[$name] -Force | Out-Null }
  foreach ($pair in @('NoModify', 1), @('NoRepair', 1), @('EstimatedSize', $size)) { New-ItemProperty -Path $Key -Name $pair[0] -Value $pair[1] -PropertyType DWord -Force | Out-Null }
} catch { "Windows didn't take one of the shortcuts or the entry under Installed apps: $($_.Exception.Message)" }

# Keep the version before this one, in case you want to go back by hand.
$keep = @((Split-Path $app -Leaf)) + $(if ($old) { Split-Path $old -Leaf })
Get-ChildItem -LiteralPath $Root -Directory -Filter 'app-*' | Where-Object Name -notin $keep | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }

''
"Nightshift $($package.version) is $(if ($old) { 'up to date' } else { 'installed' }) and running. Look for the moon next to the clock."
if (-not $old) { "It starts by itself when you sign in to Windows. You can turn that off under Settings." }
exit 0
