import { headers } from "next/headers";

/**
 * /setup は秘密情報（APIキー・パスワード）を書き込むので、このPC上のブラウザ（localhost）からだけ使える。
 * - SETUP_LOCKED=1 なら常に拒否（本番化した後に .env.local に書いて閉じる）
 * - Host が localhost / 127.0.0.1 / ::1 であること
 * - X-Forwarded-For（Next.js が接続元アドレスを入れる）がすべてループバックであること
 * - リバースプロキシ・トンネル経由（Forwarded / X-Real-IP / CF-Connecting-IP / 外部の X-Forwarded-Host）は拒否
 * 注意: ヘッダーしか見られないため、同じLAN内から細工したリクエストを完全には防げない。設定が済んだら SETUP_LOCKED=1 を推奨。
 */
export interface SetupAccess {
  allowed: boolean;
  reason: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function hostname(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.replace(/:\d+$/, "");
}

export function isLoopbackIp(ip: string): boolean {
  const a = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return a === "::1" || a === "localhost" || /^127\./.test(a) || /^::ffff:127\./.test(a);
}

export async function setupAccess(): Promise<SetupAccess> {
  if (process.env.SETUP_LOCKED === "1")
    return { allowed: false, reason: "SETUP_LOCKED=1 のため設定画面はロックされています。変更するには .env.local の SETUP_LOCKED を消してサーバーを再起動してください。" };
  const h = await headers();
  const host = h.get("host") ?? "";
  if (!LOOPBACK_HOSTS.has(hostname(host)))
    return { allowed: false, reason: `この画面はサーバーのPC上で http://localhost:${process.env.PORT || 4322}/setup を開いたときだけ使えます（現在のホスト: ${hostname(host) || "不明"}）。` };
  for (const k of ["forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"]) {
    if (h.get(k)) return { allowed: false, reason: "プロキシ／トンネル経由のアクセスでは設定画面を使えません。サーバーのPCで直接開いてください。" };
  }
  const fwdHost = h.get("x-forwarded-host");
  if (fwdHost && !LOOPBACK_HOSTS.has(hostname(fwdHost.split(",")[0])))
    return { allowed: false, reason: "プロキシ／トンネル経由のアクセスでは設定画面を使えません。" };
  const xff = h.get("x-forwarded-for");
  if (xff) {
    const ips = xff.split(",").map((x) => x.trim()).filter(Boolean);
    if (ips.some((ip) => !isLoopbackIp(ip))) return { allowed: false, reason: "このPC以外からのアクセスでは設定画面を使えません。" };
  }
  return { allowed: true, reason: "" };
}

/** server action の先頭で呼ぶ（ページ側の確認は action には効かないため） */
export async function assertSetupAllowed(): Promise<void> {
  const a = await setupAccess();
  if (!a.allowed) throw new Error(a.reason);
}
