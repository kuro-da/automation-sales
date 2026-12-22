import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { appUrl, durationMin, feedUrls, jstDate } from "@/lib/auto/calendar";
import { channelInfo, countNotifyByStatus, getNotifySettings, KIND_LABEL, CHANNEL_LABEL, listNotifyEvents, notifyMode, MAX_ATTEMPTS, type NotifyStatus } from "@/lib/auto/notify";
import {
  processNotifyNowAction,
  regenerateCalendarTokenAction,
  retryNotifyAction,
  saveNotifySettingsAction,
  sendDailySummaryNowAction,
  testNotifyAction,
} from "../../auto-actions/notify-actions";
import { CopyButton } from "./CopyButton";

export const dynamic = "force-dynamic";

const STATUS_JA: Record<NotifyStatus, string> = { pending: "再送待ち", sending: "送信中", sent: "送信済み", dry: "記録のみ", failed: "失敗", skipped: "送信先なし" };
const STATUS_CLS: Record<NotifyStatus, string> = {
  pending: "bg-amber-100 text-amber-800",
  sending: "bg-sky-100 text-sky-800",
  sent: "bg-emerald-100 text-emerald-800",
  dry: "bg-slate-100 text-slate-600",
  failed: "bg-rose-100 text-rose-700",
  skipped: "bg-slate-100 text-slate-500",
};

const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
const h2 = "text-base font-bold text-slate-900";
const btn = "rounded-lg px-3 py-1.5 text-xs font-bold";

