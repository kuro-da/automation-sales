import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { searchLeadOptions } from "@/lib/crm";

export const runtime = "nodejs";

/** リード選択（LeadPicker）用の検索。成約・完了（Stage done）は除く。最大20件。 */
export async function GET(req: NextRequest) {
  if (!(await currentUser())) return Response.json({ error: "ログインが必要です。" }, { status: 401 });
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
  const sp = req.nextUrl.searchParams;
  const biz = sp.get("biz") || undefined;
  const line = sp.get("line"); // "linked" | "unlinked"
  const lineLinked = line === "linked" ? true : line === "unlinked" ? false : undefined;
  return Response.json({ leads: searchLeadOptions(q, { limit: 20, businessId: biz, lineLinked }) }, { headers: { "Cache-Control": "no-store" } });
}
