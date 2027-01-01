# The icon next to the clock. tray.ts starts this and talks to it over stdin and stdout, one line at a time:
#   in    JSON with waiting (a number), paused (true or false) and maybe notify { title, text, page }
#   out   open <page>, pause, resume or quit
# It ends by itself when Nightshift does, because that closes stdin.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function New-Icon([bool]$waiting, [bool]$paused) {
  $bitmap = New-Object Drawing.Bitmap 32, 32
  $g = [Drawing.Graphics]::FromImage($bitmap)
  $g.SmoothingMode = 'AntiAlias'
  $back = New-Object Drawing.Drawing2D.GraphicsPath
  foreach ($corner in @(0, 0, 180), @(16, 0, 270), @(16, 16, 0), @(0, 16, 90)) { $back.AddArc($corner[0], $corner[1], 15, 15, $corner[2], 90) }
  $back.CloseFigure()
  $colour = if ($paused) { '#6b7471' } else { '#1f5c57' }
  $g.FillPath((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($colour))), $back)
  $moon = New-Object Drawing.Drawing2D.GraphicsPath
  $moon.AddEllipse(6, 7, 18, 18)
  $shade = New-Object Drawing.Drawing2D.GraphicsPath
  $shade.AddEllipse(12, 3, 16, 16)
  $region = New-Object Drawing.Region $moon
  $region.Exclude($shade)
  $g.FillRegion((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($(if ($paused) { '#d9ddd7' } else { '#f6d98a' })))), $region)
  if ($waiting) {
    $g.FillEllipse([Drawing.Brushes]::White, 18, 0, 14, 14)
    $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml('#d8452b'))), 20, 2, 10, 10)
  }
  $g.Dispose()
  [Drawing.Icon]::FromHandle($bitmap.GetHicon())
}
$icons = @{}
function Get-Icon([bool]$waiting, [bool]$paused) {
  $key = "$waiting $paused"
  if (-not $icons[$key]) { $icons[$key] = New-Icon $waiting $paused }
  $icons[$key]
}
function Send-Line([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }

$script:page = '/inbox'
$tray = New-Object Windows.Forms.NotifyIcon
$menu = New-Object Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Nightshift')
$open.Font = New-Object Drawing.Font $open.Font, 'Bold'
$open.add_Click({ Send-Line 'open /' })
$pause = $menu.Items.Add('Pause everything')
$pause.add_Click({ Send-Line $(if ($pause.Tag) { 'resume' } else { 'pause' }) })
[void]$menu.Items.Add('-')
$menu.Items.Add('Quit').add_Click({ Send-Line 'quit' })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ if ($_.Button -eq 'Left') { Send-Line 'open /' } })
$tray.add_BalloonTipClicked({ Send-Line "open $script:page" })
$tray.Icon = Get-Icon $false $false
$tray.Text = 'Nightshift'
$tray.Visible = $true

$reader = New-Object IO.StreamReader ([Console]::OpenStandardInput()), (New-Object Text.UTF8Encoding $false)
$script:next = $reader.ReadLineAsync()
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 200
$timer.add_Tick({
  while ($script:next.IsCompleted) {
    $line = $script:next.Result
    if ($null -eq $line) { $tray.Visible = $false; $timer.Stop(); [Windows.Forms.Application]::Exit(); return }
    $script:next = $reader.ReadLineAsync()
    $state = $line | ConvertFrom-Json
    $tray.Icon = Get-Icon ($state.waiting -gt 0) $state.paused
    $tray.Text = 'Nightshift' + $(if ($state.paused) { ', paused' }) + $(if ($state.waiting -gt 0) { ": $($state.waiting) in your inbox" })
    $pause.Tag = $state.paused
    $pause.Text = if ($state.paused) { 'Resume everything' } else { 'Pause everything' }
    if ($state.notify) {
      $script:page = $state.notify.page
      $tray.ShowBalloonTip(10000, $state.notify.title, $state.notify.text, 'None')
    }
  }
})
$timer.Start()
[Windows.Forms.Application]::Run()
$tray.Dispose()
