import { salesBoard } from "@/lib/salesBoard";
import Link from "next/link";
import { PageHeader, BizBadge } from "@/components/badges";
import { countOutboxByStatus } from "@/lib/crm";
import { inboxStats, todayCallStats } from "@/lib/auto/inbox";
import { countResultDue, listResultDue } from "@/lib/auto/reminders";
import { queueSummary } from "@/lib/auto/calls";
import { countMonthAppointments, getSettings, listAppointmentsOn } from "@/lib/auto/store";

export const dynamic = "force-dynamic";

/** JST の今日 "YYYY-MM-DD" */
function todayJst(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * 今日やること：毎朝ここを開けば、人がやるべき作業が上から順に並ぶ。
 * 件数はすべて SQL で数える（全件を読み込まない）。
 */
export default function TodayPage() {
  const date = todayJst();
  const followups = salesBoard().rows.filter(r => r.lane === "due");
  const outbox = countOutboxByStatus();
  const inbox = inboxStats();
  const resultDue = countResultDue();
  const resultList = listResultDue({ limit: 5 });
  const appts = listAppointmentsOn(date, 50);
  const calls = queueSummary();
  const called = todayCallStats();
  const monthAppts = countMonthAppointments();
  const settings = getSettings();
  const monthTarget = settings.groupMonthlyTarget ?? 0;

  const tasks: { key: string; n: number; title: string; hint: string; href: string; cta: string; tone: "urgent" | "normal" }[] = [
    { key: "inbox", n: inbox.unhandled, title: "返信・受信の確認", hint: "相手からの返信は最優先。アポの候補日が来ていないか確認します。", href: "/inbox", cta: "受信を開く", tone: "urgent" },
    { key: "deals", n: followups.length, title: "商談・見積のフォロー", hint: "対応期限に達した案件と、次回予定のない7日以上の商談を確認します。", href: "/deals?lane=due", cta: "商談ボードへ", tone: "urgent" },
    { key: "result", n: resultDue, title: "アポの結果を記録", hint: "終わったアポに「実施／すっぽかし／キャンセル」を付けます。すっぽかしは再調整の下書きが自動で作られます。", href: "/appointments", cta: "アポを開く", tone: "urgent" },
    { key: "draft", n: outbox.draft, title: "下書きの承認", hint: "AIが作った文面を確認して承認します。まとめて承認もできます（送信前に確認役がもう一度見ます）。", href: "/outbox", cta: "承認待ちを開く", tone: "normal" },
    { key: "calls", n: calls.due, title: "今日の架電", hint: `折り返し ${calls.callbacks}件・いま電話してよい時間帯 ${calls.inWindow}件。数字キーで結果を記録できます。`, href: "/calls/session", cta: "架電を始める", tone: "normal" },
    { key: "approved", n: outbox.approved, title: "承認済み・未送信", hint: "LINE・架電タスクや、手動送信のメールが残っています。", href: "/outbox?s=approved", cta: "開く", tone: "normal" },
  ];
  const open = tasks.filter((t) => t.n > 0);
  const done = tasks.filter((t) => t.n === 0);

  return (
    <div className="space-y-5">
      <PageHeader title="今日やること" desc={`${date.replace(/-/g, "/")}　人がやる作業を、急ぐ順に並べています。0件のものは下にまとめます。`} />

      <section className="daily-track" aria-label="本日の依頼状況">
        <div><b>対応待ち {open.length} 種類</b><span>残り 0 件の項目　{done.length} / {tasks.length}</span></div>
        <div>{tasks.map(t=><Link href={t.href} key={t.key} data-clear={!t.n} title={t.title}>
          <strong>{t.n ? t.n+"件" : "✓"}</strong>
          {({inbox:"返信",deals:"商談",result:"結果",draft:"承認",calls:"架電",approved:"送信"} as Record<string,string>)[t.key]}
        </Link>)}</div>
      </section>
      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label="今日のアポ" value={`${appts.length}件`} />
        <Stat label="今日の架電" value={`${called.total}件`} sub={called.byOutcome.appointment ? `うちアポ ${called.byOutcome.appointment}件` : undefined} />
        <Stat label="今月のアポ（全体）" value={`${monthAppts}件`} sub={monthTarget ? `目標 ${monthTarget}件` : undefined} />
      </section>

      {open.length === 0 ? (
        <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm font-semibold text-emerald-800">いま人がやる作業はありません。おつかれさまです。</p>
      ) : (
        <ol className="space-y-2">
          {open.map((t, i) => (
            <li key={t.key}>
              <Link href={t.href} className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-300 hover:shadow">
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-sm font-black text-white ${t.tone === "urgent" ? "bg-rose-500" : "bg-brand-600"}`}>{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-2">
                    <span className="font-bold text-slate-900">{t.title}</span>
                    <span className={`text-lg font-black ${t.tone === "urgent" ? "text-rose-600" : "text-slate-900"}`}>{t.n.toLocaleString()}件</span>
                  </span>
                  <span className="block text-xs text-slate-500">{t.hint}</span>
                </span>
                <span className="hidden shrink-0 rounded-full bg-slate-900 px-4 py-1.5 text-xs font-bold text-white sm:inline">{t.cta} →</span>
              </Link>
            </li>
          ))}
        </ol>
      )}

      <section className="grid gap-4 lg:grid-cols-2">
        <Card title="今日のアポ" href="/appointments">
          {appts.length === 0 ? (
            <p className="text-sm text-slate-400">今日の予定はありません。</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {appts.map((a) => (
                <li key={a.id}>
                  <Link href={`/leads/${a.leadId}`} className="flex items-center gap-3 py-2 text-sm hover:bg-slate-50">
                    <span className="w-12 shrink-0 font-mono font-bold text-slate-900">{a.scheduledAt?.slice(11, 16) || "--:--"}</span>
                    <BizBadge id={a.businessId} />
                    <span className="min-w-0 flex-1 truncate text-slate-800">{a.company || "（会社名なし）"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="結果の記録待ち" href="/appointments">
          {resultList.length === 0 ? (
            <p className="text-sm text-slate-400">記録待ちはありません。</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {resultList.map((a) => (
                <li key={a.id}>
                  <Link href={`/leads/${a.leadId}`} className="flex items-center gap-3 py-2 text-sm hover:bg-slate-50">
                    <span className="w-24 shrink-0 font-mono text-xs text-slate-500">{a.scheduledAt?.slice(5, 16).replace("T", " ") || "未定"}</span>
                    <BizBadge id={a.businessId} />
                    <span className="min-w-0 flex-1 truncate text-slate-800">{a.company || "（会社名なし）"}</span>
                  </Link>
                </li>
              ))}
              {resultDue > resultList.length && <li className="pt-2 text-xs text-slate-400">ほか {resultDue - resultList.length}件</li>}
            </ul>
          )}
        </Card>
      </section>

      {done.length > 0 && (
        <p className="text-xs text-slate-400">
          済み：{done.map((t) => t.title).join("・")}
        </p>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-black text-slate-900">{value}</div>
      {sub && <div className="text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

function Card({ title, href, children }: { title: string; href: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-800">{title}</h3>
        <Link href={href} className="text-xs font-semibold text-brand-600 hover:underline">すべて見る →</Link>
      </div>
      {children}
    </section>
  );
}
