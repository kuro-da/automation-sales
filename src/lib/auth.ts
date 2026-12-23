/**
 * ログイン・セッション・ユーザー管理（DB側）。Data Access Layer として server action / ページから使う。
 *
 * - ユーザー: 環境変数 ADMIN_USER + ADMIN_PASSWORD_HASH（管理者1名）と、DB の auth_users（/settings/users で管理）
 * - パスワード: scrypt（N=16384,r=8,p=1・64バイト）＋ランダムsalt。形式 `scrypt:N:r:p:salt:hash`（.env で $ 展開されないよう : 区切り）
 * - セッション: Cookie の乱数トークンの sha256 だけを auth_sessions に保存。14日・利用で延長（スライディング）
 * - 試行制限: IP＋ユーザー名ごとに 15分で10回失敗まで（ユーザー名単位でも 50回まで）
 *
 * proxy（src/proxy.ts）は Cookie の署名と期限だけを見る楽観チェック。ここの requireUser() が DB で本確認する。
 */
import { createHash, randomUUID, scrypt as scryptCb, timingSafeEqual, randomBytes } from "node:crypto";
import { cache } from "react";
import { getDb } from "@/lib/db";
import { SESSION_COOKIE, SESSION_TTL_SEC, newSessionToken, safeNextPath, signSessionCookie, verifySessionCookie } from "@/lib/auth-edge";

export type Role = "admin" | "member";
export interface AuthUser {
  id: string;
  username: string;
  role: Role;
  /** 環境変数 ADMIN_USER の管理者（画面からは変更できない） */
  fromEnv: boolean;
}

/* ------------------------------ パスワード ------------------------------ */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scrypt(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, keylen, { N, r, p, maxmem: 128 * N * r * 2 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length === 0) throw new Error("パスワードが空です。");
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${salt.toString("base64url")}:${key.toString("base64url")}`;
}

/** 形式が壊れている・一致しない場合は false（例外にしない）。比較は定数時間。 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^scrypt:(\d+):(\d+):(\d+):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(stored?.trim() ?? "");
  if (!m || typeof password !== "string") return false;
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(m[4], "base64url");
  const expected = Buffer.from(m[5], "base64url");
  if (expected.length < 16 || expected.length > 128) return false;
  const got = await scrypt(password, salt, N, r, p, expected.length);
  return timingSafeEqual(got, expected);
}

/** ユーザーが居ないときも同じだけ時間をかけるためのダミー */
let dummyHash: Promise<string> | null = null;

export const PASSWORD_MIN = 10;
export function passwordProblem(pw: string): string | null {
  if (pw.length < PASSWORD_MIN) return `パスワードは${PASSWORD_MIN}文字以上にしてください。`;
  if (pw.length > 200) return "パスワードが長すぎます（200文字まで）。";
  return null;
}
export function usernameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9._@-]{3,64}$/.test(name)) return "ユーザー名は半角英数字と . _ @ - の3〜64文字にしてください。";
  return null;
}

/* ------------------------------- テーブル ------------------------------- */

let ready = false;
function db() {
  const d = getDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id            TEXT PRIMARY KEY,
        username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL DEFAULT 'member',
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        last_login_at TEXT
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash  TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL,
        username    TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL,
        renewed_at  INTEGER NOT NULL,
        ip          TEXT,
        user_agent  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
      CREATE TABLE IF NOT EXISTS auth_login_failures (
        key TEXT NOT NULL,
        at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_auth_login_failures ON auth_login_failures(key, at);
    `);
    ready = true;
  }
  return d;
}

/* ------------------------------- ユーザー ------------------------------- */

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: string;
  created_at: string;
  last_login_at: string | null;
}

function envAdmin(): { username: string; hash: string } | null {
  const username = process.env.ADMIN_USER?.trim();
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (!username || !hash) return null;
  return { username, hash };
}

const envUser = (username: string): AuthUser => ({ id: `env:${username.toLowerCase()}`, username, role: "admin", fromEnv: true });
const rowUser = (r: UserRow): AuthUser => ({ id: r.id, username: r.username, role: r.role === "admin" ? "admin" : "member", fromEnv: false });

/** ログインできるユーザーが1人もいない（初回セットアップが必要） */
export function needsFirstUser(): boolean {
  if (envAdmin()) return false;
  return (db().prepare("SELECT COUNT(*) AS n FROM auth_users").get() as { n: number }).n === 0;
}

export interface UserListItem {
  id: string;
  username: string;
  role: Role;
  fromEnv: boolean;
  createdAt: string | null;
  lastLoginAt: string | null;
}

