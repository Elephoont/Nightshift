# Tells Nightshift on another PC how the programs in watch.json are doing. It only looks at services,
# connections and the end of log files, and never changes or restarts anything. What it sends is a line
# per program, with nothing from the logs in it.
#   -Connect <code>  connects it to your Nightshift, tries it and has Windows run it every few minutes
#   -Disconnect      stops that again
#   -Show            shows what it would send, without sending it
param([string]$Connect, [switch]$Disconnect, [switch]$Show, [string]$Config = (Join-Path $PSScriptRoot 'watch.json'), [string]$TaskName = 'Nightshift server watch', [switch]$NoTask)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding $false
$folder = Split-Path $Config -Parent
$codeFile = Join-Path $folder 'connection.txt'
$memoryFile = Join-Path $folder 'memory.json'
$settings = Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json

# The new part of a log since the last look, as lines. The first time, only the end of it.
function Read-New([string]$file, $offset) {
  $stream = New-Object IO.FileStream $file, 'Open', 'Read', 'ReadWrite, Delete'
  try {
    $size = $stream.Length
    if ($null -eq $offset -or $offset -gt $size -or $size - $offset -gt 8MB) { $offset = [Math]::Max(0, $size - 8MB) }
    [void]$stream.Seek($offset, 'Begin')
    $bytes = New-Object byte[] ($size - $offset)
    $read = 0
    while ($read -lt $bytes.Length -and ($n = $stream.Read($bytes, $read, $bytes.Length - $read)) -gt 0) { $read += $n }
    # A line that's still being written waits until next time.
    $end = if ($read) { [Array]::LastIndexOf($bytes, [byte]10, $read - 1) + 1 } else { 0 }
    @{ Offset = $offset + $end; Lines = $utf8.GetString($bytes, 0, $end) -split "\r?\n" }
  } finally { $stream.Dispose() }
}

$memory = @{}
if (Test-Path -LiteralPath $memoryFile) { (Get-Content -Raw -Encoding UTF8 -LiteralPath $memoryFile | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $memory[$_.Name] = $_.Value } }
$line = [regex]'^(\d{4})\.(\d\d)\.(\d\d), (\d\d):(\d\d):(\d\d)[.\d]* UTC -> (?:\[[\d:]+\] )?(.*)$'
$all = $null

function Test-Program($p) {
  $now = [DateTime]::UtcNow
  $service = Get-CimInstance Win32_Service -Filter "Name='$($p.service)'"
  if (-not $service) { return "Its service, $($p.service), isn't on this PC." }

  # What the log says is remembered from look to look, also while the service is down.
  $old = $memory[$p.name]
  $m = @{ offset = $null; login = $null; logins = @(); failing = $false }
  if ($old) { $m.offset = $old.offset; $m.login = $old.login; $m.logins = @($old.logins); $m.failing = [bool]$old.failing }
  if ($p.log -and (Test-Path -LiteralPath $p.log)) {
    $new = Read-New $p.log $m.offset
    $m.offset = $new.Offset
    foreach ($text in $new.Lines) {
      $found = $line.Match($text)
      if (-not $found.Success) { continue }
      $said = $found.Groups[7].Value
      if ($p.login -and $said -cmatch $p.login) {
        $g = $found.Groups
        $m.login = (New-Object DateTime ([int]$g[1].Value), ([int]$g[2].Value), ([int]$g[3].Value), ([int]$g[4].Value), ([int]$g[5].Value), ([int]$g[6].Value), 0, ([DateTimeKind]::Utc)).ToString('o')
        $m.logins += $m.login
      }
      elseif ($p.works -and $said -cmatch $p.works) { $m.failing = $false }
      elseif ($p.fails -and $said -cmatch $p.fails) { $m.failing = $true }
    }
    $m.logins = @($m.logins | Where-Object { $_ -and $now - ([DateTime]$_).ToUniversalTime() -lt [TimeSpan]::FromHours(1) })
  }
  $memory[$p.name] = $m

  if ($service.State -ne 'Running') { return "Its service isn't running. Windows says: $($service.State)." }
  if (-not $script:all) { $script:all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate }
  $ids = @([uint32]$service.ProcessId)
  $tree = @($script:all | Where-Object { $_.ProcessId -eq $service.ProcessId })
  while ($ids) {
    $children = @($script:all | Where-Object { $ids -contains $_.ParentProcessId -and $_.ProcessId -ne 0 })
    $tree += $children
    $ids = @($children | ForEach-Object ProcessId)
  }
  $since = ($tree | Select-Object -Last 1).CreationDate.ToUniversalTime()
  if ($now - $since -lt [TimeSpan]::FromMinutes(3)) { return $null } # it's still starting
  if ($m.logins.Count -ge 5) { return "It keeps restarting: $($m.logins.Count) times in the last hour." }
  $online = @(Get-NetTCPConnection -State Established -RemotePort 443 -ErrorAction SilentlyContinue | Where-Object { @($tree.ProcessId) -contains $_.OwningProcess }).Count
  if (-not $online) { return "It's running, but it has no connection to Discord." }
  if ($m.login -and ([DateTime]$m.login).ToUniversalTime() -lt $since.AddMinutes(-1)) { return "It hasn't signed in to Discord since it started." }
  if ($m.failing) { return $p.failsText }
}

