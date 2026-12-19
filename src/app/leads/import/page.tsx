import Link from "next/link";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { listImportJobs } from "@/lib/auto/importer";
import { undoImportAction } from "@/app/auto-actions/import-actions";
import { UploadForm } from "./UploadForm";

export const dynamic = "force-dynamic";

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const jobs = listImportJobs(30);

  return (
    <div className="space-y-6">
      <PageHeader
        title="リスト一括取り込み"
        desc="手持ちのリスト・購入リスト（CSV / Excel）をまとめてリード登録します。列は自動で割り当て、重複や不備は取り込み前に確認できます。裏取りしていないリストは調査AIが公式サイトを確認してから送信します。"
      >
        <Link href="/leads" className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">← リード一覧</Link>
      </PageHeader>
      <Flash msg={msg} />

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-1 text-sm font-bold text-slate-800">1. ファイルを選ぶ</h2>
        <p className="mb-4 text-xs text-slate-500">1行目を見出し（会社名・電話・メール・URL・住所など）にしてください。次の画面で列の割り当てと取り込み先の事業を確認できます。</p>
        <UploadForm />
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <h2 className="border-b border-slate-100 px-5 py-3 text-sm font-bold text-slate-800">取り込み履歴</h2>
        {jobs.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">まだ取り込みはありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-[11px] font-bold text-slate-500">
                <tr>
                  <th className="px-5 py-2">日時</th>
                  <th className="px-3 py-2">事業</th>
                  <th className="px-3 py-2">ファイル</th>
                  <th className="px-3 py-2 text-right">登録</th>
                  <th className="px-3 py-2 text-right">重複</th>
                  <th className="px-3 py-2 text-right">不備・除外</th>
                  <th className="px-5 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="whitespace-nowrap px-5 py-2 text-slate-600">{fmt(j.createdAt)}</td>
                    <td className="px-3 py-2"><BizBadge id={j.businessId} /></td>
                    <td className="max-w-[16rem] truncate px-3 py-2">
                      <Link href={`/leads/import/jobs/${j.id}`} className="font-semibold text-slate-900 hover:text-brand-700">{j.filename}</Link>
                      {j.options.verified === "yes" && <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">裏取り済み扱い</span>}
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{j.counts.imported.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">{(j.counts.dup_existing + j.counts.dup_file).toLocaleString()}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">{(j.counts.invalid + j.counts.no_contact).toLocaleString()}</td>
                    <td className="whitespace-nowrap px-5 py-2 text-right">
                      {j.undoneAt ? (
                        <span className="text-xs text-slate-500">取り消し済み（{j.undoResult?.deleted ?? 0}件削除{j.undoResult?.kept ? `・${j.undoResult.kept}件残す` : ""}）</span>
                      ) : (
                        <form action={undoImportAction}>
                          <input type="hidden" name="jobId" value={j.id} />
                          <button className="rounded-md px-2 py-1 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50">この取り込みを取り消す</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-2 text-[11px] text-slate-500">取り消しでは、まだ接触していないリードだけを削除します（送信済み・アポ・架電・返信のあるリードは残します）。</p>
      </section>
    </div>
  );
}
