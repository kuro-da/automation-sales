import Link from "next/link";
import { notFound } from "next/navigation";
import { CHANNEL_LABEL, getBusiness } from "@/lib/businesses";
import { countLeads, countOutbox, listLeads, listOutboxWithLeads } from "@/lib/crm";

export const dynamic = "force-dynamic";

interface Task {
  kind: string;
  color: string;
  company: string;
  desc: string;
  href: string;
}

const MAX_ROWS = 100;

export default async function WorldTasksPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = getBusiness(id);
  if (!b) notFound();
  // 性能: 件数は SQL で数え、一覧は先頭 MAX_ROWS 件だけ読む（全リード・全ドラフトを読み込まない）
  const stalledQ = { businessId: id, stage: "B" as const, stageEnteredBefore: new Date(Date.now() - 14 * 86_400_000).toISOString() };
  const missingQ = { businessId: id, noContact: true, excludeDone: true };
  const counts = {
    drafts: countOutbox({ status: "draft", businessId: id }),
    approved: countOutbox({ status: "approved", businessId: id }),
    stalled: countLeads(stalledQ),
    missing: countLeads(missingQ),
  };
  let left = MAX_ROWS;
  const take = (n: number) => {
    const k = Math.max(0, Math.min(left, n));
    left -= k;
    return k;
  };
  const nDrafts = take(counts.drafts);
  const nApproved = take(counts.approved);
  const nStalled = take(counts.stalled);
  const nMissing = take(counts.missing);
  const drafts = nDrafts ? listOutboxWithLeads({ status: "draft", businessId: id, limit: nDrafts }) : [];
  const approved = nApproved ? listOutboxWithLeads({ status: "approved", businessId: id, limit: nApproved }) : [];
  const stalled = nStalled ? listLeads({ ...stalledQ, limit: nStalled }) : [];
  const missing = nMissing ? listLeads({ ...missingQ, limit: nMissing }) : [];
  const totalTasks = counts.drafts + counts.approved + counts.stalled + counts.missing;

  const tasks: Task[] = [
    ...drafts.map(({ item: o, lead }) => ({ kind: "送信前確認", color: "#f59e0b", company: lead.company, desc: `${o.stepKey}（${CHANNEL_LABEL[o.channel]}）の文面を確認して承認`, href: "/outbox" })),
    ...approved.map(({ item: o, lead }) => ({ kind: "送信待ち", color: "#2563eb", company: lead.company, desc: `${o.stepKey}（${CHANNEL_LABEL[o.channel]}）は承認済み。送信して記録`, href: "/outbox?s=approved" })),
    ...stalled.map((l) => ({ kind: "停滞フォロー", color: "#d946ef", company: l.company, desc: "検討開始から2週間以上動きなし。担当者から架電", href: `/leads/${l.id}` })),
    ...missing.map((l) => ({ kind: "連絡先登録", color: "#e11d48", company: l.company, desc: "メール・電話・LINEのいずれかを登録", href: `/leads/${l.id}` })),
  ];

  return (
    <div className="space-y-4">
      <div>
        <div className="text-[10px] font-black tracking-widest text-slate-400">TASK CENTER</div>
        <h1 className="text-xl font-black text-slate-900">営業タスク</h1>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi n={counts.drafts} label="確認待ち" />
        <Kpi n={counts.missing} label="連絡先未登録" />
        <Kpi n={counts.stalled} label="停滞フォロー" />
      </div>
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        {tasks.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-500">いまやるべきタスクはありません 🎉</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {tasks.map((t, i) => (
              <li key={i}>
                <Link href={t.href} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm hover:bg-slate-50">
                  <span className="rounded-md px-2 py-0.5 text-[11px] font-black text-white" style={{ backgroundColor: t.color }}>{t.kind}</span>
                  <span className="font-bold text-slate-900">{t.company}</span>
                  <span className="text-xs text-slate-500">{t.desc}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {totalTasks > tasks.length && (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            ほか {(totalTasks - tasks.length).toLocaleString()} 件（
            <Link href={`/outbox?biz=${id}`} className="font-semibold text-brand-700 hover:underline">
              配信キュー
            </Link>
            ・
            <Link href={`/b/${id}/leads`} className="font-semibold text-brand-700 hover:underline">
              営業候補一覧
            </Link>
            で確認）
          </p>
        )}
      </section>
    </div>
  );
}

function Kpi({ n, label }: { n: number; label: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
      <div className="text-3xl font-black tabular-nums text-slate-900">{n}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}
