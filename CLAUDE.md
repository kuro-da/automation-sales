# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

代理販売店の営業向けAIコーチング／壁打ちアプリ（Next.js 16 App Router + TypeScript）。トナーカートリッジ・フック商材・オフィス機器（複合機・シュレッダー等）の電話／訪問営業（BtoB・テレアポ主体）に特化している。4機能:

1. **ロープレ** (`/roleplay`) — AIが顧客役を演じる（6ペルソナ × 6シーン × 難易度3段階）。終了後に6軸評価・良い点・改善点・次アクション・改善トーク例をJSONで自動生成。
2. **営業相談・壁打ち** (`/consult`) — 「間に合ってますで切られる」等の突破できない場面をストリーミングチャットで相談。
3. **トークスクリプト添削** (`/script-review`) — 台本や実際の発話を貼り付けると構成ごとの評点・リスク・添削後スクリプトを返す。
4. **振り返り・成長記録** (`/history`) — ロープレ・添削結果を保存し、スコア推移と評価軸ごとの平均を可視化。

## Commands

```bash
npm run dev      # 開発サーバ起動（既定 http://localhost:3000）
npm run build    # 本番ビルド
npm run start    # 本番起動
npm run lint     # next lint
```

Node.js 22.5+ 必須（`node:sqlite` を使用するため。20系不可）。

セットアップ: `.env.local` に `ANTHROPIC_API_KEY` を設定（`.env.example` 参照）。任意で `ANTHROPIC_MODEL`（既定 `claude-sonnet-5`）と `DATABASE_PATH`（既定 `./data/coach.db`、絶対パスのみ有効）。

テスト: `npm test`（= test:e2e 通し試験・test:mail 送信ボックス・test:forms フォーム送信〔ローカル見本サイトに live〕・test:booking 予約・test:env 設定ファイル・test:line LINE・test:calls 架電・test:reminders リマインド/週報・test:import 取り込み・test:analytics 分析/A/B。test:auth 認証・test:ops 運用・test:demo デモ。計約170件。いずれも使い捨てDB・外部送信なし）。Windowsでメモリ逼迫時は Turbopack が 0xc0000142 で落ちるので `npx next dev --webpack -p 4322`。

Note: `.claude/launch.json` はポート4322（autoPort）でdevサーバを起動する設定（別プロジェクト sfa-crm-app が3000番を使うため）。

## Architecture

**LLM連携は `src/lib/anthropic.ts` に集約。** 2つの生成パターンのみ:
- `streamAssistantText()` — system + 会話履歴からプレーンテキストの `ReadableStream` を返す。ロープレのチャット応答・壁打ち相談で使用。API route はこの stream をそのまま `Response` の body にして返し、クライアントは `useChatStream.ts`（`src/components/`）で読む。
- `generateStructured<T>()` — 構造化出力（`output_config.format` の json_schema、未対応モデルは JSON 指示＋パースにフォールバック）で構造化JSONを得る。ロープレ評価とスクリプト添削で使用（対応する input_schema は `src/lib/prompts.ts` の `EVALUATION_TOOL_SCHEMA` / `SCRIPT_REVIEW_TOOL_SCHEMA`）。

**ドメイン定義とプロンプトは分離されている:**
- `src/lib/personas.ts` — 顧客ペルソナ（役職・人物像・口ぐせ・難易度別スタンス等）
- `src/lib/scenarios.ts` — 営業シーン（ゴール・顧客側の状況・詰まりポイント等）
- `src/lib/prompts.ts` — 上記2つを組み合わせてsystemプロンプトを構築する関数群、および壁打ち・添削の固定systemプロンプトとtool schema

新しい顧客タイプ・シーンの追加や評価軸・コーチの口調の変更は、コード全体ではなくこの3ファイルの編集で完結する設計。

**永続化は `src/lib/db.ts` に集約**（`node:sqlite` の `DatabaseSync`、追加のDBサーバー不要）。2テーブル: `roleplay_sessions`（transcript/evaluationはJSON文字列で保存）、`script_reviews`。集計用の `getStats()` がスコア推移・評価軸平均をダッシュボード（`/`）向けに算出する。

**API routes** (`src/app/api/*/route.ts`) は薄いハンドラで、リクエストのvalidation → `lib/prompts.ts` でプロンプト構築 → `lib/anthropic.ts` で生成 → （評価・添削系のみ）`lib/db.ts` に保存、という一本の流れ。ロジックをroute内に増やさず、対応する `lib/` 側に置く。

**型定義は `src/lib/types.ts` に集約**（`Evaluation`, `ScriptFeedback`, `RoleplaySessionRecord` 等）。DBの行↔レコード変換 (`rowToRoleplay` 等) もこれらの型に沿う。

すべてのUIコピー・プロンプトは日本語。

## 営業オートパイロット（src/lib/auto/）

目標: 各事業 月50アポ以上、グループ全体 月200以上（`/autopilot/settings` で変更）。アポの月次カウントは `store.ts` の `createAppointment()` 経由のみ。

