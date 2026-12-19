<#
  インターネットからアプリへ届く入口（Cloudflare Tunnel / cloudflared）の案内と起動の手伝い。Windows PowerShell 5.1 で動作。
  何もインストールしません。cloudflared が入っているかを調べ、手順を表示します。

  使い方:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\tunnel.ps1                 # 状態と手順を表示
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\tunnel.ps1 -Quick          # お試し用の一時URLで公開（Ctrl+C で終了）
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\tunnel.ps1 -Named -TunnelName automation-sales -Hostname sales.example.co.jp
                                                                                               # 固定ドメイン用の手順と設定ファイル例を表示

  大事なこと:
    - 公開URL（https://...）が決まったら .env.local の APP_URL をそのURLにして、サーバーを再起動する
      （予約リンク・配信停止リンクはこの APP_URL で作られる）。
    - LINE の Webhook URL は「APP_URL/api/line/webhook」（例: https://sales.example.co.jp/api/line/webhook）。
    - お試し用（-Quick）のURLは起動のたびに変わる。本番は固定ドメイン（-Named）にする。
#>
param(
  [int]$Port = 4322,
  [switch]$Quick,
  [switch]$Named,
  [string]$TunnelName = "automation-sales",
  [string]$Hostname = "sales.example.co.jp"
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Find-Cloudflared {
  $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path $env:ProgramFiles "cloudflared\cloudflared.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "cloudflared\cloudflared.exe"),
    (Join-Path $env:USERPROFILE "cloudflared.exe")
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  return $null
}

$exe = Find-Cloudflared
Write-Host "=== Cloudflare Tunnel（外から予約ページ・LINE Webhook に届く入口） ===" -ForegroundColor Cyan
if ($exe) {
  $ver = & $exe --version 2>$null
  Write-Host "cloudflared: 見つかりました（$exe）$ver" -ForegroundColor Green
} else {
  Write-Host "cloudflared: 見つかりません。" -ForegroundColor Yellow
  Write-Host "  入れ方（どちらか）:"
  Write-Host "   1) PowerShell で: winget install --id Cloudflare.cloudflared"
  Write-Host "   2) https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ から Windows 版をダウンロード"
  Write-Host "  入れたら PowerShell を開き直して、もう一度このスクリプトを実行してください。"
}

try {
  $null = Invoke-WebRequest -Uri "http://localhost:$Port/" -UseBasicParsing -TimeoutSec 5 -MaximumRedirection 0 -ErrorAction Stop
  Write-Host "アプリ: http://localhost:$Port で応答あり" -ForegroundColor Green
} catch {
  if ($_.Exception.Response) {
    Write-Host "アプリ: http://localhost:$Port で応答あり" -ForegroundColor Green
  } else {
    Write-Host "アプリ: http://localhost:$Port が応答しません。先にサーバーを起動してください（npm run start:prod または自動起動）。" -ForegroundColor Yellow
  }
}

if ($Quick) {
  if (-not $exe) { exit 1 }
  Write-Host ""
  Write-Host "お試し用の一時URLを発行します。表示される https://xxxx.trycloudflare.com が公開URLです。" -ForegroundColor Cyan
  Write-Host "  - .env.local の APP_URL をそのURLにしてサーバーを再起動すると、予約リンクが外から開けるようになります。"
  Write-Host "  - LINE Developers の Webhook URL: <そのURL>/api/line/webhook"
  Write-Host "  - このURLは起動のたびに変わり、稼働保証もありません。本番は -Named の手順で固定ドメインにしてください。"
  Write-Host "  - 終了は Ctrl+C。"
  Write-Host ""
  & $exe tunnel --url "http://localhost:$Port"
  exit $LASTEXITCODE
}

$cfDir = Join-Path $env:USERPROFILE ".cloudflared"
$configPath = Join-Path $cfDir "config.yml"

Write-Host ""
Write-Host "=== 固定ドメインで公開する手順（本番向け・1回だけ） ===" -ForegroundColor Cyan
Write-Host "前提: Cloudflare の無料アカウントと、Cloudflare で管理しているドメイン（例: example.co.jp）。"
Write-Host ""
Write-Host " 1) ログイン（ブラウザが開くので、使うドメインを選ぶ）"
Write-Host "      cloudflared tunnel login"
Write-Host " 2) トンネルを作る（資格情報ファイルが $cfDir に保存される。人に渡さない）"
Write-Host "      cloudflared tunnel create $TunnelName"
Write-Host " 3) 公開用のホスト名を割り当てる（DNS が自動で作られる）"
Write-Host "      cloudflared tunnel route dns $TunnelName $Hostname"
Write-Host " 4) 設定ファイル $configPath を作る（下の例をコピー。<トンネルID> は手順2で表示されたID）"
Write-Host " 5) 動作確認（この画面で起動。Ctrl+C で終了）"
Write-Host "      cloudflared tunnel run $TunnelName"
Write-Host " 6) 常時起動にする（管理者の PowerShell で。Windows サービスとして登録され、PC 起動時に自動で動く）"
Write-Host "      cloudflared service install"
Write-Host "    ※ サービスは $configPath ではなく C:\Windows\System32\config\systemprofile\.cloudflared\ を読むことがあります。"
Write-Host "      動かないときは config.yml と資格情報 (.json) をそこにもコピーしてください。"
Write-Host " 7) .env.local の APP_URL=https://$Hostname にして、サーバーを再起動"
Write-Host " 8) LINE Developers の Webhook URL を https://$Hostname/api/line/webhook にして「検証」"
Write-Host ""
Write-Host "--- config.yml の例 A: 外部に必要なページだけ公開（おすすめ・社外から管理画面は開けない） ---" -ForegroundColor Cyan
$yamlA = @"
tunnel: <トンネルID>
credentials-file: $cfDir\<トンネルID>.json
ingress:
  - hostname: $Hostname
    path: ^/(book/|api/book/|api/unsubscribe/|api/line/webhook$|_next/|staff/|favicon)
    service: http://localhost:$Port
  - hostname: $Hostname
    path: ^/api/health$
    service: http://localhost:$Port
  - service: http_status:404
"@
Write-Host $yamlA
Write-Host ""
Write-Host "--- config.yml の例 B: アプリ全体を公開（外出先からも管理画面を使う場合。ログイン必須・強いパスワードが前提） ---" -ForegroundColor Cyan
$yamlB = @"
tunnel: <トンネルID>
credentials-file: $cfDir\<トンネルID>.json
ingress:
  - hostname: $Hostname
    service: http://localhost:$Port
  - service: http_status:404
"@
Write-Host $yamlB
Write-Host ""
Write-Host "例 B を使う場合は Cloudflare Zero Trust の Access（メールのワンタイムコード等）で管理画面側をさらに守るのがおすすめです。" -ForegroundColor Yellow
Write-Host "その場合も /book/ /api/book/ /api/unsubscribe/ /api/line/webhook は Access の対象外（Bypass）にしてください（お客様と LINE が開けなくなるため）。"
if ($Named -and (Test-Path $configPath)) {
  Write-Host ""
  Write-Host "いまの $configPath :" -ForegroundColor Cyan
  Get-Content $configPath
}
