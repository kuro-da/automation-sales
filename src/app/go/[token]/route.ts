/**
 * 注文・価格表の計測リンク（文面の /go/<token>）。署名を確かめてクリックを記録し、事業の注文サイト／価格表へ 302。
 * 行き先は /autopilot/settings の「注文URL」「価格表URL」。utm_source / utm_campaign / ref を付ける（既にあれば上書きしない）。
 */
import { recordClick } from "@/lib/auto/orders";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, text: string, status: number) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:48px 16px}main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px}h1{font-size:20px;margin:0 0 12px}p{line-height:1.7;font-size:14px;color:#334155}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = recordClick(decodeURIComponent(token), { ua: req.headers.get("user-agent") ?? "" });
  if (!r.ok) {
    return r.reason === "no_url"
      ? page("ただいま準備中です", "ご案内ページを準備しております。お手数ですが、受け取ったメールにご返信いただければ担当よりご案内いたします。", 404)
      : page("リンクが無効です", "このリンクは無効です。お手数ですが、受け取ったメールにご返信ください。", 404);
  }
  return new Response(null, { status: 302, headers: { location: r.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
