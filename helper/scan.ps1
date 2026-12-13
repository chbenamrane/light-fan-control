param([string]$Lib, [string]$Out)
$ErrorActionPreference = 'Continue'
$log = New-Object System.Collections.ArrayList
try {
  foreach ($d in Get-ChildItem $Lib -Filter *.dll) { if ($d.Name -ne 'LibreHardwareMonitorLib.dll') { try { [Reflection.Assembly]::LoadFrom($d.FullName) | Out-Null } catch {} } }
  Add-Type -Path (Join-Path $Lib 'LibreHardwareMonitorLib.dll')
  $c = New-Object LibreHardwareMonitor.Hardware.Computer
  $c.IsCpuEnabled = $true; $c.IsGpuEnabled = $true; $c.IsMotherboardEnabled = $true; $c.IsControllerEnabled = $true; $c.IsPsuEnabled = $true
  $c.Open(); foreach($x in $c.Hardware){ $x.Update(); foreach($y in $x.SubHardware){ $y.Update() } }; Start-Sleep -Milliseconds 1200
  function Walk($h, $d) {
    $h.Update()
    [void]$log.Add(("{0}[{1}] {2}" -f ('  ' * $d), $h.HardwareType, $h.Name))
    foreach ($s in $h.Sensors) {
      if ('Temperature','Fan','Control' -notcontains "$($s.SensorType)") { continue }
      $ctl = if ($s.Control) { ' CONTROLLABLE(' + $s.Control.ControlMode + ')' } else { '' }
      [void]$log.Add(("{0}  - {1} | {2} | {3}{4}" -f ('  ' * $d), $s.SensorType, $s.Name, $s.Value, $ctl))
    }
    foreach ($sh in $h.SubHardware) { Walk $sh ($d + 1) }
  }
  foreach ($h in $c.Hardware) { Walk $h 0 }
  $c.Close()
} catch { [void]$log.Add("ERREUR: $($_.Exception.Message)") }
$log | Set-Content $Out -Encoding utf8