const fmt = (iso: string | null) => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "—";
  const j = new Date(t + 9 * 3_600_000);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`;
};

function UrlRow({ label, url }: { label: string; url: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-xs font-bold text-slate-500">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-slate-50 px-2 py-1 text-xs text-slate-700" title={url}>
        {url}
      </code>
      <CopyButton text={url} />
    </div>
  );
}

const WEBHOOK_EXAMPLE = `{
  "event_id": "5f0c…（イベントごとに一意。再送でも同じ）",
  "type": "appointment.created",
  "kind": "created",
  "occurred_at": "2026-12-21T01:00:00.000Z",
  "sent_at": "2026-12-21T01:00:02.120Z",
  "appointment": {
    "id": "8b1e…",
    "lead_id": "c2d4…",
    "business_id": "oa",
    "business_name": "法人直販・店舗機器／OA・ICT",
    "company": "株式会社サンプル商事",
    "contact_name": "山田",
    "phone": "03-1234-5678",
    "email": "yamada@example.co.jp",
    "scheduled_at": "2026-12-23T10:00",
    "scheduled_at_iso": "2026-12-23T01:00:00.000Z",
    "scheduled_label": "2026年12月23日(水) 10:00",
    "status": "scheduled",
    "status_label": "予定",
    "method": "訪問",
    "source": "booking",
    "source_label": "予約ページ",
    "location": "東京都千代田区丸の内1-1-1",
    "notes": "予約ページ: 訪問 / ご担当: 山田",
    "lead_url": "https://sales.example.co.jp/leads/c2d4…",
    "created_at": "2026-12-21T01:00:00.000Z"
  }
}`;

const VERIFY_NODE = `// Node.js（Express など）: 生の本文（文字列）で計算すること
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(rawBody, header, secret) {
  const want = "sha256=" + createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(want), b = Buffer.from(header ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}`;

const VERIFY_PY = `# Python
import hmac, hashlib
def verify(raw_body: bytes, header: str, secret: str) -> bool:
    want = "sha256=" + hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, header or "")`;

export default async function IntegrationsOutPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const bizList = BUSINESSES.filter((b) => !b.draft);
  const all = feedUrls();
  const perBiz = bizList.map((b) => ({ b, urls: feedUrls(b.id) }));
  const publicBase = appUrl();
  const isLocal = /^https?:\/\/(localhost|127\.|\[::1\])/.test(publicBase);
  const channels = channelInfo();
  const mode = notifyMode();
  const settings = getNotifySettings();
  const counts = countNotifyByStatus(7);
  const log = listNotifyEvents({ limit: 50 });
  const now = Date.now();
  const defFrom = jstDate(now - 30 * 86_400_000);
  const defTo = jstDate(now + 90 * 86_400_000);

  return (
    <div className="space-y-6">
      <PageHeader
        title="外部連携（アポを他のアプリへ）"
        desc="アポを Google カレンダー・Outlook・iPhone のカレンダーに自動で表示したり、Excel に書き出したり、Slack・Chatwork などへ通知したりできます。"
      >
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← オートパイロットへ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      <section className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h2 className={h2}>営業スイート（自社のCRM/SFA）</h2>
          <p className="mt-1 text-xs text-slate-500">取ったアポと注文を営業スイートの顧客・商談・ToDo に自動で登録し、受注・失注の結果をこちらへ戻します。</p>
        </div>
        <Link href="/autopilot/suite" className="rounded-lg bg-slate-700 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800">
          営業スイート連携へ
        </Link>
      </section>

      {/* ------------------------- カレンダー連携 ------------------------- */}
      <section className={`${card} space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className={h2}>カレンダー連携（購読URL）</h2>
            <p className="mt-1 text-xs text-slate-500">
              このURLをカレンダーアプリに登録すると、アポ（30日前〜90日後・予定／実施済み／不在）が自動で表示されます。キャンセルしたアポはカレンダーから消えます。1件の長さは {durationMin()} 分（APPT_DURATION_MIN で変更）。
            </p>
          </div>
          <form action={regenerateCalendarTokenAction}>
            <button className={`${btn} border border-rose-300 bg-white text-rose-700 hover:bg-rose-50`}>URLを再発行（古いURLは無効）</button>
          </form>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          このURLを知っている人は誰でもアポ（会社名・連絡先）を見られます。社外に共有しないでください。漏れたら「再発行」を押してください。
          {isLocal && (
            <div className="mt-1 font-bold">
              APP_URL が {publicBase} のため、Google カレンダー・Outlook.com からは読めません。インターネットから届くURL（トンネル等）を APP_URL に設定してください。
            </div>
          )}
        </div>
        <div className="space-y-2">
          <div className="text-sm font-bold text-slate-800">すべての事業</div>
          <UrlRow label="https" url={all.https} />
          <UrlRow label="webcal" url={all.webcal} />
        </div>
        <details className="rounded-xl border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-bold text-slate-700">事業ごとの購読URL</summary>
          <div className="mt-3 space-y-3">
            {perBiz.map(({ b, urls }) => (
              <div key={b.id} className="space-y-1">
                <div className="text-xs font-bold text-slate-700">{b.name}</div>
                <UrlRow label="https" url={urls.https} />
              </div>
            ))}
          </div>
        </details>
        <div className="grid gap-3 text-xs text-slate-700 md:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="mb-1 font-bold text-slate-900">Google カレンダー</div>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>パソコンで Google カレンダーを開く</li>
              <li>左の「他のカレンダー」の「＋」→「URL で追加」</li>
              <li>https のURLを貼り付けて「カレンダーを追加」</li>
            </ol>
            <p className="mt-1 text-amber-700">Google は購読カレンダーを数時間〜1日おきにしか読み直しません（反映が遅れます）。すぐ見たいときは下の Excel 書き出しか通知を使ってください。</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="mb-1 font-bold text-slate-900">Outlook</div>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>Outlook（Web 版／新しい Outlook）：「予定表を追加」→「Web から購読」</li>
              <li>デスクトップ版：「予定表を開く」→「インターネットから」（インターネット予定表の購読）</li>
              <li>https（または webcal）のURLを貼り付けて名前を付ける</li>
            </ol>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="mb-1 font-bold text-slate-900">iPhone / iPad / Mac</div>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>iPhone：「設定」→「カレンダー」→「アカウント」→「アカウントを追加」→「その他」→「照会するカレンダーを追加」</li>
              <li>webcal のURLを貼り付けて「次へ」→「保存」</li>
              <li>Mac：カレンダーの「ファイル」→「新規カレンダー照会」</li>
            </ol>
          </div>
        </div>
      </section>

      {/* ------------------------- 書き出し ------------------------- */}
      <section className={`${card} space-y-3`}>
        <h2 className={h2}>Excel / CSV 書き出し</h2>
        <p className="text-xs text-slate-500">
          列: 日時・事業・会社名・担当者・電話・メール・方法・経路・状態・メモ・登録日時・リードURL。期間はアポの日時（未定なら登録日）で絞り込みます。CSV は BOM 付き UTF-8 なので Excel でそのまま開けます。
        </p>
        <form action="/api/appointments/export" method="get" className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-600">
            開始日
            <input type="date" name="from" defaultValue={defFrom} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-normal" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-600">
            終了日
            <input type="date" name="to" defaultValue={defTo} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-normal" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-600">
            事業
            <select name="biz" defaultValue="" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-normal">
              <option value="">すべて</option>
              {bizList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <button name="format" value="xlsx" className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700">
            Excel（.xlsx）
          </button>
          <button name="format" value="csv" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
            CSV
          </button>
        </form>
      </section>

      {/* ------------------------- 通知 ------------------------- */}
      <section className={`${card} space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className={h2}>通知（Slack・Chatwork・Google Chat・Teams・Webhook）</h2>
            <p className="mt-1 text-xs text-slate-500">
              アポの獲得・日程変更・キャンセル・不在・実施済みを、設定したチャネルへ送ります。失敗したら最大{MAX_ATTEMPTS}回まで間隔を空けて再送します（10分ごとの定時チェック）。
            </p>
            <p className="mt-1 text-xs font-bold">
              モード: NOTIFY_MODE={mode}
              {mode === "dry" ? <span className="text-amber-700">（記録だけ・送りません。本番は .env.local で NOTIFY_MODE=live）</span> : <span className="text-emerald-700">（実際に送ります）</span>}
            </p>
            <p className="text-xs text-slate-500">
              直近7日: 送信済み {counts.sent ?? 0}・記録のみ {counts.dry ?? 0}・再送待ち {counts.pending ?? 0}・失敗 {counts.failed ?? 0}
            </p>
          </div>
          <form action={processNotifyNowAction}>
            <button className={`${btn} bg-sky-600 text-white hover:bg-sky-700`}>送信待ちを今すぐ処理</button>
          </form>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2">チャネル</th>
                <th className="px-3 py-2">状態</th>
                <th className="px-3 py-2">設定（.env.local）</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => (
                <tr key={c.channel} className="border-t border-slate-100">
                  <td className="px-3 py-2 font-bold text-slate-800">{c.label}</td>
                  <td className="px-3 py-2 text-xs">{c.configured ? <span className="font-bold text-emerald-700">設定済み・{c.detail}</span> : <span className="text-slate-500">{c.detail}</span>}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">
                    <code>{c.envKeys.join(" / ")}</code>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <form action={testNotifyAction}>
                      <input type="hidden" name="channel" value={c.channel} />
                      <button disabled={!c.configured} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40`}>
                        テスト送信
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">テスト送信は社内の送信先なので NOTIFY_MODE に関係なく実際に1通送ります。</p>

        <form action={saveNotifySettingsAction} className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3 text-sm">
          <label className="flex items-center gap-2 font-bold text-slate-700">
            <input type="checkbox" name="dailySummary" value="1" defaultChecked={settings.dailySummary} />
            毎朝「今日のアポ一覧」を送る
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-600">
            時刻
            <select name="dailyHour" defaultValue={String(settings.dailyHour)} className="rounded border border-slate-300 px-1 py-0.5">
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {h}時
                </option>
              ))}
            </select>
          </label>
          <button className={`${btn} bg-slate-700 text-white hover:bg-slate-800`}>保存</button>
          <span className="text-xs text-slate-500">（今日のアポが0件の日は送りません）</span>
        </form>
        <form action={sendDailySummaryNowAction}>
          <button className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>今日のアポ一覧を今すぐ送る</button>
        </form>

        <div className="space-y-2">
          <h3 className="text-sm font-bold text-slate-800">送信履歴（新しい順・50件）</h3>
          {log.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500">まだありません。</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="px-3 py-2">日時</th>
                    <th className="px-3 py-2">種類</th>
                    <th className="px-3 py-2">内容</th>
                    <th className="px-3 py-2">送信先</th>
                    <th className="px-3 py-2">結果</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((e) => (
                    <tr key={e.id} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap px-3 py-2 text-slate-600">{fmt(e.createdAt)}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-bold text-slate-700">{KIND_LABEL[e.kind] ?? e.kind}</td>
                      <td className="px-3 py-2 text-slate-700">{e.title}</td>
                      <td className="whitespace-nowrap px-3 py-2">{CHANNEL_LABEL[e.channel] ?? e.channel}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-1.5 py-0.5 font-bold ${STATUS_CLS[e.status] ?? ""}`}>{STATUS_JA[e.status] ?? e.status}</span>
                        {e.attempts > 1 && <span className="ml-1 text-slate-500">{e.attempts}回</span>}
                        {e.status === "pending" && e.attempts > 0 && <span className="ml-1 text-slate-500">次 {fmt(e.nextAt)}</span>}
                        {e.lastError && <div className="mt-0.5 max-w-xs truncate text-rose-600" title={e.lastError}>{e.lastError}</div>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {e.status === "failed" && e.kind !== "test" && (
                          <form action={retryNotifyAction}>
                            <input type="hidden" name="id" value={e.id} />
                            <button className="font-bold text-sky-700 underline">再送</button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* ------------------------- 他システム連携 ------------------------- */}
      <section className={`${card} space-y-3 text-sm text-slate-700`}>
        <h2 className={h2}>他システム連携（Webhook 仕様）</h2>
        <p className="text-xs text-slate-600">
          Zapier・Make・kintone・Salesforce などへは汎用 Webhook でつなぎます。<code>APPT_WEBHOOK_URL</code> にアポのできごとごとに JSON を POST します（Content-Type: application/json）。
          2xx 以外・タイムアウト（10秒）は再送します（1分→5分→30分→2時間、最大{MAX_ATTEMPTS}回。4xx は再送しません）。同じイベントが2回届くことがあるので <code>event_id</code>（ヘッダー <code>X-Event-Id</code> と同じ）で重複を除いてください。
        </p>
        <ul className="list-disc space-y-0.5 pl-5 text-xs">
          <li>
            <code>type</code>: appointment.created（獲得）／appointment.rescheduled（日程変更。<code>previous_scheduled_at</code> 付き）／appointment.canceled／appointment.no_show／appointment.done／appointments.daily（朝の一覧。<code>appointments</code> 配列）
          </li>
          <li>
            <code>scheduled_at</code> は日本時間の「YYYY-MM-DDTHH:mm」、<code>scheduled_at_iso</code> は UTC の ISO 8601
          </li>
          <li>
            ヘッダー: <code>X-Event-Id</code>・<code>X-Event-Type</code>・<code>X-Signature</code>（<code>APPT_WEBHOOK_SECRET</code> 設定時）
          </li>
        </ul>
        <details className="rounded-xl border border-slate-200 p-3" open>
          <summary className="cursor-pointer text-xs font-bold text-slate-700">JSON の例（appointment.created）</summary>
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{WEBHOOK_EXAMPLE}</pre>
        </details>
        <details className="rounded-xl border border-slate-200 p-3">
          <summary className="cursor-pointer text-xs font-bold text-slate-700">署名の検証方法（X-Signature）</summary>
          <p className="mt-2 text-xs text-slate-600">
            <code>X-Signature: sha256=&lt;16進&gt;</code> は、受け取った<strong>生の本文</strong>を <code>APPT_WEBHOOK_SECRET</code> を鍵にした HMAC-SHA256 で計算した値です。JSON を読み直して整形した文字列ではなく、届いたバイト列そのままで計算し、一定時間の比較で照合してください。古い再送を弾きたいときは本文の <code>sent_at</code> も確認してください。
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{VERIFY_NODE}</pre>
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{VERIFY_PY}</pre>
        </details>
        <p className="text-xs text-slate-500">
          Zapier は「Webhooks by Zapier → Catch Hook」、Make は「Webhooks → Custom webhook」のURLを APPT_WEBHOOK_URL に入れると、kintone のレコード追加や Salesforce の行動作成などにつなげられます。
        </p>
      </section>
    </div>
  );
}
