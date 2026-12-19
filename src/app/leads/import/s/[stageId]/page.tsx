import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/badges";
import { BUSINESSES } from "@/lib/businesses";
import { autoMap, FIELDS, getStaged } from "@/lib/auto/importer";
import { previewImportAction } from "@/app/auto-actions/import-actions";
import { MappingForm } from "./MappingForm";

export const dynamic = "force-dynamic";

export default async function ImportPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ stageId: string }>;
  searchParams: Promise<{ biz?: string }>;
}) {
  const { stageId } = await params;
  const { biz } = await searchParams;
  const staged = getStaged(stageId);
  if (!staged) notFound();
  if (staged.jobId) redirect(`/leads/import/jobs/${staged.jobId}`);

  const businessId = BUSINESSES.some((b) => b.id === biz) ? biz! : BUSINESSES[0].id;
  const mapping = autoMap(staged.headers) as string[];
  const initial = await previewImportAction({ stageId, businessId, mapping, skipNoContact: true });
  const samples = staged.headers.map((_, i) =>
    staged.rows
      .slice(0, 3)
      .map((r) => r[i] ?? "")
      .filter(Boolean)
      .join(" / ")
      .slice(0, 60),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="取り込み内容の確認"
        desc={`「${staged.filename}」 ${staged.rows.length.toLocaleString()}行（${staged.encoding}）。取り込み先・オプション・列の割り当てを確認して「取り込む」を押してください。`}
      >
        <Link href="/leads/import" className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
          ← 別のファイルにする
        </Link>
      </PageHeader>
      <MappingForm
        stageId={stageId}
        filename={staged.filename}
        headers={staged.headers}
        samples={samples}
        initialMapping={mapping}
        initialBusinessId={businessId}
        initial={initial}
        fields={FIELDS}
        businesses={BUSINESSES.map((b) => ({ id: b.id, name: b.name }))}
      />
    </div>
  );
}
