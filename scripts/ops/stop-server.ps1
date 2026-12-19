<#
  本番サーバーを止める（見張り役 run-server.ps1 とサーバー本体の両方）。Windows PowerShell 5.1 で動作。
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\stop-server.ps1
  自動起動タスクが登録されていても、次にログオンするまで（またはタスクを手動で実行するまで）は止まったままです。
#>
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$LogDir = Join-Path $Root "logs"
$TaskName = "AutomationSales-Server"

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task -and $task.State -eq "Running") {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Write-Host "自動起動タスクを停止しました。"
}

$stopped = $false
foreach ($name in @("run-server.pid", "server.pid")) {
  $file = Join-Path $LogDir $name
  if (Test-Path $file) {
    $id = Get-Content $file -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($id) {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$id)" -ErrorAction SilentlyContinue
      if ($p -and ($p.CommandLine -like "*run-server.ps1*" -or $p.CommandLine -like "*start-prod.mjs*")) {
        & taskkill.exe /PID $id /T /F | Out-Null
        Write-Host "停止しました: $($p.Name) (PID $id)"
        $stopped = $true
      }
    }
    Remove-Item $file -Force -ErrorAction SilentlyContinue
  }
}
if (-not $stopped) { Write-Host "動いているサーバーは見つかりませんでした。" }