function Get-Report {
  $checks = @(foreach ($p in $settings.programs) {
    $problem = try { Test-Program $p } catch { "It couldn't be checked: $($_.Exception.Message)" }
    @{ name = $p.name; ok = -not $problem; text = $(if ($problem) { [string]$problem } else { 'It runs, is online and does its job.' }) }
  })
  if ($settings.leastFreeGB) {
    $free = [Math]::Floor((New-Object IO.DriveInfo $env:SystemDrive).AvailableFreeSpace / 1GB)
    $checks += @{ name = "Disk of $env:COMPUTERNAME"; ok = $free -ge $settings.leastFreeGB; text = "$free GB free on $env:SystemDrive" }
  }
  $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  @{ name = $env:COMPUTERNAME; at = $at; everyMinutes = [int]$settings.everyMinutes; checks = $checks } | ConvertTo-Json -Depth 4 -Compress
}

function Send-Report([string]$code) {
  $address, $key = $code.Trim() -split '#', 2
  $bytes = $utf8.GetBytes((Get-Report))
  $hmac = New-Object Security.Cryptography.HMACSHA256 -ArgumentList (, $utf8.GetBytes($key))
  $signature = -join ($hmac.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
  $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest -UseBasicParsing -Uri $address -Method Post -Body $bytes -ContentType 'application/json' -Headers @{ 'x-nightshift-signature' = $signature } -TimeoutSec 20 | Out-Null
  [IO.File]::WriteAllText($memoryFile, ($memory | ConvertTo-Json -Depth 4), $utf8)
}

if ($Show) { Get-Report; return }
if ($Disconnect) {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
  foreach ($file in $codeFile, $memoryFile) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
  'It no longer reports to Nightshift.'
  return
}
if ($Connect) {
  if ($Connect.Trim() -notmatch '^https?://[^#\s]+/report#[0-9a-f]{32}$') { throw "That isn't a connection code. Copy it from Nightshift, under Settings, Other devices." }
  try { Send-Report $Connect } catch { throw "Nightshift couldn't be reached or didn't accept it, so nothing was set up. Is it running there, and did you allow it through the firewall? $($_.Exception.Message)" }
  [IO.File]::WriteAllText($codeFile, $Connect.Trim(), $utf8)
  if (-not $NoTask) {
    # conhost keeps a window from flashing up every few minutes.
    $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $settings.everyMinutes)
    $options = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $options -Description 'Tells Nightshift on another PC how the programs here are doing. It only looks.' -Force | Out-Null
  }
  "Connected. It reports every $($settings.everyMinutes) minutes while you're signed in to Windows here. Leave this folder where it is."
  return
}
if (-not (Test-Path -LiteralPath $codeFile)) { throw 'Not connected yet. Run connect.cmd first.' }
Send-Report (Get-Content -Raw -LiteralPath $codeFile)