export function listUsers(): UserListItem[] {
  const out: UserListItem[] = [];
  const env = envAdmin();
  if (env) out.push({ ...envUser(env.username), createdAt: null, lastLoginAt: null });
  for (const r of db().prepare("SELECT * FROM auth_users ORDER BY created_at").all() as unknown as UserRow[]) {
    out.push({ ...rowUser(r), createdAt: r.created_at, lastLoginAt: r.last_login_at });
  }
  return out;
}

export async function createUser(username: string, password: string, role: Role): Promise<AuthUser> {
  const name = username.trim();
  const p1 = usernameProblem(name) ?? passwordProblem(password);
  if (p1) throw new Error(p1);
  const env = envAdmin();
  if (env && env.username.toLowerCase() === name.toLowerCase()) throw new Error("そのユーザー名は環境変数の管理者と同じです。");
  if (db().prepare("SELECT 1 FROM auth_users WHERE username = ?").get(name)) throw new Error("そのユーザー名はすでに使われています。");
  const now = new Date().toISOString();
  const id = randomUUID();
  db()
    .prepare("INSERT INTO auth_users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, name, await hashPassword(password), role === "admin" ? "admin" : "member", now, now);
  return { id, username: name, role, fromEnv: false };
}

/**
 * 「ログインなしで入る」用のユーザー（このPCから開いたときだけ。判定は呼び出し側の isLocalRequest）。
 * 環境変数の管理者、なければ最初に登録された管理者。管理者がいなければ null（その場合は quickStartUser の出番）。
 */
export function localAdminUser(): AuthUser | null {
  const env = envAdmin();
  if (env) return envUser(env.username);
  const row = db().prepare("SELECT * FROM auth_users WHERE role = 'admin' ORDER BY created_at LIMIT 1").get() as UserRow | undefined;
  return row ? rowUser(row) : null;
}

/** パスワード変更。そのユーザーの全セッションを無効にする */
export async function setUserPassword(userId: string, password: string): Promise<void> {
  const p = passwordProblem(password);
  if (p) throw new Error(p);
  const r = db().prepare("UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE id = ?").run(await hashPassword(password), new Date().toISOString(), userId);
  if (r.changes === 0) throw new Error("ユーザーが見つかりません（環境変数の管理者は .env.local で変更してください）。");
  revokeUserSessions(userId);
}

export function deleteUser(userId: string): void {
  const d = db();
  const target = d.prepare("SELECT role FROM auth_users WHERE id = ?").get(userId) as { role: string } | undefined;
  if (!target) throw new Error("ユーザーが見つかりません。");
  if (target.role === "admin" && !envAdmin()) {
    const admins = (d.prepare("SELECT COUNT(*) AS n FROM auth_users WHERE role = 'admin'").get() as { n: number }).n;
    if (admins <= 1) throw new Error("最後の管理者は削除できません。");
  }
  d.prepare("DELETE FROM auth_users WHERE id = ?").run(userId);
  revokeUserSessions(userId);
}

/** ユーザー名とパスワードの確認。どちらが違っても同じ null（時間もほぼ同じ） */
export async function verifyCredentials(username: string, password: string): Promise<AuthUser | null> {
  const name = (username ?? "").trim();
  const env = envAdmin();
  if (env && name && env.username.toLowerCase() === name.toLowerCase()) {
    return (await verifyPassword(password, env.hash)) ? envUser(env.username) : null;
  }
  const row = name ? (db().prepare("SELECT * FROM auth_users WHERE username = ?").get(name) as UserRow | undefined) : undefined;
  if (!row) {
    dummyHash ??= hashPassword("dummy-password-for-timing");
    await verifyPassword(password ?? "", await dummyHash);
    return null;
  }
  if (!(await verifyPassword(password, row.password_hash))) return null;
  db().prepare("UPDATE auth_users SET last_login_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
  return rowUser(row);
}

/** セッションに保存された user_id が今も有効か（削除済み・環境変数から外れた管理者は無効） */
function resolveUser(userId: string): AuthUser | null {
  if (userId === LOCAL_USER.id) return quickStartEnabled() ? LOCAL_USER : null;
  if (userId.startsWith("env:")) {
    const env = envAdmin();
    return env && `env:${env.username.toLowerCase()}` === userId ? envUser(env.username) : null;
  }
  const row = db().prepare("SELECT * FROM auth_users WHERE id = ?").get(userId) as UserRow | undefined;
  return row ? rowUser(row) : null;
}

/* ------------------------------- セッション ------------------------------- */

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowSec = () => Math.floor(Date.now() / 1000);
/** 最後の延長から1日以上たったら、期限を14日先へ延ばす */
const RENEW_AFTER_SEC = 24 * 60 * 60;

export async function createSession(user: AuthUser, meta: { ip?: string; userAgent?: string } = {}, now = nowSec()): Promise<{ token: string; cookie: string; exp: number }> {
  const token = newSessionToken();
  const exp = now + SESSION_TTL_SEC;
  const d = db();
  d.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
  d.prepare(
    "INSERT INTO auth_sessions (token_hash, user_id, username, created_at, expires_at, renewed_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(sha256(token), user.id, user.username, now, exp, now, meta.ip?.slice(0, 64) ?? null, meta.userAgent?.slice(0, 300) ?? null);
  return { token, exp, cookie: await signSessionCookie(token, exp) };
}

export interface ValidSession {
  user: AuthUser;
  /** 延長した場合は新しい Cookie 値（呼び出し側で Set-Cookie する） */
  renewedCookie: string | null;
  exp: number;
}

/** Cookie 値（署名付き）を DB で本確認。必要なら期限を延長する */
export async function validateSession(cookieValue: string | undefined | null, now = nowSec()): Promise<ValidSession | null> {
  const v = await verifySessionCookie(cookieValue, now);
  if (!v) return null;
  const d = db();
  const h = sha256(v.token);
  const row = d.prepare("SELECT user_id, expires_at, renewed_at FROM auth_sessions WHERE token_hash = ?").get(h) as
    | { user_id: string; expires_at: number; renewed_at: number }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    d.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(h);
    return null;
  }
  const user = resolveUser(row.user_id);
  if (!user) {
    d.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(h);
    return null;
  }
  if (now - row.renewed_at >= RENEW_AFTER_SEC) {
    const exp = now + SESSION_TTL_SEC;
    d.prepare("UPDATE auth_sessions SET expires_at = ?, renewed_at = ? WHERE token_hash = ?").run(exp, now, h);
    return { user, exp, renewedCookie: await signSessionCookie(v.token, exp) };
  }
  return { user, exp: Math.min(row.expires_at, v.exp), renewedCookie: null };
}

/** ログアウト（そのセッションだけ削除） */
export async function destroySession(cookieValue: string | undefined | null): Promise<void> {
  const token = cookieValue?.split(".")[0];
  if (token) db().prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(sha256(token));
}

export function revokeUserSessions(userId: string): void {
  db().prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(userId);
}

/* ------------------------------- 試行制限 ------------------------------- */

export const LOGIN_WINDOW_SEC = 15 * 60;
export const LOGIN_MAX_PER_IP_USER = 10;
export const LOGIN_MAX_PER_USER = 50;

const keyIpUser = (ip: string, username: string) => `iu:${ip}|${username.trim().toLowerCase()}`;
const keyUser = (username: string) => `u:${username.trim().toLowerCase()}`;

export function loginBlocked(ip: string, username: string, now = nowSec()): boolean {
  const d = db();
  const since = now - LOGIN_WINDOW_SEC;
  d.prepare("DELETE FROM auth_login_failures WHERE at <= ?").run(since);
  const count = (k: string) => (d.prepare("SELECT COUNT(*) AS n FROM auth_login_failures WHERE key = ? AND at > ?").get(k, since) as { n: number }).n;
  return count(keyIpUser(ip, username)) >= LOGIN_MAX_PER_IP_USER || count(keyUser(username)) >= LOGIN_MAX_PER_USER;
}

export function recordLoginFailure(ip: string, username: string, now = nowSec()): void {
  const ins = db().prepare("INSERT INTO auth_login_failures (key, at) VALUES (?, ?)");
  ins.run(keyIpUser(ip, username), now);
  ins.run(keyUser(username), now);
}

export function clearLoginFailures(ip: string, username: string): void {
  db().prepare("DELETE FROM auth_login_failures WHERE key = ?").run(keyIpUser(ip, username));
}

/* --------------------------- リクエスト情報 --------------------------- */

type HeaderBag = { get(name: string): string | null };

/** 接続元IP（トンネル／プロキシのヘッダーを優先） */
export function clientIp(h: HeaderBag): string {
  const v = h.get("cf-connecting-ip") || h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] || "";
  return v.trim().slice(0, 64) || "unknown";
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
function hostOnly(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.replace(/:\d+$/, "");
}
function isLoopbackIp(ip: string): boolean {
  const a = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return a === "::1" || a === "localhost" || /^127\./.test(a) || /^::ffff:127\./.test(a);
}

/**
 * このPC（localhost）から直接開いているか。src/app/setup/guard.ts と同じ判定（SETUP_LOCKED は見ない）。
 * 最初の管理者の作成はこれが true のときだけ許す。
 */
const LOCAL_USER: AuthUser = { id: "local:quick-start", username: "このPC", role: "admin", fromEnv: true };

function quickStartEnabled() {
  return process.env.LOCAL_QUICK_START === "1" && process.env.STAFF_CLOUD !== "1"
    && process.env.CLOUD_PREVIEW !== "1" && process.env.DEMO_MODE !== "1"
    && process.env.APP_URL === "http://127.0.0.1:4322" && needsFirstUser();
}

export function quickStartUser(h: HeaderBag): AuthUser | null {
  const host = h.get("host");
  return (host === "127.0.0.1:4322" || host === "localhost:4322") && isLocalRequest(h)
    && quickStartEnabled() ? LOCAL_USER : null;
}

export function isLocalRequest(h: HeaderBag): boolean {
  if (!LOOPBACK_HOSTS.has(hostOnly(h.get("host") ?? ""))) return false;
  for (const k of ["forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"]) if (h.get(k)) return false;
  const fwdHost = h.get("x-forwarded-host");
  if (fwdHost && !LOOPBACK_HOSTS.has(hostOnly(fwdHost.split(",")[0]))) return false;
  const xff = h.get("x-forwarded-for");
  if (xff && xff.split(",").map((x) => x.trim()).filter(Boolean).some((ip) => !isLoopbackIp(ip))) return false;
  return true;
}

/** HTTPS 経由か（Secure 属性を付けるか） */
export function isHttps(h: HeaderBag): boolean {
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  return (h.get("origin") ?? "").startsWith("https://") || ((process.env.APP_URL ?? "").startsWith("https://") && !LOOPBACK_HOSTS.has(hostOnly(h.get("host") ?? "")));
}

/* ------------------------ Next.js 用ヘルパー（DAL） ------------------------ */

/**
 * テスト用の抜け道: AUTH_DISABLED=1 は「Next.js の外（tsx のテスト）」かつ NODE_ENV!=="production" のときだけ有効。
 * `next dev` / `next start` の中（NEXT_RUNTIME が入る）では無視するので、.env.local に書いても認証は外れない。
 */
export function authBypassed(): boolean {
  return process.env.AUTH_DISABLED === "1" && process.env.NODE_ENV !== "production" && !process.env.NEXT_RUNTIME;
}
const BYPASS_USER: AuthUser = { id: "test:bypass", username: "test", role: "admin", fromEnv: false };

export function cookieOptions(secure: boolean, exp: number) {
  return { httpOnly: true, secure: secure || process.env.STAFF_CLOUD === "1", sameSite: "lax" as const, path: "/", expires: new Date(exp * 1000) };
}

/** 今のリクエストのログインユーザー（未ログインは null）。1回の描画・actionの中ではキャッシュ */
export const currentUser = cache(async (): Promise<AuthUser | null> => {
  if (authBypassed()) return BYPASS_USER;
  const { cookies, headers } = await import("next/headers");
  const jar = await cookies();
  const s = await validateSession(jar.get(SESSION_COOKIE)?.value);
  if (!s) return null;
  if (s.user.id === LOCAL_USER.id && !quickStartUser(await headers())) return null;
  if (s.renewedCookie) {
    try {
      // server action / route handler では書ける。Server Component の描画中は書けない（次の action で延長される）
      jar.set(SESSION_COOKIE, s.renewedCookie, cookieOptions(isHttps(await headers()), s.exp));
    } catch {
      /* 描画中は無視 */
    }
  }
  return s.user;
});

async function loginRedirect(): Promise<never> {
  const { headers } = await import("next/headers");
  const { redirect } = await import("next/navigation");
  const h = await headers();
  let next = "";
  try {
    const ref = h.get("referer");
    if (ref) {
      const u = new URL(ref);
      next = safeNextPath(u.pathname + u.search, "");
    }
  } catch {
    /* ignore */
  }
  return redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
}

/** server action・ページの先頭で呼ぶ。未ログインなら /login へ */
export async function requireUser(): Promise<AuthUser> {
  const u = await currentUser();
  if (!u) return loginRedirect();
  return u;
}

/** 管理者だけ（ユーザー管理など） */
export async function requireAdmin(): Promise<AuthUser> {
  const u = await requireUser();
  if (u.role !== "admin") throw new Error("この操作は管理者だけができます。");
  return u;
}
