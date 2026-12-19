import Link from "next/link";
import { PageHeader, BizBadge } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { listOutbox } from "@/lib/crm";
import { FORM_STATUS_LABEL, countFormsTodayByStatus, formConfig, getSenderProfile, listFormSubmissions, type FormStatus } from "@/lib/auto/formsender";
import { retryFormAction, sendFormsAction } from "@/app/auto-actions/form-actions";
import { InspectPanel } from "./InspectPanel";

export const dynamic = "force-dynamic";

const BADGE: Record<FormStatus, string> = {
  submitted: "bg-emerald-100 text-emerald-800",
  dry: "bg-sky-100 text-sky-800",
  captcha: "bg-amber-100 text-amber-800",
  refused: "bg-rose-100 text-rose-800",
  unsupported: "bg-slate-200 text-slate-700",
  failed: "bg-rose-100 text-rose-800",
};

const fmt = (iso: string) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function FormsPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const cfg = formConfig();
  const today = countFormsTodayByStatus();
  const subs = listFormSubmissions(100);
  const queued = listOutbox({ status: "approved" }).filter((i) => (i.channel as string) === "form").length;
  const bizMissing = BUSINESSES.filter((b) => !b.draft)
    .map((b) => ({ b, missing: getSenderProfile(b.id).missing }))
    .filter((x) => x.missing.length);

  return (
    <div className="space-y-5">
      <PageHeader
        title="問い合わせフォーム送信"
        desc="メールアドレスが無い会社へ、承認済み・レビュー合格の文面を相手サイトの問い合わせフォームから送ります。営業お断りの記載・CAPTCHA があるサイトには送らず、架電リストに回します。同じ会社サイトへは2回送りません。"
      >
        <form action={sendFormsAction}>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">承認済みフォームを送信（{queued}件）</button>
        </form>
      </PageHeader>
      <Flash msg={msg} />

      <section className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
          <h2 className="text-base font-black text-slate-900">設定</h2>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5">
            <dt className="text-slate-500">モード</dt>
            <dd>
              {cfg.mode === "live" ? (
                <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800">live（実際に送信）</span>
              ) : (
                <span className="rounded bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-800">dry（入力と撮影のみ・送信しない）</span>
              )}
              <span className="ml-2 text-xs text-slate-500">FORM_MODE</span>
            </dd>
            <dt className="text-slate-500">1日の上限</dt>
            <dd>
              {cfg.dailyLimit}件 <span className="text-xs text-slate-500">FORM_DAILY_LIMIT・間隔 {cfg.gapSec}秒・1回 {cfg.budgetSec}秒まで</span>
            </dd>
            <dt className="text-slate-500">ブラウザ</dt>
            <dd>{cfg.browser ? <span className="break-all">{cfg.browser.channel === "msedge" ? "Microsoft Edge" : cfg.browser.channel === "chrome" ? "Google Chrome" : "指定パス"}（{cfg.browser.path}）</span> : <span className="font-bold text-rose-700">見つかりません（Edge か Chrome を入れるか FORM_BROWSER_PATH を設定）</span>}</dd>
            <dt className="text-slate-500">AI 補完</dt>
            <dd>{cfg.ai ? "あり（ルールで埋まらない必須欄だけ）" : "なし（ANTHROPIC_API_KEY 未設定）"}</dd>
            <dt className="text-slate-500">送信者情報</dt>
            <dd>
              {cfg.missing.length ? (
                <span className="text-amber-800">共通の未設定: {cfg.missing.join("、")}</span>
              ) : (
                <span className="text-emerald-700">共通の必須項目は設定済み</span>
              )}
              {bizMissing.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs text-amber-800">
                  {bizMissing.map(({ b, missing }) => (
                    <li key={b.id}>
                      {b.name}: {missing.join("、")}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </dl>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 text-sm">
          <h2 className="text-base font-black text-slate-900">今日の結果</h2>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {(Object.keys(FORM_STATUS_LABEL) as FormStatus[]).map((k) => (
              <div key={k} className="rounded-xl bg-slate-50 px-3 py-2">
                <div className="text-[11px] text-slate-500">{FORM_STATUS_LABEL[k]}</div>
                <div className="text-xl font-black text-slate-900">
                  {today[k]}
                  {k === "submitted" && <span className="ml-1 text-xs font-normal text-slate-500">/ {cfg.dailyLimit}</span>}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">送信待ち（承認済み・フォーム）: {queued}件。自動サイクルでは「自動送信」がオンのときだけ送ります。</p>
        </div>
      </section>

      <InspectPanel businesses={BUSINESSES.filter((b) => !b.draft).map(({ id, name }) => ({ id, name }))} />

      <section className="space-y-2">
        <h2 className="text-base font-black text-slate-900">送信履歴</h2>
        {subs.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">まだ記録はありません。</p>
        ) : (
          <div className="space-y-2">
            {subs.map((s) => (
              <div key={s.id} className="flex gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                {s.screenshots[0] ? (
                  <a href={`/api/form-shot/${s.screenshots[0].replace(/\.png$/, "")}`} target="_blank" rel="noreferrer" className="shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/form-shot/${s.screenshots[0].replace(/\.png$/, "")}`} alt="入力後の画面" className="h-24 w-32 rounded-md border border-slate-200 object-cover object-top" loading="lazy" />
                  </a>
                ) : (
                  <div className="flex h-24 w-32 shrink-0 items-center justify-center rounded-md bg-slate-50 text-[11px] text-slate-400">画像なし</div>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${BADGE[s.status]}`}>{FORM_STATUS_LABEL[s.status]}</span>
                    <BizBadge id={s.businessId} />
                    {s.leadId ? (
                      <Link href={`/leads/${s.leadId}`} className="font-bold text-slate-900 hover:underline">
                        {s.company || "（会社名なし）"}
                      </Link>
                    ) : null}
                    <span className="text-xs text-slate-500">{fmt(s.createdAt)}</span>
                    {s.mode === "dry" && s.status !== "dry" && <span className="text-[11px] text-slate-400">（dry 実行時）</span>}
                  </div>
                  <a href={s.url} target="_blank" rel="noreferrer" className="block truncate text-xs text-sky-700 underline">
                    {s.url}
                  </a>
                  <p className="whitespace-pre-wrap break-all text-xs text-slate-600">{s.detail}</p>
                  {s.screenshots.length > 1 && (
                    <a href={`/api/form-shot/${s.screenshots[1].replace(/\.png$/, "")}`} target="_blank" rel="noreferrer" className="text-xs text-sky-700 underline">
                      送信後の画面
                    </a>
                  )}
                  {s.status === "failed" && !s.clicked && (
                    <form action={retryFormAction}>
                      <input type="hidden" name="id" value={s.id} />
                      <button className="mt-1 rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">再試行の対象に戻す</button>
                    </form>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
