# Installs (or updates) the Shed agent on a Windows PC of your tailnet. Run it in PowerShell opened as Administrator:
#   irm __SHED_SOURCE__/mesh/v1/install.ps1 | iex
# It needs Tailscale signed in to the same account as the Mac. It installs Node.js with winget if it is missing,
# copies the Shed agent to %LOCALAPPDATA%\Shed, lets only Tailscale addresses through the firewall on port __SHED_PORT__,
# and starts the agent now and whenever Windows starts. To remove it: & "$env:LOCALAPPDATA\Shed\uninstall.ps1"
$ErrorActionPreference = 'Stop'
$Source = '__SHED_SOURCE__'
$Port = __SHED_PORT__
$Dir = Join-Path $env:LOCALAPPDATA 'Shed'
$TaskName = 'Shed agent'
$HelperName = 'Shed Antigravity helper'
$Me = [Security.Principal.WindowsIdentity]::GetCurrent().Name # USERDOMAIN is wrong over SSH

function Say($text) { Write-Host "Shed: $text" -ForegroundColor Cyan }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Open PowerShell as Administrator (right-click > Run as administrator) and run the command again. It needs that once, for the firewall rule.' }

$tailscale = 'C:\Program Files\Tailscale\tailscale.exe'
if (-not (Test-Path $tailscale)) { throw 'Tailscale is not installed here. Install it from https://tailscale.com/download and sign in first.' }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Say 'Installing Node.js (LTS) with winget...'
  winget install -e --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements | Out-Host
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
  if (-not (Test-Path $node)) { throw 'Node.js did not install. Install it from https://nodejs.org and run this again.' }
}
$major = [int]((& $node -v).TrimStart('v').Split('.')[0])
if ($major -lt 20) { throw "Shed needs Node.js 20 or newer; this PC has $(& $node -v). Update it with: winget upgrade OpenJS.NodeJS.LTS" }

Say "Downloading the Shed agent from $Source ..."
Get-ScheduledTask -TaskName $TaskName, $HelperName -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match 'mesh-agent\.js|agy-helper\.js' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$bundle = Join-Path $env:TEMP 'shed-agent.tar'
Invoke-WebRequest -UseBasicParsing -Uri "$Source/mesh/v1/bundle.tar" -OutFile $bundle
& "$env:SystemRoot\System32\tar.exe" -x -f $bundle -C $Dir
if ($LASTEXITCODE -ne 0) { Remove-Item $bundle -Force -ErrorAction SilentlyContinue; throw "Failed to extract Shed bundle (tar exit $LASTEXITCODE)." }
Remove-Item $bundle -Force

# `shed` for agents on this PC (shed devices, shed send, ...).
Set-Content -Path (Join-Path $Dir 'shed.cmd') -Value "@echo off`r`n`"$node`" `"%~dp0bin\shed`" %*" -Encoding Default
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @($userPath -split ';' | Where-Object { $_ })
if (-not ($parts -contains $Dir)) { [Environment]::SetEnvironmentVariable('Path', (($parts + $Dir) -join ';'), 'User') }

Say "Allowing Tailscale devices (and only them) to reach port $Port ..."
Get-NetFirewallRule -DisplayName 'Shed agent (Tailscale only)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'Shed agent (Tailscale only)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress '100.64.0.0/10', 'fd7a:115c:a1e0::/48' -Program $node | Out-Null

# Runs as you in the background (no window, and before anyone signs in); restarts if it stops.
$log = Join-Path $Dir 'agent.log'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"`"$node`" `"$Dir\server\mesh-agent.js`" >> `"$log`" 2>&1`"" -WorkingDirectory $Dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $Me -LogonType S4U -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

# Antigravity's sign-in is only readable inside your own Windows session, so a helper there runs agy for the agent.
if (Get-Command agy -ErrorAction SilentlyContinue) {
  $helperLog = Join-Path $Dir 'agy-helper.log'
  $qNode = $node -replace "'", "''"
  $qScript = (Join-Path $Dir 'server\agy-helper.js') -replace "'", "''"
  $qLog = $helperLog -replace "'", "''"
  $helper = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -Command `"& '$qNode' '$qScript' *>> '$qLog'`"" -WorkingDirectory $Dir
  $atSignIn = New-ScheduledTaskTrigger -AtLogOn -User $Me
  $you = New-ScheduledTaskPrincipal -UserId $Me -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $HelperName -Action $helper -Trigger $atSignIn -Settings $settings -Principal $you -Force | Out-Null
  try {
    Start-ScheduledTask -TaskName $HelperName -ErrorAction Stop
    Say 'Antigravity found. It is offered while you are signed in to Windows.'
  } catch {
    Say 'Antigravity found. Its helper will start the next time you sign in to Windows.'
  }
}

Set-Content -Path (Join-Path $Dir 'uninstall.ps1') -Encoding UTF8 -Value @"
Stop-ScheduledTask -TaskName '$TaskName' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '$TaskName' -Confirm:`$false -ErrorAction SilentlyContinue
Stop-ScheduledTask -TaskName '$HelperName' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '$HelperName' -Confirm:`$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { `$_.CommandLine -match 'mesh-agent\.js|agy-helper\.js' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force }
Get-NetFirewallRule -DisplayName 'Shed agent (Tailscale only)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host 'Shed agent removed. Delete $Dir to remove its files and history.'
"@

Start-Sleep -Seconds 4
try { $status = (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4378/' -TimeoutSec 5).Content; Say "Running.`n$status" }
catch { Say "Installed, but it has not answered yet. Its log is $log" }
$agents = @('claude', 'codex', 'agy') | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue }
if (-not $agents) { Say 'No coding agent found. Files and folder links work now; for sessions install Claude Code (irm https://claude.ai/install.ps1 | iex) or Codex (npm i -g @openai/codex), sign in once, then run this installer again.' }
Say 'Done. Open the Devices page in Shed on your Mac: this PC shows up there.'
