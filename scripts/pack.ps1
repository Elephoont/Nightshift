# Makes dist\Nightshift-<version>.zip, to install Nightshift on another PC. It has no data of yours in it.
# That PC downloads Node from nodejs.org and the packages from npm when you run install.cmd there.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$zip = Join-Path $dist "Nightshift-$version.zip"
$items = 'install.cmd', 'nightshift.cmd', 'package.json', 'package-lock.json', 'tsconfig.json', 'README.md', 'PLAN.md', 'LICENSE', '.gitignore', 'src', 'ui', 'templates', 'scripts', 'server-watch', 'test'
Compress-Archive -LiteralPath ($items | ForEach-Object { Join-Path $root $_ }) -DestinationPath $zip -Force
$zip
