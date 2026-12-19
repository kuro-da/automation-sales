<#
  本番サーバーの状態を表示する（自動起動タスク・プロセス・/api/health・最新ログ）。Windows PowerShell 5.1 で動作。
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\status.ps1
#>
param([int]$Port = 4322)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$LogDir = Join-Path $Root "logs"
$TaskName = "AutomationSales-Server"

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) { Write-Host "自動起動タスク: 登録あり（状態 $($task.State)）" } else { Write-Host "自動起動タスク: 未登録" }

$file = Join-Path $LogDir "server.pid"
if (Test-Path $file) {
  $id = Get-Content $file | Select-Object -First 1
  $p = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
  if ($p) { Write-Host "サーバー: 動作中（PID $id・起動 $($p.StartTime)）" } else { Write-Host "サーバー: 停止（PID ファイルだけ残っています）" }
} else {
  Write-Host "サーバー: 見張り役経由では動いていません（手動起動中の可能性あり）"
}

try {
  $r = Invoke-WebRequest -Uri "http://localhost:$Port/api/health" -UseBasicParsing -TimeoutSec 10
  Write-Host "稼働確認 /api/health: $($r.StatusCode) $($r.Content)"
} catch {
  Write-Host "稼働確認 /api/health: 応答なし（$($_.Exception.Message)）" -ForegroundColor Yellow
}

$latest = Get-ChildItem -Path $LogDir -Filter "server-*.log" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
if ($latest) {
  Write-Host "--- 最新ログ $($latest.Name)（末尾20行） ---"
  Get-Content $latest.FullName -Tail 20 -Encoding UTF8
}
