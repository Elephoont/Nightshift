# Watches what happens on this PC, for routines that start on that and for messages that wait until you leave.
# pc.ts starts this only if something needs it, and only once.
#   in    JSON with programs, the names to look for, whenever that changes
#   out   every few seconds, JSON with idle (seconds), locked, running (those of the names that are) and crashes
# It only looks. It ends by itself when Nightshift does, because that closes stdin.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Pc {
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size; public uint Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int what, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
  public static double Idle() {
    var info = new LastInput(); info.Size = 8;
    return GetLastInputInfo(ref info) ? unchecked(GetTickCount() - info.Time) / 1000.0 : 0;
  }
  // WTSSessionInfoEx: a level, then the session's number, its state and flags. 0 is locked and 1 is not.
  public static bool Locked() {
    IntPtr buffer; int bytes;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, 25, out buffer, out bytes)) return false;
    try { return bytes >= 20 && Marshal.ReadInt32(buffer) == 1 && Marshal.ReadInt32(buffer, 16) == 0; } finally { WTSFreeMemory(buffer); }
  }
}
'@
$reader = New-Object IO.StreamReader ([Console]::OpenStandardInput()), (New-Object Text.UTF8Encoding $false)
$next = $reader.ReadLineAsync()
$programs = @()
$since = Get-Date
$round = 0
while ($true) {
  while ($next.IsCompleted) {
    if ($null -eq $next.Result) { exit 0 }
    $programs = @(($next.Result | ConvertFrom-Json).programs)
    $next = $reader.ReadLineAsync()
  }
  $running = @()
  if ($programs) {
    $names = @{}
    foreach ($p in [Diagnostics.Process]::GetProcesses()) { $names[$p.ProcessName] = 1; $p.Dispose() }
    $running = @($programs | Where-Object { $names[($_ -replace '\.exe$', '')] })
  }
  $crashes = @()
  # Windows writes these down a moment after they happen, so there's no point in looking all the time.
  if ($round++ % 3 -eq 0) {
    $until = Get-Date
    try {
      foreach ($e in Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', 'Application Hang'; Id = 1000, 1002; StartTime = $since; EndTime = $until }) {
        if ($e.TimeCreated -le $since) { continue }
        $hang = $e.Id -eq 1002
        $crashes += @{ program = [string]$e.Properties[0].Value; hang = $hang; version = [string]$e.Properties[1].Value; module = $(if (-not $hang) { [string]$e.Properties[3].Value }); at = $e.TimeCreated.ToString('HH:mm') }
      }
    } catch {} # it's an error if there are none
    $since = $until
  }
  [Console]::Out.WriteLine((@{ idle = [int][Pc]::Idle(); locked = [Pc]::Locked(); running = @($running); crashes = @($crashes) } | ConvertTo-Json -Compress -Depth 3))
  [Console]::Out.Flush()
  Start-Sleep -Seconds 5
}
