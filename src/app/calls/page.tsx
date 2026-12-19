import Link from "next/link";
import type { Lead, OutboxItem } from "@/lib/crm";
import { CALL_OUTCOME_LABEL, type CallOutcome } from "@/lib/auto/store";
import { todayCallStats, todayStartJst } from "@/lib/auto/inbox";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { logCallAction } from "../auto-actions/inbox-actions";
import { callCandidates, queueSummary } from "@/lib/auto/calls";
import { businessName } from "@/lib/auto/store";
import { Pager, pageParam } from "@/components/Pager";

export const dynamic = "force-dynamic";

const PER_PAGE = 30;
const RANK_ORDER: Record<string, number> = { S: 0, A: 1, B: 2, C: 3 };

type Task = { item: OutboxItem; lead: Lead };

function rankOf(l: Lead): number {
  return RANK_ORDER[String(l.meta.rank ?? "").toUpperCase()] ?? 9;
}

export default async function CallsPage({ searchParams }: { searchParams: Promise<{ msg?: string; all?: string; page?: string }> }) {
  const { msg, all, page: rawPage } = await searchParams;
  const endOfToday = new Date(new Date(todayStartJst()).getTime() + 86_400_000).toISOString();
  const today = todayStartJst();
  // 性能: 架電アイテムとリードを1回のクエリで読み（全ドラフトを読み、アイテムごとに getLead していた）、キューの集計にも使い回す
  const candidates = callCandidates();
  const q = queueSummary({ candidates });
  const tasks: Task[] = [...candidates];
  tasks.sort((a, b) => rankOf(a.lead) - rankOf(b.lead) || Number(b.lead.meta.score ?? 0) - Number(a.lead.meta.score ?? 0) || (a.item.dueAt < b.item.dueAt ? -1 : a.item.dueAt > b.item.dueAt ? 1 : 0));
  const due = tasks.filter((t) => t.item.dueAt < endOfToday);
  const later = tasks.length - due.length;
  const shown = all ? tasks : due;
  const { page, offset } = pageParam(rawPage, shown.length, PER_PAGE);
  const list = shown.slice(offset, offset + PER_PAGE);
  const params = { all: all ? "1" : undefined };
  const stats = todayCallStats();
  const appt = stats.byOutcome.appointment ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="今日の架電リスト"
        desc="期日が来た架電タスクを、ランクの高い順に並べています。電話番号をタップして発信し、結果をワンクリックで記録してください。アポ獲得は自動でアポ管理に計上され、不在・再架電は次のコールが予約されます。"
      />
      <Flash msg={msg} />

      <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-black text-slate-900">架電セッション</h2>
            <p className="mt-1 text-xs text-slate-600">
              優先度順に1社ずつ表示します。要点・台本を見て発信 → 数字キーで結果 → Enter で保存して次へ。資料送付・アポ確認のメールは自動で下書きされます。
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
              <span className="rounded-full bg-white px-3 py-1 ring-1 ring-slate-200">今掛ける <b className="text-emerald-700">{q.due}</b> 社</span>
              <span className="rounded-full bg-white px-3 py-1 ring-1 ring-slate-200">約束・再架電 <b className="text-amber-700">{q.callbacks}</b></span>
              <span className="rounded-full bg-white px-3 py-1 ring-1 ring-slate-200">つながりやすい時間帯 <b>{q.inWindow}</b></span>
              {q.noPhone > 0 && <span className="rounded-full bg-white px-3 py-1 text-rose-700 ring-1 ring-rose-200">電話番号なし {q.noPhone}</span>}
            </div>
          </div>
          <Link
            href="/calls/session"
            className={`rounded-xl px-6 py-3 text-base font-black text-white shadow ${q.due ? "bg-emerald-600 hover:bg-emerald-700" : "pointer-events-none bg-slate-300"}`}
          >
            ▶ 架電セッション開始
          </Link>
        </div>
        {Object.keys(q.byBusiness).length > 1 && (
          <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
            {Object.entries(q.byBusiness).map(([id, n]) => (
              <Link key={id} href={`/calls/session?biz=${id}`} className="rounded-full bg-white px-3 py-1 font-semibold text-slate-700 ring-1 ring-slate-200 hover:ring-emerald-400">
                {businessName(id)}だけ（{n}）
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="今日の架電" value={stats.total} />
        <Stat label="アポ獲得" value={appt} accent="text-emerald-600" />
        <Stat label="アポ率" value={stats.total ? `${Math.round((appt / stats.total) * 100)}%` : "—"} />
        <Stat label="残り（今日分）" value={due.length} accent={due.length ? "text-amber-600" : undefined} />
      </section>
      {stats.total > 0 && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {(Object.keys(CALL_OUTCOME_LABEL) as CallOutcome[]).map((k) =>
            stats.byOutcome[k] ? (
              <span key={k} className="rounded-full bg-white px-3 py-1 font-semibold text-slate-600 ring-1 ring-slate-200">
                {CALL_OUTCOME_LABEL[k]} {stats.byOutcome[k]}
              </span>
            ) : null,
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
        <Link href="/calls" className={`rounded-full px-3.5 py-1.5 ${!all ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
          今日まで（{due.length}）
        </Link>
        <Link href="/calls?all=1" className={`rounded-full px-3.5 py-1.5 ${all ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
          先の予定も表示（+{later}）
        </Link>
      </div>

      {list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">今日の架電タスクはありません。</p>
      ) : (
        <div className="space-y-3">
          <Pager basePath="/calls" params={params} page={page} perPage={PER_PAGE} total={shown.length} />
          {list.map(({ item, lead }) => (
            <article key={item.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <BizBadge id={lead.businessId} />
                {lead.meta.rank && <span className="rounded bg-slate-900 px-2 py-0.5 font-black text-white">RANK {lead.meta.rank}</span>}
                {lead.meta.formBlocked && <span className="rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-800">フォーム不可 → 架電: {String(lead.meta.formBlocked)}</span>}
                <span className="font-mono text-slate-500">{item.stepKey}</span>
                {item.status === "approved" && <span className="rounded bg-sky-100 px-1.5 py-0.5 font-semibold text-sky-800">承認済み</span>}
                {lead.meta.verified === "no" && <span className="rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-700">公式確認前</span>}
                <span className={`ml-auto ${item.dueAt < today ? "font-semibold text-rose-600" : "text-slate-400"}`}>予定 {item.dueAt.slice(0, 10)}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <Link href={`/leads/${lead.id}`} className="text-base font-bold text-slate-900 hover:underline">
                  {lead.company}
                </Link>
                {lead.contactName && <span className="text-sm text-slate-600">{lead.contactName}</span>}
                {lead.phone ? (
                  <a href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`} className="rounded-lg bg-emerald-600 px-3 py-1 text-sm font-bold text-white hover:bg-emerald-700">
                    ☎ {lead.phone}
                  </a>
                ) : (
                  <span className="text-xs font-semibold text-rose-600">電話番号未登録</span>
                )}
              </div>
              <details className="mt-3 rounded-xl bg-slate-50 p-3" open={list.length <= 5}>
                <summary className="cursor-pointer text-xs font-semibold text-slate-600">トークスクリプト：{item.subject}</summary>
                <pre className="mt-2 whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-700">{item.body}</pre>
              </details>
              <form action={logCallAction} className="mt-3 grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-[1.2fr_2fr_1.2fr_auto] sm:items-end">
                <input type="hidden" name="outboxId" value={item.id} />
                <label className="text-[11px] text-slate-500">
                  結果
                  <select name="outcome" required defaultValue="" className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800">
                    <option value="" disabled>
                      選択
                    </option>
                    {(Object.keys(CALL_OUTCOME_LABEL) as CallOutcome[]).map((k) => (
                      <option key={k} value={k}>
                        {CALL_OUTCOME_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-slate-500">
                  メモ
                  <input name="note" placeholder="例: 総務の佐藤様、来週なら可" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                </label>
                <label className="text-[11px] text-slate-500">
                  日時（アポ・再架電）
                  <input type="datetime-local" name="scheduledAt" className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
                </label>
                <button className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-bold text-white hover:bg-slate-700">記録</button>
              </form>
            </article>
          ))}
          <Pager basePath="/calls" params={params} page={page} perPage={PER_PAGE} total={shown.length} />
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-black ${accent ?? "text-slate-900"}`}>{value}</div>
    </div>
  );
}
