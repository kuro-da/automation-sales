<#
  自動起動タスクを外し、動いているサーバーを止める。Windows PowerShell 5.1 で動作。
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\uninstall-autostart.ps1
#>
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$TaskName = "AutomationSales-Server"
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "自動起動タスク $TaskName を削除しました。" -ForegroundColor Green
} else {
  Write-Host "自動起動タスク $TaskName は登録されていません。"
}
& (Join-Path $PSScriptRoot "stop-server.ps1")
