import Link from "next/link";
import { BUSINESSES, CHANNEL_LABEL, type Channel } from "@/lib/businesses";
import { countOutboxByStatus, getLeadsByIds, listOutbox, type OutboxStatus } from "@/lib/crm";
import { OutboxCard } from "@/components/OutboxCard";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { Pager, pageParam } from "@/components/Pager";
import { BulkBar } from "@/components/BulkBar";
import { bulkOutboxStatusAction } from "@/app/actions";

export const dynamic = "force-dynamic";

const TABS: [OutboxStatus, string][] = [
  ["draft", "承認待ち"],
  ["approved", "承認済み（未送信）"],
  ["sent", "送信済み"],
  ["skipped", "取り下げ"],
];
const PER_PAGE = 30;
const CHANNELS = Object.keys(CHANNEL_LABEL) as Channel[];
const sel = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs";

export default async function OutboxPage({
  searchParams,
}: {
  searchParams: Promise<{ s?: string; msg?: string; page?: string; q?: string; ch?: string; biz?: string }>;
}) {
  const sp = await searchParams;
  const status = (TABS.find(([k]) => k === sp.s)?.[0] ?? "draft") as OutboxStatus;
  const channel = CHANNELS.includes(sp.ch as Channel) ? (sp.ch as Channel) : undefined;
  const businessId = BUSINESSES.some((b) => b.id === sp.biz) ? sp.biz : undefined;
  const q = (sp.q ?? "").trim().slice(0, 100) || undefined;
  const filter = { channel, businessId, q };
  // 性能: 全件を読まず、件数は SQL で数え、表示する1ページ分だけ読む。リードはまとめて1回で読む。
  const counts = countOutboxByStatus(filter);
  const total = counts[status];
  const { page, offset } = pageParam(sp.page, total, PER_PAGE);
  const items = listOutbox({ status, ...filter, limit: PER_PAGE, offset });
  const leads = getLeadsByIds(items.map((i) => i.leadId));
  const params = { s: status, ch: channel, biz: businessId, q };
  const back = (() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, page: page > 1 ? String(page) : undefined })) if (v) p.set(k, v);
    return `/outbox?${p.toString()}`;
  })();
  const tabHref = (k: OutboxStatus) => {
    const p = new URLSearchParams();
    for (const [kk, v] of Object.entries({ ...params, s: k })) if (v) p.set(kk, v);
    return `/outbox?${p.toString()}`;
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="配信キュー"
        desc="自動生成されたメール／LINE／架電タスクを確認し、承認してから送ります。メールは承認後に「自社メールで送信」で送れます（設定は「連携設定」）。LINE・架電は手動で行い「記録」を押してください。"
      />
      <Flash msg={sp.msg} />
      <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
        {TABS.map(([k, label]) => (
          <Link key={k} href={tabHref(k)} className={`rounded-full px-3.5 py-1.5 ${status === k ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
            {label}
            <span className="ml-1 opacity-70">{counts[k].toLocaleString()}</span>
          </Link>
        ))}
      </div>
      <form className="flex flex-wrap items-center gap-2" action="/outbox">
        <input type="hidden" name="s" value={status} />
        <input name="q" defaultValue={q ?? ""} placeholder="会社名・件名・本文で検索" className={`${sel} min-w-[200px] flex-1`} />
        <select name="ch" defaultValue={channel ?? ""} className={sel}>
          <option value="">チャネル: すべて</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {CHANNEL_LABEL[c]}
            </option>
          ))}
        </select>
        <select name="biz" defaultValue={businessId ?? ""} className={sel}>
          <option value="">事業: すべて</option>
          {BUSINESSES.map((b) => (
            <option key={b.id} value={b.id}>
              {b.short}
            </option>
          ))}
        </select>
        <button className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-bold text-white hover:bg-slate-700">絞り込む</button>
        {(q || channel || businessId) && (
          <Link href={`/outbox?s=${status}`} className="text-xs font-semibold text-slate-500 hover:underline">
            条件をクリア
          </Link>
        )}
      </form>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">該当するアイテムはありません。</p>
      ) : (
        <div className="space-y-3">
          {status === "draft" && (
            <>
              <form id="outbox-bulk" action={bulkOutboxStatusAction} className="hidden">
                <input type="hidden" name="back" value={back} />
              </form>
              <BulkBar formId="outbox-bulk" />
            </>
          )}
          <Pager basePath="/outbox" params={params} page={page} perPage={PER_PAGE} total={total} />
          {items.map((it) => (
            <OutboxCard key={it.id} item={it} lead={leads.get(it.leadId)} showLead back={back} selectForm={status === "draft" ? "outbox-bulk" : undefined} />
          ))}
          <Pager basePath="/outbox" params={params} page={page} perPage={PER_PAGE} total={total} />
        </div>
      )}
    </div>
  );
}
