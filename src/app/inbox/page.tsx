import Link from "next/link";
import { hasApiKey } from "@/lib/anthropic";
import { imapConfigured, inboxStats, INBOUND_CHANNEL_LABEL, INTENT_LABEL, listInbound, type InboundIntent } from "@/lib/auto/inbox";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { LeadPicker } from "@/components/LeadPicker";
import { Pager, pageParam } from "@/components/Pager";
import { addManualInboundAction, linkInboundAction, processInboxAction } from "../auto-actions/inbox-actions";

export const dynamic = "force-dynamic";

const INTENT_CLS: Record<InboundIntent, string> = {
  appointment_yes: "bg-emerald-100 text-emerald-800",
  order_intent: "bg-orange-100 text-orange-800",
  interested_question: "bg-sky-100 text-sky-800",
  not_now: "bg-amber-100 text-amber-800",
  unsubscribe: "bg-slate-200 text-slate-700",
  negative: "bg-rose-100 text-rose-700",
  auto_reply: "bg-slate-100 text-slate-500",
  other: "bg-violet-100 text-violet-700",
};

const PER_PAGE = 50;

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ msg?: string; u?: string; page?: string }> }) {
  const { msg, u, page: rawPage } = await searchParams;
  const stats = inboxStats();
  // 性能: 1ページ分だけ読む。リード選択は全リードを埋め込まず検索式（LeadPicker）にする
  const total = u === "1" ? stats.unhandled : stats.total;
  const { page, offset } = pageParam(rawPage, total, PER_PAGE);
  const items = listInbound({ limit: PER_PAGE, offset, onlyUnhandled: u === "1" });
  const params = { u: u === "1" ? "1" : undefined };
  const imap = imapConfigured();
  const ai = hasApiKey();

  return (
    <div className="space-y-5">
      <PageHeader
        title="受信箱（受付AI）"
        desc="見込み客からの返信を読み取り、アポOK・質問・今は不要・配信停止・お断りに自動で振り分けます。アポOKは自動でアポ登録し、確認の返信ドラフトを配信キューに入れます。"
      >
        <form action={processInboxAction}>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">受信を処理</button>
        </form>
      </PageHeader>
      <Flash msg={msg} />

      <div className="flex flex-wrap gap-2 text-xs">
        <span className={`rounded-full px-3 py-1 font-semibold ${imap ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
          IMAP: {imap ? "接続設定あり（直近の受信を自動取込）" : "未設定（.env.local の IMAP_* を設定。未設定の間は下のフォームで貼り付け）"}
        </span>
        <span className={`rounded-full px-3 py-1 font-semibold ${ai ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
          判定: {ai ? "Claude による分類＋返信下書き" : "キーワード判定（APIキー未設定）"}
        </span>
        <span className="rounded-full bg-white px-3 py-1 font-semibold text-slate-600 ring-1 ring-slate-200">
          受信 {stats.total} 件・未処理 {stats.unhandled} 件
        </span>
        {Object.entries(stats.byIntent).map(([k, n]) => (
          <span key={k} className={`rounded-full px-3 py-1 font-semibold ${INTENT_CLS[k as InboundIntent] ?? "bg-slate-100"}`}>
            {INTENT_LABEL[k as InboundIntent] ?? k} {n}
          </span>
        ))}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-1 text-sm font-bold text-slate-800">返信を貼り付けて登録</h2>
        <p className="mb-3 text-xs text-slate-500">LINE・電話・メールで受けた返信を貼り付けると、その場で判定して対応します（アポ登録・返信ドラフト・配信停止など）。</p>
        <form action={addManualInboundAction} className="grid gap-2 sm:grid-cols-[2fr_1fr]">
          <LeadPicker placeholder="リードを検索して選択（空なら差出人アドレスで自動照合）" />
          <select name="channel" defaultValue="email" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800">
            {Object.entries(INBOUND_CHANNEL_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <input name="fromAddr" placeholder="差出人（例: 山田 <yamada@example.co.jp>）" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <input name="subject" placeholder="件名（任意）" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <textarea name="body" required rows={4} placeholder="返信の本文" className="rounded-lg border border-slate-300 px-3 py-2 text-sm sm:col-span-2" />
          <div className="sm:col-span-2">
            <button className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-sky-700">登録して判定</button>
          </div>
        </form>
      </section>

      <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
        <Link href="/inbox" className={`rounded-full px-3.5 py-1.5 ${u !== "1" ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
          すべて
        </Link>
        <Link href="/inbox?u=1" className={`rounded-full px-3.5 py-1.5 ${u === "1" ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
          未処理
        </Link>
      </div>

      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">受信はまだありません。</p>
      ) : (
        <div className="space-y-3">
          <Pager basePath="/inbox" params={params} page={page} perPage={PER_PAGE} total={total} />
          {items.map((m) => (
            <article key={m.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {m.intent ? (
                  <span className={`rounded px-1.5 py-0.5 font-bold ${INTENT_CLS[m.intent as InboundIntent]}`}>
                    {INTENT_LABEL[m.intent as InboundIntent]}
                    {m.confidence ? ` ${Math.round(m.confidence * 100)}%` : ""}
                  </span>
                ) : (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-800">未処理</span>
                )}
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{INBOUND_CHANNEL_LABEL[m.channel as keyof typeof INBOUND_CHANNEL_LABEL] ?? m.channel}</span>
                {m.leadId ? (
                  <Link href={`/leads/${m.leadId}`} className="font-semibold text-brand-700 hover:underline">
                    {m.company ?? "リード"}
                  </Link>
                ) : (
                  <span className="font-semibold text-rose-600">リード未特定</span>
                )}
                <span className="text-slate-400">{m.fromAddr}</span>
                <span className="ml-auto text-slate-400">{m.receivedAt.slice(0, 16).replace("T", " ")}</span>
              </div>
              {m.subject && <div className="mt-2 text-sm font-medium text-slate-800">{m.subject}</div>}
              <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-600">{m.body}</pre>
              {(m.action || m.summary) && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
                  {m.action && <span className="rounded bg-slate-900 px-2 py-0.5 font-semibold text-white">対応: {m.action}</span>}
                  {m.proposedAt && <span className="text-slate-600">希望日時 {m.proposedAt.replace("T", " ")}</span>}
                  {m.summary && <span className="text-slate-500">{m.summary}</span>}
                  {m.replyOutboxId && (
                    <Link href="/outbox?s=draft" className="font-semibold text-brand-700 hover:underline">
                      返信ドラフトを確認 →
                    </Link>
                  )}
                </div>
              )}
              {!m.leadId && (
                <form action={linkInboundAction} className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <input type="hidden" name="id" value={m.id} />
                  <LeadPicker required placeholder="紐付けるリードを検索して選択" className="flex-1 text-xs" />
                  <button className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">紐付けて再処理</button>
                </form>
              )}
            </article>
          ))}
          <Pager basePath="/inbox" params={params} page={page} perPage={PER_PAGE} total={total} />
        </div>
      )}
    </div>
  );
}
