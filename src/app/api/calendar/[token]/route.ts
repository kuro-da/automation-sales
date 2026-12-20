import type { NextRequest } from "next/server";
import { getBusiness } from "@/lib/businesses";
import { calendarFeed, checkCalendarToken } from "@/lib/auto/calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * アポの購読カレンダー（ICS）。/api/calendar/<token>.ics（?biz=事業IDで絞り込み）。
 * ログイン不要（Google カレンダー等のサーバーが読みに来るため）。URL のトークンが鍵。違えば 404。
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!checkCalendarToken(token)) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const biz = req.nextUrl.searchParams.get("biz") || undefined;
  if (biz && !getBusiness(biz)) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const body = calendarFeed({ businessId: biz });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="appointments${biz ? "-" + biz : ""}.ics"`,
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
