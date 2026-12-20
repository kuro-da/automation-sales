/**
 * 注文の受け口（注文サイト・フォームから Zapier / Make 等で POST）。
 *   POST ${APP_URL}/api/orders/webhook
 *   ヘッダ: x-order-secret: <ORDER_WEBHOOK_SECRET>（または Authorization: Bearer <同じ値>）
 *   本文(JSON): { orderId, ref?, email?, phone?, company?, amount?, businessId? }
 * リードは ref（注文リンクの ?ref=）→ メール → 電話 の順で特定。orderId が同じ再送は二重計上しない。
 */
import { receiveOrderWebhook } from "@/lib/auto/orders";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const secret = req.headers.get("x-order-secret") ?? (/^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "") : null);
  const raw = (await req.text()).slice(0, 100_000);
  const r = receiveOrderWebhook(secret, raw);
  return Response.json(r.body, { status: r.status, headers: { "cache-control": "no-store" } });
}

export async function GET() {
  return Response.json({ ok: true, message: "注文 Webhook エンドポイントです（POST のみ）" });
}
