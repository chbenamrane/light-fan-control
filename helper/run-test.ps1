# Test réel (administrateur) : lance l'application, capture les pages et teste un ventilateur.
param([string]$Root, [string]$Shots)
$env:LC_TEST = '1'
$log = Join-Path $Root 'elev.log'
try {
  "start $(Get-Date)" | Set-Content $log
  $p = Start-Process -FilePath (Join-Path $Root 'node_modules\electron\dist\electron.exe') -ArgumentList "`"$Root`"", "--shot=`"$Shots`"" -WorkingDirectory $Root -PassThru -RedirectStandardOutput (Join-Path $Root 'elev.out') -RedirectStandardError (Join-Path $Root 'elev.err')
  if (-not $p.WaitForExit(100000)) { "timeout" | Add-Content $log; Stop-Process -Id $p.Id -Force }
  "exit $($p.ExitCode)" | Add-Content $log
} catch { "ERR $_" | Add-Content $log }
