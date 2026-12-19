import Link from "next/link";
import { notFound } from "next/navigation";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { FIELDS, getImportJob } from "@/lib/auto/importer";
import { undoImportAction } from "@/app/auto-actions/import-actions";

export const dynamic = "force-dynamic";

export default async function ImportJobPage({
  params,
  searchParams,
}: {
  params: Promise<{ jobId: string }>;
  searchParams: Promise<{ msg?: string }>;
}) {
  const { jobId } = await params;
  const { msg } = await searchParams;
  const job = getImportJob(jobId);
  if (!job) notFound();
  const c = job.counts;
  const rejected = c.dup_existing + c.dup_file + c.invalid + c.no_contact;
  const label = (k: string) => FIELDS.find((f) => f.key === k)?.label ?? k;

  return (
    <div className="space-y-6">
      <PageHeader title="取り込み結果" desc={`「${job.filename}」 / 流入元: ${job.source}`}>
        <div className="flex gap-2">
          <Link href="/leads/import" className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
            別のリストを取り込む
          </Link>
          <Link href={`/leads?biz=${job.businessId}`} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700">
            リード一覧へ
          </Link>
        </div>
      </PageHeader>
      <Flash msg={msg} />

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <BizBadge id={job.businessId} />
          <span className="text-3xl font-black tabular-nums text-emerald-700">{c.imported.toLocaleString()}件</span>
          <span className="text-sm text-slate-600">を登録しました（全{c.total.toLocaleString()}行）</span>
        </div>
        <ul className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
          <li>
            重複（既存リード）: <b className="tabular-nums">{c.dup_existing.toLocaleString()}</b>
          </li>
          <li>
            重複（ファイル内）: <b className="tabular-nums">{c.dup_file.toLocaleString()}</b>
          </li>
          <li>
            不備: <b className="tabular-nums">{c.invalid.toLocaleString()}</b>
          </li>
          <li>
            連絡先なし（除外）: <b className="tabular-nums">{c.no_contact.toLocaleString()}</b>
          </li>
          {c.warnings > 0 && (
            <li className="text-amber-700">
              一部の値を外して取り込んだ行: <b className="tabular-nums">{c.warnings.toLocaleString()}</b>
            </li>
          )}
          {c.drafts == null && job.options.autoStart && !job.undoneAt && c.imported > 0 && (
            <li className="text-slate-500">初回下書き: 作成中（件数が多いため裏で進めています。再読み込みで更新）</li>
          )}
          {c.drafts != null && (
            <li>
              作成した初回下書き: <b className="tabular-nums">{c.drafts.toLocaleString()}</b>
            </li>
          )}
        </ul>
        <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-600">
          {job.options.verified === "yes"
            ? "裏取り済みとして登録しました。検査・承認を経て、送信設定に従って配信されます。"
            : "未調査として登録しました。調査AIが公式サイトで実在・連絡先・優先度（A/B/C）を確認したものから順に配信対象になります。"}
          {!job.options.autoStart && " シーケンスは次の定期サイクルで開始します。"}
        </p>
        {rejected + c.warnings > 0 && (
          <a href={`/leads/import/jobs/${job.id}/rejected`} className="mt-4 inline-block text-sm font-bold text-brand-700 hover:underline">
            取り込まなかった行と理由をCSVで保存（{(rejected + c.warnings).toLocaleString()}行）
          </a>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">列の割り当て</h2>
        <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(job.mapping).map(([h, k]) => (
            <div key={h} className="flex gap-2">
              <dt className="truncate text-slate-500">{h}</dt>
              <dd className="font-semibold text-slate-800">→ {label(k)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-2xl border border-rose-100 bg-white p-6 shadow-sm">
        {job.undoneAt ? (
          <div className="text-sm text-slate-700">
            <p className="font-bold">この取り込みは取り消し済みです（{job.undoResult?.deleted ?? 0}件削除）。</p>
            {job.undoResult && job.undoResult.kept > 0 && (
              <>
                <p className="mt-2">接触済みのため残したリード（{job.undoResult.kept}件）:</p>
                <ul className="mt-1 list-inside list-disc text-xs text-slate-600">
                  {job.undoResult.keptReasons.slice(0, 50).map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : (
          <form action={undoImportAction} className="flex flex-wrap items-center gap-4">
            <input type="hidden" name="jobId" value={job.id} />
            <input type="hidden" name="back" value="job" />
            <button className="rounded-lg px-4 py-2 text-sm font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50">この取り込みを取り消す</button>
            <span className="text-xs text-slate-500">
              まだ接触していないリードだけを削除します。送信済み・アポ・架電・返信のあるリードは残して一覧で報告します。
            </span>
          </form>
        )}
      </section>
    </div>
  );
}
