# Helper capteurs / ventilateurs (LibreHardwareMonitor). Doit tourner en administrateur.
# Protocole : une ligne JSON par message.
#   sortie : {"t":"hello",...} puis {"t":"snap",...} chaque seconde
#   entrée : {"cmd":"setFan","id":"...","pct":50} | {"cmd":"auto","id":"..."} | {"cmd":"autoAll"} | {"cmd":"quit"}
param([string]$Lib, [int]$IntervalMs = 1000)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Depth 6 -Compress)); [Console]::Out.Flush() }

try {
  foreach ($d in Get-ChildItem $Lib -Filter *.dll) {
    if ($d.Name -ne 'LibreHardwareMonitorLib.dll') { try { [Reflection.Assembly]::LoadFrom($d.FullName) | Out-Null } catch {} }
  }
  Add-Type -Path (Join-Path $Lib 'LibreHardwareMonitorLib.dll')
  Add-Type -TypeDefinition @"
using System; using System.Collections.Concurrent; using System.Threading;
public static class StdinPump {
  public static ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
  public static void Start() {
    Thread t = new Thread(delegate() {
      string l; while ((l = Console.In.ReadLine()) != null) Q.Enqueue(l);
      Q.Enqueue("{\"cmd\":\"quit\"}");
    });
    t.IsBackground = true; t.Start();
  }
}
"@
  [StdinPump]::Start()

  $pc = New-Object LibreHardwareMonitor.Hardware.Computer
  $pc.IsCpuEnabled = $true; $pc.IsGpuEnabled = $true; $pc.IsMotherboardEnabled = $true
  $pc.IsControllerEnabled = $true; $pc.IsPsuEnabled = $true; $pc.IsMemoryEnabled = $false; $pc.IsStorageEnabled = $false
  $pc.IsNetworkEnabled = $false
  $pc.Open()
} catch {
  Out-Json @{ t = 'error'; message = "$($_.Exception.Message)" }
  exit 2
}

$map = @{}        # identifier -> sensor
$touched = @{}    # identifiers de controles passes en mode manuel
$amd = $null
$amdControls = @{}
$keep = 'Temperature', 'Fan', 'Control', 'Load', 'Power', 'Clock'

function Collect($h, $rows, $hwList, $pnpIds) {
  $h.Update()
  [void]$hwList.Add(@{ name = $h.Name; type = "$($h.HardwareType)"; id = "$($h.Identifier)" })
  if ("$($h.HardwareType)" -eq 'GpuAmd' -and $h.PSObject.Properties['DeviceId'] -and $h.DeviceId) {
    $pnpIds["$($h.Identifier)"] = $h.DeviceId
  }
  foreach ($s in $h.Sensors) {
    $t = "$($s.SensorType)"
    if ($keep -notcontains $t) { continue }
    $id = "$($s.Identifier)"
    $map[$id] = $s
    $v = $s.Value; if ($null -ne $v -and [single]::IsNaN($v)) { $v = $null }
    $row = @{ i = $id; n = $s.Name; h = $h.Name; hid = "$($h.Identifier)"; ht = "$($h.HardwareType)"; t = $t; v = $(if ($null -ne $v) { [math]::Round([double]$v, 1) } else { $null }) }
    if ($t -eq 'Control' -and $s.Control) { $row.m = "$($s.Control.ControlMode)"; $row.ctl = $true }
    [void]$rows.Add($row)
  }
  foreach ($sh in $h.SubHardware) { Collect $sh $rows $hwList $pnpIds }
}

