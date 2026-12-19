/**
 * ログイン・セッションの試験（使い捨てDB・外部通信なし）。
 *   npm run test:auth
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-auth-"));
process.env.DATABASE_PATH = join(dir, "auth.db");
delete process.env.AUTH_SECRET;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASSWORD_HASH;
delete process.env.AUTH_DISABLED;

let passed = 0;
async function step(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

const hdr = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

async function main() {
  const edge = await import("../src/lib/auth-edge");
  const auth = await import("../src/lib/auth");
  console.log("認証の試験");

  await step("パスワード: scrypt でハッシュ化・照合（salt でハッシュは毎回違う・形式違いは false）", async () => {
    const h1 = await auth.hashPassword("correct horse battery");
    const h2 = await auth.hashPassword("correct horse battery");
    assert.match(h1, /^scrypt:16384:8:1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    assert.ok(!h1.includes("$"), ".env で展開される $ を含まない");
    assert.notEqual(h1, h2);
    assert.equal(await auth.verifyPassword("correct horse battery", h1), true);
    assert.equal(await auth.verifyPassword("correct horse batterY", h1), false);
    assert.equal(await auth.verifyPassword("x", "garbage"), false);
    assert.equal(await auth.verifyPassword("x", "scrypt:3:8:1:aaaa:bbbb"), false);
    assert.equal(await auth.verifyPassword("x", ""), false);
  });

  await step("初回: ユーザーが居なければ needsFirstUser、localhost 判定はトンネル経由を拒否", () => {
    assert.equal(auth.needsFirstUser(), true);
    assert.equal(auth.isLocalRequest(hdr({ host: "localhost:4322" })), true);
    assert.equal(auth.isLocalRequest(hdr({ host: "127.0.0.1:4322", "x-forwarded-for": "127.0.0.1" })), true);
    assert.equal(auth.isLocalRequest(hdr({ host: "sales.example.jp" })), false);
    assert.equal(auth.isLocalRequest(hdr({ host: "localhost:4322", "cf-connecting-ip": "203.0.113.5" })), false);
    assert.equal(auth.isLocalRequest(hdr({ host: "localhost:4322", "x-forwarded-for": "203.0.113.5" })), false);
    assert.equal(auth.isLocalRequest(hdr({ host: "localhost:4322", "x-forwarded-host": "abc.trycloudflare.com" })), false);
  });

  let admin!: Awaited<ReturnType<typeof auth.createUser>>;
  await step("ユーザー作成・照合（大文字小文字を区別しない・重複拒否・短いパスワード拒否）", async () => {
    admin = await auth.createUser("Owner", "very-secret-pass", "admin");
    assert.equal(auth.needsFirstUser(), false);
    await assert.rejects(auth.createUser("owner", "very-secret-pass", "member"), /すでに使われて/);
    await assert.rejects(auth.createUser("bob", "short", "member"), /10文字以上/);
    await assert.rejects(auth.createUser("a b", "very-secret-pass", "member"), /ユーザー名/);
    assert.equal((await auth.verifyCredentials("owner", "very-secret-pass"))?.id, admin.id);
    assert.equal(await auth.verifyCredentials("owner", "wrong-password!"), null);
    assert.equal(await auth.verifyCredentials("nobody", "very-secret-pass"), null);
  });

  await step("環境変数の管理者（ADMIN_USER + ADMIN_PASSWORD_HASH）", async () => {
    process.env.ADMIN_USER = "root";
    process.env.ADMIN_PASSWORD_HASH = await auth.hashPassword("env-admin-password");
    const u = await auth.verifyCredentials("ROOT", "env-admin-password");
    assert.equal(u?.fromEnv, true);
    assert.equal(u?.role, "admin");
    assert.equal(await auth.verifyCredentials("root", "nope-nope-nope"), null);
    await assert.rejects(auth.createUser("root", "very-secret-pass", "member"), /環境変数/);
    assert.equal(auth.listUsers()[0].fromEnv, true);
    // 環境変数から外したらその管理者のセッションは無効
    const s = await auth.createSession(u!);
    assert.ok(await auth.validateSession(s.cookie));
    delete process.env.ADMIN_USER;
    delete process.env.ADMIN_PASSWORD_HASH;
    assert.equal(await auth.validateSession(s.cookie), null);
  });

  await step("セッション: 作成 → 検証 → ログアウトで無効", async () => {
    const s = await auth.createSession(admin, { ip: "203.0.113.9" });
    const v = await auth.validateSession(s.cookie);
    assert.equal(v?.user.id, admin.id);
    assert.equal(v?.renewedCookie, null);
    await auth.destroySession(s.cookie);
    assert.equal(await auth.validateSession(s.cookie), null);
    // 署名は正しくても DB に無いトークンは無効（proxy の楽観チェックだけでは通らない）
    assert.ok(await edge.verifySessionCookie(s.cookie));
  });

  await step("セッション: 14日で期限切れ・1日以上たった利用で延長（スライディング）", async () => {
    const t0 = Math.floor(Date.now() / 1000);
    const s = await auth.createSession(admin, {}, t0);
    assert.equal(s.exp, t0 + 14 * 86400);
    const v = await auth.validateSession(s.cookie, t0 + 2 * 86400);
    assert.ok(v?.renewedCookie, "2日後の利用で延長される");
    assert.equal(v!.exp, t0 + 16 * 86400);
    // 古い Cookie は自身の期限（t0+14日）で切れるが、延長後の Cookie は 15日目でも有効
    assert.equal(await auth.validateSession(s.cookie, t0 + 15 * 86400), null);
    assert.ok(await auth.validateSession(v!.renewedCookie, t0 + 15 * 86400));
    assert.equal(await auth.validateSession(v!.renewedCookie, t0 + 17 * 86400), null);
  });

  await step("パスワード変更・ユーザー削除でそのユーザーのセッションは全部無効", async () => {
    const bob = await auth.createUser("bob", "bob-password-1", "member");
    const s1 = await auth.createSession(bob);
    const s2 = await auth.createSession(bob);
    await auth.setUserPassword(bob.id, "bob-password-2");
    assert.equal(await auth.validateSession(s1.cookie), null);
    assert.equal(await auth.validateSession(s2.cookie), null);
    assert.ok(await auth.verifyCredentials("bob", "bob-password-2"));
    const s3 = await auth.createSession(bob);
    auth.deleteUser(bob.id);
    assert.equal(await auth.validateSession(s3.cookie), null);
    assert.throws(() => auth.deleteUser(admin.id), /最後の管理者/);
  });

  await step("署名Cookie: 改ざん（token・期限・署名）・別の鍵・期限切れは拒否", async () => {
    const s = await auth.createSession(admin);
    const [tok, exp, sig] = s.cookie.split(".");
    assert.ok(await edge.verifySessionCookie(s.cookie));
    const flip = (x: string) => (x[0] === "A" ? "B" : "A") + x.slice(1);
    assert.equal(await edge.verifySessionCookie(`${flip(tok)}.${exp}.${sig}`), null);
    assert.equal(await edge.verifySessionCookie(`${tok}.${Number(exp) + 999999}.${sig}`), null);
    assert.equal(await edge.verifySessionCookie(`${tok}.${exp}.${flip(sig)}`), null);
    assert.equal(await edge.verifySessionCookie(`${tok}.${exp}`), null);
    assert.equal(await edge.verifySessionCookie(""), null);
    assert.equal(await edge.verifySessionCookie(undefined), null);
    assert.equal(await edge.verifySessionCookie(s.cookie, Number(exp) + 1), null);
    // 鍵ファイルは DB と同じフォルダに自動生成
    assert.ok(existsSync(join(dir, "auth-secret")));
    // 鍵を変えると全セッションが無効
    process.env.AUTH_SECRET = "x".repeat(40);
    edge.resetSecretCache();
    assert.equal(await edge.verifySessionCookie(s.cookie), null);
    assert.equal(await auth.validateSession(s.cookie), null);
    process.env.AUTH_SECRET = "short";
    edge.resetSecretCache();
    await assert.rejects(edge.verifySessionCookie(s.cookie), /32文字以上/);
    delete process.env.AUTH_SECRET;
    edge.resetSecretCache();
    assert.ok(await edge.verifySessionCookie(s.cookie), "ファイルの鍵に戻れば有効");
  });

  await step("試行制限: IP＋ユーザーごとに15分で10回、成功でリセット、時間がたてば解除", () => {
    const t = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 9; i++) auth.recordLoginFailure("198.51.100.1", "owner", t);
    assert.equal(auth.loginBlocked("198.51.100.1", "owner", t), false);
    auth.recordLoginFailure("198.51.100.1", "Owner", t);
    assert.equal(auth.loginBlocked("198.51.100.1", "owner", t), true);
    assert.equal(auth.loginBlocked("198.51.100.2", "owner", t), false, "別IPは止めない");
    assert.equal(auth.loginBlocked("198.51.100.1", "other", t), false, "別ユーザーは止めない");
    assert.equal(auth.loginBlocked("198.51.100.1", "owner", t + 15 * 60 + 1), false, "15分で解除");
    for (let i = 0; i < 10; i++) auth.recordLoginFailure("198.51.100.3", "owner", t);
    auth.clearLoginFailures("198.51.100.3", "owner");
    assert.equal(auth.loginBlocked("198.51.100.3", "owner", t), false);
    // ユーザー名単位の上限（IP を変えながらの総当たり）
    for (let i = 0; i < 50; i++) auth.recordLoginFailure(`192.0.2.${i}`, "target", t);
    assert.equal(auth.loginBlocked("192.0.2.200", "target", t), true);
    assert.equal(auth.clientIp(hdr({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
    assert.equal(auth.clientIp(hdr({ "cf-connecting-ip": "203.0.113.8", "x-forwarded-for": "1.1.1.1" })), "203.0.113.8");
  });

  await step("戻り先URL: サイト内の相対パスだけ", () => {
    const ok: [string, string][] = [
      ["/autopilot", "/autopilot"],
      ["/leads?stage=A#top", "/leads?stage=A#top"],
      ["/calls/session", "/calls/session"],
    ];
    for (const [i, o] of ok) assert.equal(edge.safeNextPath(i), o, i);
    const bad = ["//evil.example/x", "/\\evil.example", "https://evil.example/", "javascript:alert(1)", "autopilot", "", "/login", "/login?next=/x", "/\u0000x", "/%0d%0aSet-Cookie:x", "\\\\evil"];
    for (const b of bad) {
      const r = edge.safeNextPath(b, "FALLBACK");
      assert.ok(r === "FALLBACK" || (r.startsWith("/") && !r.startsWith("//") && !r.startsWith("/login")), `${JSON.stringify(b)} → ${r}`);
    }
    assert.equal(edge.safeNextPath("//evil.example/x", "F"), "F");
    assert.equal(edge.safeNextPath("https://evil.example/", "F"), "F");
    assert.equal(edge.safeNextPath(123, "F"), "F");
  });

  await step("公開パスの判定（予約・配信停止・LINE Webhook・静的ファイル・ログイン以外は要ログイン）", () => {
    const table: [string, boolean][] = [
      ["/book/abc.def", true],
      ["/book/abc/", true],
      ["/api/book/abc/ics", true],
      ["/api/unsubscribe/tok123", true],
      ["/api/line/webhook", true],
      ["/api/line/webhook/", true],
      ["/_next/static/chunks/main.js", true],
      ["/_next/image", true],
      ["/_next/image/x", true],
      ["/favicon.ico", true],
      ["/staff/manager-card.png", true],
      ["/login", true],
      ["/", false],
      ["/book", false],
      ["/booking", false],
      ["/bookx/abc", false],
      ["/autopilot", false],
      ["/autopilot/booking", false],
      ["/setup", false],
      ["/settings/users", false],
      ["/api/line", false],
      ["/api/line/webhookx", false],
      ["/api/line/webhook/extra", false],
      ["/api/leads-csv", false],
      ["/api/consult", false],
      ["/api/form-shot/1", false],
      ["/api/unsubscribe", false],
      ["/leads/import/upload", false],
      ["/tokoton871-office.html", false],
      ["/docs/chatgpt-character-brief.md", false],
      ["/book/../autopilot", false],
      ["/book/%2e%2e/autopilot", false],
      ["/book/x%2fy", false],
      ["/loginx", false],
      ["", false],
    ];
    for (const [p, pub] of table) assert.equal(edge.isPublicPath(p), pub, p);
  });

  await step("CSRF: 変更系リクエストの Origin 確認", () => {
    assert.equal(edge.sameOrigin(null, "localhost:4322", null), true);
    assert.equal(edge.sameOrigin("http://localhost:4322", "localhost:4322", null), true);
    assert.equal(edge.sameOrigin("https://evil.example", "localhost:4322", null), false);
    assert.equal(edge.sameOrigin("https://abc.trycloudflare.com", "localhost:4322", "abc.trycloudflare.com"), true);
    assert.equal(edge.sameOrigin("null", "localhost:4322", null), false);
  });

  await step("AUTH_DISABLED はテスト（Next.js の外・本番以外）でだけ有効", () => {
    process.env.AUTH_DISABLED = "1";
    assert.equal(auth.authBypassed(), true);
    process.env.NEXT_RUNTIME = "nodejs";
    assert.equal(auth.authBypassed(), false, "next dev / start の中では無視");
    delete process.env.NEXT_RUNTIME;
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    assert.equal(auth.authBypassed(), false);
    if (prev === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string>).NODE_ENV = prev;
    delete process.env.AUTH_DISABLED;
    assert.equal(auth.authBypassed(), false);
  });

  console.log(`\n${passed} 件すべて合格`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows で DB がロック中なら残す */
    }
  });
