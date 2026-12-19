/**
 * 配信停止（メールの List-Unsubscribe / 本文のリンク）。
 * GET は確認ページ（メールソフトやセキュリティ製品の事前アクセスで停止しないように）、
 * POST で停止（RFC 8058 のワンクリック: 本文 "List-Unsubscribe=One-Click" もこちら）。
 */
import { getLead, setUnsubscribed } from "@/lib/crm";
import { verifyUnsubToken } from "@/lib/auto/mailboxes";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:48px 16px}main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px}h1{font-size:20px;margin:0 0 12px}p{line-height:1.7;font-size:14px;color:#334155}button{margin-top:12px;background:#0f172a;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-size:14px;font-weight:700;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

async function leadFrom(params: Promise<{ token: string }>) {
  const { token } = await params;
  const id = verifyUnsubToken(decodeURIComponent(token));
  return id ? getLead(id) : undefined;
}

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const lead = await leadFrom(params);
  if (!lead) return page("リンクが無効です", "<p>このリンクは無効か、期限切れです。お手数ですが、受け取ったメールに「配信停止」とご返信ください。</p>", 404);
  if (lead.unsubscribed) return page("配信停止済みです", "<p>このアドレスへのご案内はすでに停止しています。</p>");
  return page(
    "配信停止の確認",
    `<p>${esc(lead.company)} 様宛の今後のご案内メールを停止します。よろしければ下のボタンを押してください。</p><form method="post"><button type="submit">配信を停止する</button></form>`,
  );
}

export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const lead = await leadFrom(params);
  if (!lead) return page("リンクが無効です", "<p>このリンクは無効か、期限切れです。お手数ですが、受け取ったメールに「配信停止」とご返信ください。</p>", 404);
  if (!lead.unsubscribed) setUnsubscribed(lead.id, true);
  return page("配信を停止しました", "<p>今後、このアドレスへご案内をお送りすることはありません。ご迷惑をおかけしました。</p>");
}