function Snapshot() {
  $rows = New-Object System.Collections.ArrayList
  $hw = New-Object System.Collections.ArrayList
  $pnpIds = @{}
  foreach ($h in $pc.Hardware) { Collect $h $rows $hw $pnpIds }
  if ($amd) {
    foreach ($fan in $amd.Devices) {
      $fan.Update()
      $match = @($hw | Where-Object { $_.type -eq 'GpuAmd' -and $fan.PnpId -and $pnpIds[$_.id] -eq $fan.PnpId })
      $unique = @($amd.Devices | Where-Object { $_.Name -eq $fan.Name }).Count -eq 1
      if ($match.Count -ne 1 -and $unique) {
        $match = @($hw | Where-Object { $_.type -eq 'GpuAmd' -and $_.name -eq $fan.Name })
      }
      $hwId = $fan.Id
      $id = $fan.Id
      $rpm = $null
      if ($match.Count -eq 1) {
        $hwId = $match[0].id
        $rpm = $rows | Where-Object { $_.hid -eq $hwId -and $_.t -eq 'Fan' } | Select-Object -First 1
        foreach ($legacy in @($rows | Where-Object { $_.hid -eq $hwId -and $_.t -eq 'Control' -and $_.n -match 'fan' })) {
          $rows.Remove($legacy)
        }
        $id = "$hwId/control/0"
      } else {
        [void]$hw.Add(@{ name = $fan.Name; type = 'GpuAmd'; id = $hwId })
      }
      $amdControls[$id] = $fan
      $rpmId = "$id/rpm"
      if ($rpm) {
        $rpmId = $rpm.i
        if ($null -ne $fan.Rpm) { $rpm.v = $fan.Rpm }
      } else {
        [void]$rows.Add(@{ i = $rpmId; n = 'GPU Fan'; h = $fan.Name; hid = $hwId; ht = 'GpuAmd'; t = 'Fan'; v = $fan.Rpm })
      }
      $temp = $fan.Temperature
      $hotspot = $fan.Hotspot
      if ($null -eq $temp) { $temp = ($rows | Where-Object { $_.hid -eq $hwId -and $_.t -eq 'Temperature' -and $_.n -match 'core' } | Select-Object -First 1).v }
      if ($null -eq $hotspot) { $hotspot = ($rows | Where-Object { $_.hid -eq $hwId -and $_.t -eq 'Temperature' -and $_.n -match 'hot ?spot|junction' } | Select-Object -First 1).v }
      if ($hwId -eq $fan.Id -and $null -ne $temp) {
        [void]$rows.Add(@{ i = "$id/temp"; n = 'GPU Core'; h = $fan.Name; hid = $hwId; ht = 'GpuAmd'; t = 'Temperature'; v = $temp })
      }
      [void]$rows.Add(@{ i = $id; n = 'GPU Fan'; h = $fan.Name; hid = $hwId; ht = 'GpuAmd'; t = 'Control'; v = $fan.Percent; ctl = $true;
        m = $(if ($null -ne $fan.Percent) { 'Software' } else { 'Default' }); min = $fan.MinPercent; canStop = $fan.CanStop;
        temp = $temp; hotspot = $hotspot; rpmId = $rpmId; backend = 'ADLX' })
    }
  }
  return @{ rows = $rows; hw = $hw }
}

try {
  if (Test-Path (Join-Path ([Environment]::SystemDirectory) 'amdadlx64.dll')) {
    Add-Type -Path (Join-Path $PSScriptRoot 'AmdFans.cs')
    $amd = New-Object AmdFans
  }
} catch { Out-Json @{ t = 'warn'; message = $_.Exception.GetBaseException().Message } }

$first = Snapshot
Out-Json @{ t = 'hello'; hardware = $first.hw; admin = $true }
if (-not (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Services\PawnIO')) {
  Out-Json @{ t = 'warn'; message = "Pilote PawnIO absent : temperature CPU et ventilateurs carte mere indisponibles. Reinstallez Light/Fan Control ou installez PawnIO depuis https://pawnio.eu" }
}
Out-Json @{ t = 'snap'; ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); s = $first.rows }

function Restore-Fan($id) {
  if ($amdControls.ContainsKey($id)) { $amdControls[$id].Restore() }
  elseif ($map[$id] -and $map[$id].Control) { $map[$id].Control.SetDefault() }
  $touched.Remove($id)
}

function Restore-All() {
  foreach ($id in @($touched.Keys)) {
    try { Restore-Fan $id } catch { Out-Json @{ t = 'warn'; message = $_.Exception.GetBaseException().Message } }
  }
}

$running = $true
$next = [DateTime]::UtcNow.AddMilliseconds($IntervalMs)
while ($running) {
  $line = $null
  while ([StdinPump]::Q.TryDequeue([ref]$line)) {
    try {
      $m = $line | ConvertFrom-Json
      switch ($m.cmd) {
        'setFan' {
          $p = [math]::Max(0, [math]::Min(100, [double]$m.pct))
          if ($amdControls.ContainsKey($m.id)) {
            $touched[$m.id] = $true
            $amdControls[$m.id].SetSpeed([int]$p)
          } elseif ($map[$m.id] -and $map[$m.id].Control) {
            $map[$m.id].Control.SetSoftware([single]$p)
            $touched[$m.id] = $true
          }
        }
        'auto' { Restore-Fan $m.id }
        'autoAll' { Restore-All }
        'quit' { $running = $false }
      }
    } catch { Out-Json @{ t = 'warn'; message = $_.Exception.GetBaseException().Message } }
  }
  if (-not $running) { break }
  if ([DateTime]::UtcNow -ge $next) {
    try {
      $snap = Snapshot
      Out-Json @{ t = 'snap'; ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); s = $snap.rows; hardware = $snap.hw }
    } catch { Out-Json @{ t = 'warn'; message = "$($_.Exception.Message)" } }
    $next = [DateTime]::UtcNow.AddMilliseconds($IntervalMs)
  }
  Start-Sleep -Milliseconds 50
}
Restore-All
if ($amd) { try { $amd.Dispose() } catch { Out-Json @{ t = 'warn'; message = $_.Exception.GetBaseException().Message } } }
try { $pc.Close() } catch {}
