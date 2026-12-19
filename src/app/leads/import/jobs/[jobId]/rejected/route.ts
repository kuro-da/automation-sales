import { jobRejectedCsv } from "@/lib/auto/importer";

export const runtime = "nodejs";

/** 取り込み後の「取り込まなかった行と理由」CSV（Excel用に BOM 付き UTF-8） */
export async function GET(_req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await ctx.params;
  const r = jobRejectedCsv(jobId);
  if (!r) return new Response("not found", { status: 404 });
  const base = r.filename.replace(/\.[^.]+$/, "");
  return new Response(r.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="rejected.csv"; filename*=UTF-8''${encodeURIComponent(`${base}_取り込まなかった行.csv`)}`,
    },
  });
}
