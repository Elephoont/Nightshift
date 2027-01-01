# Makes a shortcut to nightshift.cmd. Settings uses this for the Start menu and for starting at sign-in.
param([Parameter(Mandatory)][string]$Link, [switch]$Background)
$ErrorActionPreference = 'Stop'
$app = Split-Path $PSScriptRoot -Parent
# An installed copy has one nightshift.cmd that always starts the newest version.
$installed = Join-Path $app 'installed.json'
$root = if (Test-Path -LiteralPath $installed) { (Get-Content -Raw -Encoding UTF8 -LiteralPath $installed | ConvertFrom-Json).root } else { $app }
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Link)
$shortcut.TargetPath = Join-Path $root 'nightshift.cmd'
if ($Background) { $shortcut.Arguments = '--background' }
$shortcut.WorkingDirectory = $root
$shortcut.WindowStyle = 7 # minimised, because the window only shows for a moment
$icon = Join-Path $root 'nightshift.ico'
$shortcut.IconLocation = if (Test-Path -LiteralPath $icon) { $icon } else { Join-Path $app 'ui\nightshift.ico' }
$shortcut.Description = 'Runs your Nightshift routines'
$shortcut.Save()
