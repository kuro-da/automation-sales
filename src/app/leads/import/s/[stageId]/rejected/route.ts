import { analyzeImport, ImportError, rejectedCsv, type Mapping } from "@/lib/auto/importer";

export const runtime = "nodejs";

/** プレビュー時点の「取り込まない行と理由」CSV（?biz=&skip=1&m=JSON配列） */
export async function GET(req: Request, ctx: { params: Promise<{ stageId: string }> }) {
  const { stageId } = await ctx.params;
  const q = new URL(req.url).searchParams;
  let mapping: Mapping = [];
  try {
    mapping = JSON.parse(q.get("m") ?? "[]");
  } catch {}
  try {
    const a = analyzeImport(stageId, { businessId: q.get("biz") ?? "", mapping, skipNoContact: q.get("skip") === "1" });
    const rows = a.rows.filter((r) => r.status !== "new" || r.warnings.length);
    return csvResponse(rejectedCsv(a.staged.headers, rows), a.staged.filename);
  } catch (e) {
    return new Response(e instanceof ImportError ? e.message : "作成できませんでした", { status: 400 });
  }
}

function csvResponse(csv: string, filename: string) {
  const base = filename.replace(/\.[^.]+$/, "");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="rejected.csv"; filename*=UTF-8''${encodeURIComponent(`${base}_取り込まない行.csv`)}`,
    },
  });
}
