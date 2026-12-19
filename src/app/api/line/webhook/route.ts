/**
 * LINE Messaging API の Webhook（LINE Developers の「Webhook URL」に ${APP_URL}/api/line/webhook を登録）。
 * 署名を生ボディで検証 → イベントを保存（再送は webhookEventId で無視）→ すぐ 200 を返し、処理は after() で行う。
 * 処理しきれなかった物はオートパイロットのサイクル（processLineEvents）でも拾う。
 */
import { after } from "next/server";
import { processLineEvents, receiveLineWebhook } from "@/lib/auto/line";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const raw = await req.text();
  const r = receiveLineWebhook(raw, req.headers.get("x-line-signature"));
  if (r.status !== 200) return Response.json({ ok: false, message: r.message }, { status: r.status });
  if (r.stored > 0) {
    after(async () => {
      await processLineEvents({ limit: 50 });
    });
  }
  return Response.json({ ok: true });
}

export async function GET() {
  return Response.json({ ok: true, message: "LINE Webhook エンドポイントです（POST のみ）" });
}
