import type { NextRequest } from "next/server";
import { buildIcs, loadContext } from "@/lib/auto/booking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 予約済みの日時を .ics（カレンダー登録用）で返す。トークンで本人確認。 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const c = loadContext(token);
  if (!c.ok) return new Response("リンクが無効か、有効期限が切れています。", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const appt = c.ctx.current;
  if (!appt?.scheduledAt) return new Response("予約が見つかりません。", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const ics = buildIcs({
    uid: appt.id,
    title: `${c.ctx.business.cta}｜${c.ctx.business.sender}`,
    at: appt.scheduledAt.slice(0, 16),
    minutes: c.ctx.rules.slotMinutes,
    description: appt.notes,
  });
  return new Response(ics, {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="booking.ics"', "Cache-Control": "no-store" },
  });
}
