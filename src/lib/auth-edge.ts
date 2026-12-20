/**
 * 認証のうち「DBを使わない」部分。proxy（src/proxy.ts）と server の両方から読む。
 * - 公開パスの判定 isPublicPath()
 * - ログイン後の戻り先の検証 safeNextPath()
 * - セッションCookieの署名・検証（Web Crypto の HMAC-SHA256）
 *
 * Cookie の値は `<token>.<exp>.<sig>`:
 *   token = 32バイト乱数（base64url）。DB には sha256(token) だけを保存する（src/lib/auth.ts）
 *   exp   = Cookie の有効期限（UNIX秒）。署名に含まれるので書き換え不可
 *   sig   = HMAC-SHA256(AUTH_SECRET, "v1." + token + "." + exp)（base64url）
 * proxy は署名と期限だけを見る「楽観チェック」。DBのセッション（ログアウト・失効・ユーザー削除）は
 * server action / ページの requireUser() 側で毎回確認する（Next.js 16 の Authentication ガイドの推奨構成）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

export const SESSION_COOKIE = "as_session";
export const SESSION_TTL_SEC = 14 * 24 * 60 * 60;

/* ------------------------------ 公開パス ------------------------------ */

/** 完全一致で公開 */
const PUBLIC_EXACT = new Set(["/login", "/api/line/webhook", "/api/orders/webhook", "/api/health"]); // health は状態のみ（秘密・パスなし）
/** この下（セグメント単位）を公開 */
const PUBLIC_PREFIX = ["/book/", "/go/", "/api/book/", "/api/unsubscribe/", "/api/calendar/", "/_next/", "/staff/", "/login/"];

/** ログインなしで開けるパスか。末尾スラッシュは無視。`/bookx` のような前方一致の取り違えはしない。 */
export function isPublicPath(pathname: string): boolean {
  if (!pathname.startsWith("/")) return false;
  // 正規化されていない（.. / エンコードされた区切り）パスは公開扱いにしない
  if (/(^|\/)\.\.?(\/|$)/.test(pathname) || /%2f|%5c|%2e/i.test(pathname) || pathname.includes("\\")) return false;
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (PUBLIC_EXACT.has(p)) return true;
  if (/^\/favicon[^/]*$/.test(p)) return true;
  return PUBLIC_PREFIX.some((pre) => (p + "/").startsWith(pre) && p.length >= pre.length);
}

/* ----------------------------- 戻り先URL ----------------------------- */

/** ?next= の値を検証。サイト内の相対パスだけ通し、それ以外は fallback。 */
export function safeNextPath(raw: unknown, fallback = "/autopilot"): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(s)) return fallback;
  let u: URL;
  try {
    u = new URL(s, "http://internal.invalid");
  } catch {
    return fallback;
  }
  if (u.origin !== "http://internal.invalid") return fallback;
  if (u.pathname === "/login" || u.pathname.startsWith("/login/")) return fallback;
  return u.pathname + u.search + u.hash;
}

/* ------------------------------- 署名鍵 ------------------------------- */

let cachedSecret: string | null = null;

/** DB ファイルと同じフォルダ（既定 ./data）。秘密鍵ファイルもここに置く */
export function dataDir(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  return configured && isAbsolute(configured) ? dirname(configured) : join(process.cwd(), "data");
}

/**
 * AUTH_SECRET（32文字以上）。未設定なら <dataDir>/auth-secret を初回に自動生成して使う。
 * 変更（ファイル削除）すると全員ログアウトになる。
 */
export function authSecret(): string {
  const env = process.env.AUTH_SECRET?.trim();
  if (env) {
    if (env.length < 32) throw new Error("AUTH_SECRET は32文字以上にしてください。");
    return env;
  }
  if (cachedSecret) return cachedSecret;
  const file = join(dataDir(), "auth-secret");
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    try {
      writeFileSync(file, b64url(bytes), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  const s = readFileSync(file, "utf8").trim();
  if (s.length < 32) throw new Error(`認証用の秘密鍵ファイルが壊れています: ${file}`);
  cachedSecret = s;
  return s;
}

/** テスト用: 鍵キャッシュを捨てる */
export function resetSecretCache(): void {
  cachedSecret = null;
  keyCache = null;
}

/* ------------------------------ 署名Cookie ------------------------------ */

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

let keyCache: { secret: string; key: CryptoKey } | null = null;

async function hmacKey(): Promise<CryptoKey> {
  const secret = authSecret();
  if (keyCache?.secret === secret) return keyCache.key;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  keyCache = { secret, key };
  return key;
}

const payload = (token: string, exp: number) => new TextEncoder().encode(`v1.${token}.${exp}`);

/** Cookie の値を作る（token は base64url の乱数） */
export async function signSessionCookie(token: string, exp: number): Promise<string> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("invalid token");
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), payload(token, exp)));
  return `${token}.${exp}.${b64url(sig)}`;
}

/** 署名と期限を検証して token を返す。改ざん・期限切れ・形式違いは null */
export async function verifySessionCookie(value: string | undefined | null, nowSec = Math.floor(Date.now() / 1000)): Promise<{ token: string; exp: number } | null> {
  if (!value || value.length > 300) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [token, expStr, sigStr] = parts;
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token) || !/^\d{1,12}$/.test(expStr)) return null;
  const exp = Number(expStr);
  if (exp <= nowSec) return null;
  const sig = fromB64url(sigStr);
  if (!sig || sig.length !== 32) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(), sig, payload(token, exp));
  return ok ? { token, exp } : null;
}

/** 乱数トークン（32バイト・base64url） */
export function newSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

/* ------------------------------ CSRF ------------------------------ */

/**
 * 変更系リクエストの Origin がこのサイトか。Origin が無い（古いクライアント・curl）は true。
 * トンネル経由では X-Forwarded-Host を優先（Next.js の Server Actions と同じ考え方）。
 */
export function sameOrigin(origin: string | null, host: string | null, forwardedHost: string | null): boolean {
  if (!origin) return true;
  if (origin === "null") return false;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  const expected = (forwardedHost?.split(",")[0].trim() || host || "").toLowerCase();
  return !!expected && o.host.toLowerCase() === expected;
}
