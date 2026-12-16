# Runs the bench at below-normal priority. Usage: run.ps1 <probe file> [extra query] [-dir <bench folder>]
# The bench folder must hold bench.js, the probe file and a copy of dist/index.html.
param([string]$probe = "probe.js", [string]$query = "", [string]$dir = $PSScriptRoot)
$job = Start-Job -ScriptBlock { param($n) while ($true) { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$n*" } | ForEach-Object { try { (Get-Process -Id $_.ProcessId).PriorityClass = "BelowNormal" } catch {} }; Start-Sleep -Milliseconds 500 } } -ArgumentList $dir
Set-Location $dir
node (Join-Path $dir 'bench.js') $probe $query
Stop-Job $job; Remove-Job $job
