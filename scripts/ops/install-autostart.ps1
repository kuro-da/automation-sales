<#
  Windows のタスク スケジューラに「ログオンしたら本番サーバーを起動する」タスクを登録する。Windows PowerShell 5.1 で動作。
  パスワードは保存しません（今の Windows ユーザーでログオンしている間だけ動きます）。管理者権限は不要です。
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\install-autostart.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\install-autostart.ps1 -Port 4322 -StartNow
  - 起動するもの: scripts\ops\run-server.ps1（落ちたら自動で再起動・ログは logs\）
  - タスク自体が異常終了した場合も、1分おきに最大999回やり直す設定にします。
  - 外す: scripts\ops\uninstall-autostart.ps1
#>
param(
  [int]$Port = 4322,
  [string]$BindHost = "",
  [switch]$StartNow
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$TaskName = "AutomationSales-Server"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Runner = Join-Path $PSScriptRoot "run-server.ps1"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "node が見つかりません。先に Node.js 24 をインストールしてください。" -ForegroundColor Red
  exit 1
}
$ver = & $node.Source -v
if ($ver -notmatch "^v(2[4-9]|[3-9]\d)\.") {
  Write-Host "Node.js のバージョンが古い可能性があります（$ver）。24 以上を推奨します。" -ForegroundColor Yellow
}
if (-not (Test-Path (Join-Path $Root "node_modules\next"))) {
  Write-Host "node_modules がありません。先にこのフォルダで npm ci を実行してください。" -ForegroundColor Red
  exit 1
}

$User = "$env:USERDOMAIN\$env:USERNAME"
$argList = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Runner`" -Port $Port -NodePath `"$($node.Source)`""
if ($BindHost) { $argList += " -BindHost $BindHost" }

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argList -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "以前のタスクを置き換えます。"
}
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description "営業オートパイロット（automation-sales）の本番サーバーをログオン時に起動し、落ちたら再起動する" | Out-Null

Write-Host "登録しました: タスク名 $TaskName（ユーザー $User・ログオン時に起動・ポート $Port）" -ForegroundColor Green
Write-Host "ログ: $Root\logs\server-YYYYMMDD.log"
if ($StartNow) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "今すぐ起動しました。初回はビルドに数分かかります。http://localhost:$Port を開いて確認してください。"
} else {
  Write-Host "次回のログオンから自動で起動します。今すぐ起動するには -StartNow を付けて実行するか、タスク スケジューラで「実行」を押してください。"
}
Write-Host "注意: PC がスリープすると止まります。電源設定で「スリープ: なし」にしてください。"
