import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { getMailConfig } from "@/lib/mailer";
import {
  buildWeeklyReport,
  fmtCounts,
  getWeeklySend,
  lastCompletedWeek,
  PACE_LABEL,
  parseWeekParam,
  renderWeeklyText,
  reportRecipients,
  weekRangeOf,
  type BizWeekly,
} from "@/lib/auto/reports";
import { sendWeeklyReportNowAction } from "../../auto-actions/reminder-actions";

export const dynamic = "force-dynamic";

const DAY = 86_400_000;
const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);
const PACE_CLS = { "on-track": "text-emerald-600", "at-risk": "text-amber-600", behind: "text-rose-600" } as const;

function BizCard({ v, big = false }: { v: BizWeekly; big?: boolean }) {
  const pct = v.target > 0 ? Math.min(100, Math.round((v.monthToDate / v.target) * 100)) : 0;
  const rows: [string, string][] = [
    ["アポの経路", fmtCounts(v.apptSources)],
    ["リードの出どころ", fmtCounts(v.leadSources)],
    ["送信", `${sum(v.sends)}件（${fmtCounts(v.sends)}）`],
    ["返信", `${sum(v.replies)}件（${fmtCounts(v.replies)}）`],
    ["架電", `${sum(v.calls)}件（${fmtCounts(v.calls)}）`],
    ["フォーム", `${sum(v.forms)}件（${fmtCounts(v.forms)}）`],
    ["新規リード", `${v.newLeads}件`],
    ["リマインド送信", `${v.reminders}件`],
    ...(v.orders
      ? ([
          [
            `${v.orders.label}（今週）`,
            `${v.orders.week}件${v.orders.amountWeek ? `（${v.orders.amountWeek.toLocaleString("ja-JP")}円）` : ""}・注文リンクを開いた ${v.orders.clicksWeek}回`,
          ],
          [`${v.orders.label}（今月）`, `${v.orders.monthToDate} / 目標 ${v.orders.target}件・月末見込み ${v.orders.projected}件【${PACE_LABEL[v.orders.pace]}】`],
        ] as [string, string][])
      : []),
  ];
  return (
    <div className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${big ? "sm:col-span-2" : ""}`}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="h-3 w-3 rounded-full" style={{ backgroundColor: v.hex }} />
        <h2 className="text-sm font-bold text-slate-800">{v.name}</h2>
        <span className={`ml-auto text-xs font-bold ${PACE_CLS[v.pace]}`}>{PACE_LABEL[v.pace]}</span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div>
          <div className="text-[11px] text-slate-500">今週のアポ</div>
          <div className={`${big ? "text-3xl" : "text-2xl"} font-black text-slate-900`}>{v.appointmentsWeek}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">今月の累計 / 目標</div>
          <div className={`${big ? "text-3xl" : "text-2xl"} font-black text-slate-900`}>
            {v.monthToDate}
            <span className="text-sm font-bold text-slate-400"> / {v.target}</span>
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">月末見込み</div>
          <div className={`${big ? "text-3xl" : "text-2xl"} font-black ${PACE_CLS[v.pace]}`}>{v.projected}</div>
        </div>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: v.hex }} />
      </div>
      <div className="mt-1 text-[11px] text-slate-500">
        予定日だったアポ: 実施 {v.doneWeek}・不在 {v.noShowWeek}
      </div>
      <dl className="mt-3 grid gap-1 text-xs">
        {rows.map(([k, val]) => (
          <div key={k} className="grid grid-cols-[7rem_1fr] gap-2">
            <dt className="text-slate-500">{k}</dt>
            <dd className="text-slate-800">{val}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default async function WeeklyReportPage({ searchParams }: { searchParams: Promise<{ week?: string; msg?: string; ok?: string }> }) {
  const { week: w, msg, ok } = await searchParams;
  const now = new Date();
  const week = parseWeekParam(w) ?? lastCompletedWeek(now);
  const report = buildWeeklyReport(now, { week, now });
  const text = renderWeeklyText(report);
  const prev = weekRangeOf(Date.parse(week.startIso) - 7 * DAY).weekStart;
  const next = weekRangeOf(Date.parse(week.startIso) + 7 * DAY);
  const hasNext = Date.parse(next.startIso) <= now.getTime();
  const sent = getWeeklySend(week.weekStart);
  const to = reportRecipients();
  const mode = getMailConfig().mode;

  return (
    <div className="space-y-6">
      <PageHeader title="週次レポート" desc="毎週月曜 8:00 に先週分を REPORT_TO へメールで送ります（週1回だけ）。ここでは任意の週を確認・今すぐ送信できます。">
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← オートパイロットへ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Link href={`/reports/weekly?week=${prev}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← 前の週
        </Link>
        <div className="text-base font-black text-slate-900">{week.label}</div>
        {hasNext && (
          <Link href={`/reports/weekly?week=${next.weekStart}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold text-slate-700 hover:bg-slate-50">
            次の週 →
          </Link>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <span className="text-xs text-slate-500">
            送信先: {to.length ? to.join(", ") : <span className="text-amber-600">REPORT_TO 未設定</span>}（MAIL_MODE={mode}）
            {sent && `・${sent.manual ? "手動" : "自動"}送信済み ${sent.sentAt.slice(0, 16).replace("T", " ")}Z（${sent.mode}${sent.ok ? "" : "・失敗あり"}）`}
          </span>
          <form action={sendWeeklyReportNowAction}>
            <input type="hidden" name="week" value={week.weekStart} />
            <button disabled={!to.length} className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-sky-700 disabled:opacity-40">
              {sent ? "もう一度送る" : "今すぐ送信"}
            </button>
          </form>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <BizCard v={report.group} big />
        {report.businesses.map((v) => (
          <BizCard key={v.businessId} v={v} />
        ))}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-2 text-sm font-bold text-slate-800">要対応（{report.issues.length}）</h2>
        {report.issues.length === 0 ? (
          <p className="text-sm text-slate-500">ありません。</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {report.issues.map((i, n) => (
              <li key={n} className="flex gap-2">
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold ${i.level === "todo" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800"}`}>
                  {i.level === "todo" ? "要設定" : "注意"}
                </span>
                {i.href ? (
                  <Link href={i.href} className="text-slate-800 hover:underline">
                    {i.text}
                  </Link>
                ) : (
                  <span className="text-slate-800">{i.text}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {report.failedRuns.length > 0 && (
          <ul className="mt-3 space-y-0.5 text-xs text-slate-600">
            {report.failedRuns.slice(0, 10).map((f, n) => (
              <li key={n}>
                {f.startedAt.slice(0, 16).replace("T", " ")}Z {f.agent}
                {f.businessId && `(${f.businessId})`}: {f.summary}
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <summary className="cursor-pointer text-sm font-bold text-slate-800">メール本文のプレビュー</summary>
        <pre className="mt-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">{text}</pre>
      </details>
    </div>
  );
}