- `store.ts` — 共通（設定・アポ・エージェント実行ログ `recordRun`・受信・架電ログ）。各エージェントはここ経由で状態を読み書きする。
- AI社員＝エージェント: `scout.ts`（Web検索で実在候補を発掘）→ `analyzer.ts`（公式サイトで裏取り・連絡先・A/B/C）→ `crm.runTick()`（シーケンス下書き。メール無し＋フォーム有りは channel "form"、フォームは初回のみ）→ `writer.ts`（個別文面）→ `reviewer.ts` + `wr-checks.ts`（法令・ガードレール検査、自動承認）→ `sender.ts`（メール）/ `formsender.ts` + `form/`（Playwright＋インストール済み Edge/Chrome で問い合わせフォーム送信）→ `inbox.ts`（返信の意図判定→アポ登録・配信停止・失注）。
- `pacing.ts` — 目標から1日の必要件数（発掘・初回接触・架電）を逆算し、根拠 `why[]` を返す。
- `orchestrator.ts` — 1日1サイクル（受信 → 発掘・調査 → 下書き → 清書 → 検査 → 送信 → フォーム）。二重実行ロックあり。`scheduler.ts` を `src/instrumentation.ts` から起動（`AUTOPILOT_DISABLED=1` で停止）。
- 安全装置: 実メールは `MAIL_MODE=live` かつ設定の「自動送信」ON のときだけ。フォームは `FORM_MODE=live` も必要。調査前（meta.verified="no"）・配信停止・営業お断り・CAPTCHA は送らない。人が編集した下書きはAIが上書きしない。
- `booking.ts` — 予約ページ `/book/[token]`（HMAC署名リンク・45日）。下書きに予約リンクを自動で入れ、相手が枠を選ぶと `createAppointment(source:"booking")`。受付枠は `/autopilot/booking`。
- 事業ごとのゴール（`store.ts` の `BusinessTarget.goal`: appointment / reservation / order / both、注文URL・価格表URL・月間注文目標・成果の呼び名。`/autopilot/settings`）。既定 oa=both・meat=order・agency/web=appointment・sports/food=reservation。`orders.ts` — 注文の唯一の入口 `recordOrder()`（externalId で冪等、初回注文で meta.firstOrderAt・Stage A 取り下げ、won は明示時のみ）、計測リンク `orderLink()` → 公開 `/go/[token]`（クリック記録→utm/ref 付きで 302）、Webhook `/api/orders/webhook`（`ORDER_WEBHOOK_SECRET`、ref→メール→電話で照合）、画面 `/orders`。`goalLinks()` が文面（runTick・資料送付・架電）のリンクを出し分け、pacing/analytics/reports は注文を成果に数える。試験 `npm run test:orders`。
- `mailboxes.ts` — 送信ボックス複数化（`SMTP_*`＝#1、`MAIL_ACCOUNTS` JSONで追加）、慣らし運転・担当固定・ドメイン間引き・失敗時自動停止・List-Unsubscribe。不達通知は `inbox.ts` が `recordBounce` してメールを無効化。管理は `/autopilot/mailboxes`。
- `readiness.ts` — 本番稼働チェック（司令室上部）。設定の入力は `/setup`（`src/lib/envfile.ts` が .env.local を安全に更新。localhost のみ・`SETUP_LOCKED=1` で封鎖）。
- `line.ts` / `linesender.ts` — LINE公式アカウント。Webhook `/api/line/webhook`（署名検証）、友だち追加＋連携コードでリードに userId を紐付け、連携済みにだけ自動送信。LINE主体の事業でも未連携ならメール・フォームで接触し友だち追加を案内。管理 `/autopilot/line`。
- `calls.ts` — 架電: 事前ブリーフ・AIトーク台本（キャッシュ）・優先キュー・結果の自動処理（資料送付→予約リンク付きメール下書き等）。セッション画面 `/calls/session`（数字キーで結果入力）。
- `importer.ts` — リスト一括取り込み `/leads/import`（CSV/TSV/.xlsx、Shift_JIS自動判定、列の自動割り当て、重複除外、取り消し可）。
- `experiments.ts` / `analytics.ts` / `learning.ts` — 文面A/Bテスト（Thompson sampling・自動確定、writer に hook）、営業分析 `/analytics`（ファネル・内訳・最終接触アトリビューション）、学習（成果の良い業種・地域を scout にヒント）。実験管理 `/autopilot/experiments`。
- `reminders.ts` / `reports.ts` — アポ前日18時・1時間前のリマインド、すっぽかし→再調整下書き、結果未記録の要対応、週次レポート（月曜8時 `REPORT_TO`）。scheduler の10分ごとの tick で実行。
- 認証: `src/proxy.ts`（署名Cookieの楽観チェック）＋ `src/lib/auth.ts`（DBセッション、Server Action 先頭で `requireUser()`）。公開は `/book/**`・`/go/**`・`/api/orders/webhook`・`/api/book/**`・`/api/unsubscribe/**`・`/api/line/webhook`・`/api/health`・`/login` のみ（`src/lib/auth-edge.ts`）。
- 運用: `npm run start:prod`、`scripts/ops/*.ps1`（自動起動・停止・状態・トンネル）、毎日バックアップ（`src/lib/backup.ts`、scheduler から）、手順は `docs/運用ガイド.md`。デモは `npm run demo`（:4323、架空データ、ログイン demo / demo-password-4323）。
- 性能: 一覧はSQL側で絞り込み＋ページ送り（`Pager`）、リード選択は `LeadPicker`（`/api/leads/search`）。全件を JS に読み込む実装・行ごとの問い合わせ（N+1）を足さないこと。計測は `npm run perf -- --scale 10`。
- 画面: `/autopilot`（司令室）, `/autopilot/settings`, `/appointments`, `/inbox`, `/calls`, `/forms`。server actions は `src/app/auto-actions/`。
- 構造化出力は `output_config.format`（forced tool_choice は新モデルで400になるため使わない）。`hasApiKey()` は見本値 `sk-ant-xxxx` を未設定扱い。

