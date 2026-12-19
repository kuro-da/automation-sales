#!/usr/bin/env node
/**
 * デモ環境の起動（架空データ・外部送信なし）。
 *
 *   npm run demo                … デモDBが無ければ作ってから http://localhost:4323 で起動
 *   npm run demo -- --reseed    … デモDBを作り直してから起動（「今日」までの30日分に更新）
 *   npm run demo -- --port 4330 … ポートを変える
 *
 * しくみ:
 *  - DB は data/demo/demo.db（DATABASE_PATH で指定）。本番の data/portal.db には触れない。
 *  - Next.js 16 は同じフォルダで `next dev` を2つ動かせない（.next/dev のロック）。そこで
 *    リポジトリの外（%LOCALAPPDATA%\automation-sales-demo）に src・public・設定ファイルを毎回コピーし、
 *    node_modules はジャンクション（リンク）で共有して、そこで `next dev --webpack` を動かす。
 *    → :4322 の開発サーバーの .next・tsconfig.json・next-env.d.ts には一切書き込まない。
 *  - コピー先には .env.local を置かないので、本番の鍵（SMTP・APIキー・LINE など）は読み込まれない。
 *    さらに送信系は環境変数で明示的に無効化する（MAIL_MODE/FORM_MODE/LINE_MODE=dry・鍵は空・
 *    AUTOPILOT_DISABLED=1・REMINDERS_ENABLED=0・SETUP_LOCKED=1）。
 *  - コード変更はホットリロードされない（起動時点のコピー）。最新にするには再起動する。
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DB = join(ROOT, "data", "demo", "demo.db");
const APP = process.env.DEMO_APP_DIR?.trim() || join(process.env.LOCALAPPDATA || tmpdir(), "automation-sales-demo");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fb) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fb;
};
const PORT = Number(opt("--port", process.env.DEMO_PORT || "4323"));
if (!Number.isInteger(PORT) || PORT < 1024 || PORT === 4322) {
  console.error(`ポート ${PORT} は使えません（4322 は通常の開発サーバー用）。`);
  process.exit(1);
}

/* ------------------------------- 1) デモDB ------------------------------- */

if (flag("--reseed") || !existsSync(DB)) {
  console.log(existsSync(DB) ? "デモDBを作り直します…" : "デモDBがまだ無いので作成します（1分ほど）…");
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const r = spawnSync(process.execPath, [tsx, join(ROOT, "scripts", "demo", "seed.ts"), "--db", DB], { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) {
    console.error("デモDBの作成に失敗しました。");
    process.exit(r.status ?? 1);
  }
}

/* --------------------------- 2) 実行用のコピー --------------------------- */

if (resolve(APP).toLowerCase().startsWith(ROOT.toLowerCase())) {
  console.error(`DEMO_APP_DIR はリポジトリの外にしてください（${APP}）。`);
  process.exit(1);
}
mkdirSync(APP, { recursive: true });
for (const dir of ["src", "public"]) {
  rmSync(join(APP, dir), { recursive: true, force: true });
  if (existsSync(join(ROOT, dir))) cpSync(join(ROOT, dir), join(APP, dir), { recursive: true });
}
for (const f of ["package.json", "next.config.ts", "tsconfig.json", "postcss.config.mjs", "tailwind.config.ts", ".env.example"]) {
  if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(APP, f));
}
// 念のため: コピー先に本番の .env* があれば消す（Next.js が読み込まないように）
for (const f of [".env", ".env.local", ".env.development", ".env.development.local"]) rmSync(join(APP, f), { force: true });
const nm = join(APP, "node_modules");
let linked = false;
try {
  linked = lstatSync(nm).isSymbolicLink() || existsSync(join(nm, "next", "package.json"));
} catch {
  linked = false;
}
if (!linked) {
  rmSync(nm, { recursive: true, force: true });
  symlinkSync(join(ROOT, "node_modules"), nm, "junction");
}

/* ------------------------------- 3) 起動 ------------------------------- */

const blank = [
  "ANTHROPIC_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "MAIL_ACCOUNTS", "MAIL_TEST_TO",
  "IMAP_HOST", "IMAP_USER", "IMAP_PASS", "LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET",
  "REPORT_TO", "BOOKING_NOTIFY_TO", "BOOKING_SECRET", "UNSUB_SECRET",
];
const env = { ...process.env };
for (const k of blank) env[k] = "";
Object.assign(env, {
  DATABASE_PATH: DB,
  AUTOPILOT_DISABLED: "1",
  REMINDERS_ENABLED: "0",
  MAIL_MODE: "dry",
  FORM_MODE: "dry",
  LINE_MODE: "dry",
  SETUP_LOCKED: "1",
  APP_URL: `http://localhost:${PORT}`,
  FORM_SHOT_DIR: join(ROOT, "data", "demo", "form-shots"),
  DEMO_MODE: "1",
  NEXT_TELEMETRY_DISABLED: "1",
});

console.log(`\nデモ環境（架空データ・送信なし）を起動します: http://localhost:${PORT}/autopilot`);
console.log(`  DB: ${DB}`);
console.log(`  実行フォルダ: ${APP}`);
console.log("  ログイン（ログイン画面が出たら）: demo / demo-password-4323\n");

const next = join(ROOT, "node_modules", "next", "dist", "bin", "next");
const child = spawn(process.execPath, [next, "dev", "--webpack", "-p", String(PORT)], { cwd: APP, env, stdio: "inherit" });
const stop = () => {
  if (!child.killed) child.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => process.exit(code ?? 0));
