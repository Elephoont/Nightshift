# Gets Nightshift ready on a new PC. Everything goes inside this folder and nothing is installed
# system-wide, so it needs no admin rights. Safe to run again.
#   -Node <node.exe>   uses that one. Without it, Nightshift gets its own in runtime\node.
param([string]$Node)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '26.15.1'
$sha256 = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'

$root = Split-Path $PSScriptRoot -Parent
$own = Join-Path $root 'runtime\node'
if (-not $Node) { $Node = Join-Path $own 'node.exe' }
if (Test-Path -LiteralPath $Node) {
  "Using Node $(& $Node --version) from $Node"
} else {
  $name = "node-v$version-win-x64"
  $temp = Join-Path $root 'runtime\download'
  New-Item -ItemType Directory -Force $temp | Out-Null
  $zip = Join-Path $temp "$name.zip"
  "Downloading Node $version from nodejs.org..."
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$version/$name.zip" -OutFile $zip
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) {
    Remove-Item -LiteralPath $zip
    throw "The download doesn't match the expected checksum, so it was deleted. Try again, or on another network."
  }
  Expand-Archive -LiteralPath $zip -DestinationPath $temp -Force
  Move-Item -LiteralPath (Join-Path $temp $name) -Destination $own
  Remove-Item -LiteralPath $temp -Recurse
}

# Already there if this was copied from a folder that had them.
$wanted = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).dependencies
$missing = $wanted.PSObject.Properties | Where-Object {
  $file = Join-Path $root "node_modules\$($_.Name)\package.json"
  -not (Test-Path -LiteralPath $file) -or (Get-Content -Raw -LiteralPath $file | ConvertFrom-Json).version -ne $_.Value
}
if (-not $missing) { 'Ready.'; return }

'Installing packages...'
$folder = Split-Path $Node -Parent
$env:PATH = "$folder;$env:PATH"
# Some version managers keep npm somewhere else.
$npm = Join-Path $folder 'npm.cmd'
if (-not (Test-Path -LiteralPath $npm)) { $npm = 'npm' }
Push-Location $root
try {
  & $npm ci --omit=dev --no-fund --no-audit
  if ($LASTEXITCODE -ne 0) { throw "npm failed with code $LASTEXITCODE. The lines above say why." }
} finally { Pop-Location }
'Ready.'
