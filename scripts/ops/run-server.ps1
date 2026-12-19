<#
  本番サーバーの見張り役（Windows PowerShell 5.1 で動作）。
  - npm run start:prod と同じ処理（scripts/ops/start-prod.mjs）を起動し、落ちたら待ち時間を伸ばしながら自動で再起動する
    （5秒 → 10秒 → 20秒 … 最大5分。10分以上動いていれば次は5秒に戻す）。
  - ログは logs\server-YYYYMMDD.log（日付ごと・14日分を保管。古いものは自動削除）。
  - 自動起動（install-autostart.ps1）のタスクから呼ばれる。手で動かす場合:
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\run-server.ps1
  - 止めるときは scripts\ops\stop-server.ps1
#>
param(
  [int]$Port = 4322,
  [string]$NodePath = "",
  [string]$BindHost = ""
)

$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location $Root
$LogDir = Join-Path $Root "logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$GitIgnore = Join-Path $LogDir ".gitignore"
if (-not (Test-Path $GitIgnore)) { Set-Content -Path $GitIgnore -Value "*" -Encoding ASCII }

function Write-Log([string]$Message) {
  $line = "[run-server $(Get-Date -Format 'yyyy/MM/dd HH:mm:ss')] $Message"
  Write-Host $line
  $file = Join-Path $LogDir ("server-" + (Get-Date -Format "yyyyMMdd") + ".log")
  try { Add-Content -Path $file -Value $line -Encoding UTF8 } catch { }
}

# node.exe を探す（タスクから起動すると PATH が違うことがあるため、見つからなければ既定の場所も見る）
if (-not $NodePath) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $NodePath = $cmd.Source }
}
if (-not $NodePath -or -not (Test-Path $NodePath)) {
  $candidates = @(
    (Join-Path $env:ProgramFiles "nodejs\node.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe")
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { $NodePath = $c; break }
  }
}
if (-not $NodePath -or -not (Test-Path $NodePath)) {
  Write-Log "node.exe が見つかりません。Node.js 24 をインストールしてください。"
  exit 1
}

# 二重起動の防止: 前回の見張り役がまだ動いていれば、この起動は終了する
$WrapperPid = Join-Path $LogDir "run-server.pid"
if (Test-Path $WrapperPid) {
  $old = Get-Content $WrapperPid -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($old -and ($old -ne "$PID")) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$old)" -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -like "*run-server.ps1*") {
      Write-Log "すでに起動しています（PID $old）。この起動は終了します。"
      exit 0
    }
  }
}
Set-Content -Path $WrapperPid -Value "$PID" -Encoding ASCII

# 前回の取り残し（見張り役だけ強制終了され、サーバー本体が残った場合）を片付ける
$ServerPid = Join-Path $LogDir "server.pid"
if (Test-Path $ServerPid) {
  $old = Get-Content $ServerPid -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($old) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$old)" -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -like "*start-prod.mjs*") {
      Write-Log "前回のサーバー（PID $old）が残っていたため終了します。"
      & taskkill.exe /PID $old /T /F | Out-Null
    }
  }
  Remove-Item $ServerPid -Force -ErrorAction SilentlyContinue
}

$env:PORT = "$Port"
if ($BindHost) { $env:HOST = $BindHost }
$env:NODE_ENV = "production"

$Backoff = 5
$MaxBackoff = 300
Write-Log "見張りを開始します（node: $NodePath / ポート: $Port）"
while ($true) {
  $started = Get-Date
  & $NodePath "scripts\ops\start-prod.mjs" "--log-dir" "logs"
  $code = $LASTEXITCODE
  $ranSec = [int]((Get-Date) - $started).TotalSeconds
  if ($ranSec -ge 600) { $Backoff = 5 }
  Write-Log "サーバーが停止しました（終了コード $code・稼働 $ranSec 秒）。$Backoff 秒後に再起動します。"
  Start-Sleep -Seconds $Backoff
  $Backoff = [Math]::Min($Backoff * 2, $MaxBackoff)
}
