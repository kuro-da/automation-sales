import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { getBusiness } from "@/lib/businesses";
import { appointmentsCsv, appointmentsXlsx, listForExport } from "@/lib/auto/calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** アポの書き出し（ログイン必須）。?format=csv|xlsx&from=YYYY-MM-DD&to=YYYY-MM-DD&biz=事業ID */
export async function GET(req: NextRequest) {
  if (!(await currentUser())) return Response.json({ error: "ログインが必要です。" }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const format = sp.get("format") === "xlsx" ? "xlsx" : "csv";
  const biz = sp.get("biz") || undefined;
  if (biz && !getBusiness(biz)) return Response.json({ error: "事業が見つかりません。" }, { status: 400 });
  const from = isDate(sp.get("from"));
  const to = isDate(sp.get("to"));
  const rows = listForExport({ from, to, businessId: biz });
  const name = ["appointments", biz, from, to].filter(Boolean).join("_");
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (format === "xlsx") {
    const buf = await appointmentsXlsx(rows);
    return new Response(buf as unknown as BodyInit, {
      headers: {
        ...headers,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}.xlsx"`,
      },
    });
  }
  return new Response(appointmentsCsv(rows), {
    headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` },
  });
}
