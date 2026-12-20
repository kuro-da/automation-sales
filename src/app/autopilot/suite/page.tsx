import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import {
  countSuiteLinks,
  countSuiteQueue,
  getSuitePollState,
  listSuiteQueue,
  suiteConfig,
  SUITE_EVENT_LABEL,
  SUITE_MAX_ATTEMPTS,
  type SuiteStatus,
} from "@/lib/auto/suite";
import { backfillSuiteAction, retrySuiteAction, syncSuiteNowAction, testSuiteAction } from "../../auto-actions/suite-actions";

export const dynamic = "force-dynamic";

const STATUS_JA: Record<SuiteStatus, string> = { pending: "再送待ち", sending: "送信中", sent: "送信済み", dry: "記録のみ", failed: "失敗" };
const STATUS_CLS: Record<SuiteStatus, string> = {
  pending: "bg-amber-100 text-amber-800",
  sending: "bg-sky-100 text-sky-800",
  sent: "bg-emerald-100 text-emerald-800",
  dry: "bg-slate-100 text-slate-600",
  failed: "bg-rose-100 text-rose-700",
};

const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
const h2 = "text-base font-bold text-slate-900";
const btn = "rounded-lg px-3 py-1.5 text-xs font-bold";

const fmt = (iso: string | null | undefined) => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "—";
  const j = new Date(t + 9 * 3_600_000);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`;
};

export default async function SuitePage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const c = suiteConfig();
  const counts = c.enabled ? countSuiteQueue() : {};
  const links = c.enabled ? countSuiteLinks() : { appointments: 0, orders: 0, won: 0, lost: 0 };
  const poll = c.enabled ? getSuitePollState() : null;
  const log = c.enabled ? listSuiteQueue({ limit: 50 }) : [];

  return (
    <div className="space-y-6">
      <PageHeader title="営業スイート連携" desc="取ったアポと注文を、営業チームが使う「営業スイート」（自社のCRM/SFA）に自動で登録します。営業スイートで受注・失注にした結果は、こちらのリードに自動で戻ります。">
        <Link href="/autopilot/integrations-out" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← 外部連携へ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 text-sm">
            <h2 className={h2}>つながり</h2>
            <p>
              営業スイート:{" "}
              {c.enabled ? <code className="rounded bg-slate-50 px-1.5 py-0.5 text-xs">{c.url}</code> : <span className="text-slate-500">未設定（SUITE_URL）</span>}
            </p>
            <p className="text-xs">合言葉（SUITE_API_TOKEN）: {c.tokenOk ? <span className="font-bold text-emerald-700">設定済み</span> : <span className="text-slate-500">未設定</span>}</p>
            <p className="text-xs">担当（SUITE_OWNER）: {c.owner || <span className="text-slate-500">未設定（担当未定で登録）</span>}</p>
            <p className="text-xs font-bold">
              モード: SUITE_MODE={c.mode}
              {c.mode === "dry" ? <span className="text-amber-700">（記録だけ・送りません。結果も読みに行きません）</span> : <span className="text-emerald-700">（実際に送り、結果を読みに行きます）</span>}
            </p>
            {c.problems.map((p) => (
              <p key={p} className="text-xs font-bold text-rose-700">
                {p}
              </p>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <form action={testSuiteAction}>
              <button disabled={!c.enabled} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40`}>
                接続テスト
              </button>
            </form>
            <form action={syncSuiteNowAction}>
              <button disabled={!c.enabled || c.mode !== "live"} className={`${btn} bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40`}>
                今すぐ送る・結果を読む
              </button>
            </form>
          </div>
        </div>
        {c.enabled && (
          <div className="grid gap-3 text-center text-xs sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="text-xl font-black text-slate-900">{links.appointments}</div>営業スイートにあるアポ
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="text-xl font-black text-slate-900">{links.orders}</div>注文
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="text-xl font-black text-emerald-700">{links.won}</div>営業スイートで受注
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="text-xl font-black text-rose-700">{links.lost}</div>失注・見送り
            </div>
          </div>
        )}
        {c.enabled && (
          <p className="text-xs text-slate-500">
            送信: 送信済み {counts.sent ?? 0}・記録のみ {counts.dry ?? 0}・再送待ち {(counts.pending ?? 0) + (counts.sending ?? 0)}・失敗 {counts.failed ?? 0}
            {" / "}結果の読み込み: {poll ? `${fmt(poll.at)} ${poll.ok ? `成功（${poll.read}件を読み ${poll.applied}件を反映）` : `失敗: ${poll.error}`}` : "まだ"}
          </p>
        )}
      </section>

      {!c.enabled && (
        <section className={`${card} space-y-2 text-sm text-slate-700`}>
          <h2 className={h2}>つなぎ方</h2>
          <ol className="list-decimal space-y-1 pl-5 text-xs">
            <li>16文字以上のランダムな合言葉を1つ決めます。</li>
            <li>営業スイートの .env に <code>SS_AUTOSALES_TOKEN=合言葉</code> を入れて、営業スイートを起動し直します。</li>
            <li>
              このアプリの .env.local に <code>SUITE_URL</code>（例 http://192.168.12.212:8791）・<code>SUITE_API_TOKEN=同じ合言葉</code>・（任意）<code>SUITE_OWNER=営業スイートの担当者名</code> を入れて起動し直します。
            </li>
            <li>この画面で「接続テスト」。最初は SUITE_MODE=dry（記録だけ）で中身を確かめ、よければ SUITE_MODE=live にします。</li>
          </ol>
        </section>
      )}

      {c.enabled && (
        <section className={`${card} space-y-3`}>
          <h2 className={h2}>過去のアポをまとめて送る</h2>
          <p className="text-xs text-slate-500">
            指定した日数のうちに登録したアポ（今の状態で：予定・実施済み・不在・キャンセル）と注文を送ります。送り済みのものは二重に送りません。SUITE_MODE=dry のときは記録だけです。
          </p>
          <form action={backfillSuiteAction} className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1 text-xs text-slate-600">
              過去
              <select name="days" defaultValue="90" className="rounded border border-slate-300 px-1 py-0.5">
                {[30, 90, 180, 365].map((d) => (
                  <option key={d} value={d}>
                    {d}日
                  </option>
                ))}
              </select>
            </label>
            <button className={`${btn} bg-slate-700 text-white hover:bg-slate-800`}>過去のアポをまとめて送る</button>
          </form>
        </section>
      )}

      {c.enabled && (
        <section className={`${card} space-y-2`}>
          <h2 className={h2}>送信の記録（新しい順・50件）</h2>
          <p className="text-xs text-slate-500">失敗したら1分→5分→30分→2時間の間隔で最大{SUITE_MAX_ATTEMPTS}回まで再送します（10分ごとの定時チェック）。合言葉の違いなど 4xx は再送しません。</p>
          {log.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500">まだありません。</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="px-3 py-2">日時</th>
                    <th className="px-3 py-2">種類</th>
                    <th className="px-3 py-2">会社</th>
                    <th className="px-3 py-2">アポの日時</th>
                    <th className="px-3 py-2">結果</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((e) => (
                    <tr key={e.id} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap px-3 py-2 text-slate-600">{fmt(e.createdAt)}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-bold text-slate-700">{SUITE_EVENT_LABEL[e.event] ?? e.event}</td>
                      <td className="px-3 py-2 text-slate-700">{e.company || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-600">{e.scheduledAt ? e.scheduledAt.replace("T", " ") : "—"}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-1.5 py-0.5 font-bold ${STATUS_CLS[e.status] ?? ""}`}>{STATUS_JA[e.status] ?? e.status}</span>
                        {e.attempts > 1 && <span className="ml-1 text-slate-500">{e.attempts}回</span>}
                        {e.status === "pending" && e.attempts > 0 && <span className="ml-1 text-slate-500">次 {fmt(e.nextAt)}</span>}
                        {e.lastError && (
                          <div className="mt-0.5 max-w-xs truncate text-rose-600" title={e.lastError}>
                            {e.lastError}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {e.status === "failed" && (
                          <form action={retrySuiteAction}>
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
        </section>
      )}

      <section className={`${card} space-y-2 text-xs text-slate-600`}>
        <h2 className={h2}>営業スイートでどう見えるか</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>アポ獲得 → 顧客（会社名で名寄せ）・商談「アポ: 事業名」（ステージ「見込み」・次回予定＝アポの日）・アポの日の ToDo「【アポ】10:00 会社名(訪問)」。経路・方法・ご担当・リードのURLは商談の活動に残ります。</li>
          <li>日程変更 → 商談の次回予定と ToDo の日付が変わります。キャンセル・不在 → ToDo を閉じて活動に記録。実施済み → 活動に記録し、ステージを「ヒアリング」へ。</li>
          <li>注文 → 同じ相手の商談を「受注」に（無ければ受注の商談を作る。2回目からは活動に残すだけ）。</li>
          <li>営業スイートで受注 → こちらのリードを「成約」（全配信停止）。失注・見送り → 「失注」（Stage C へ）。アポの ToDo を済みにする → こちらのアポを「実施済み」。</li>
          <li>電話番号・メールは送りません（営業スイートは持たない決まり）。</li>
        </ul>
      </section>
    </div>
  );
}
