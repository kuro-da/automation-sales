/**
 * 本番起動: ビルドが古ければ作り直してから `next start` する。
 *   npm run start:prod            （PORT 既定 4322、HOST を指定すると待ち受けアドレスを限定）
 *   npm run start:prod -- --build （必ずビルドし直す）
 *   npm run start:prod -- --check （ビルドが古いかどうかだけ表示して終了。0=最新 / 2=要ビルド）
 *   --log-dir logs                 （出力を logs/server-YYYYMMDD.log にも書く。日付が変わると新しいファイル。14日より古いログは削除）
 * 「古い」= .next/BUILD_ID より新しいソース（src/ public/ package.json 等）がある、またはビルドが無い。
 * ビルドに失敗しても前回のビルドが残っていればそれで起動する（止まるより古い版で動く方を優先）。
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");
const buildId = join(root, ".next", "BUILD_ID");
const args = process.argv.slice(2);
const LOG_KEEP_DAYS = 14;
const logDirArg = args.indexOf("--log-dir");
const logDir = logDirArg >= 0 && args[logDirArg + 1] ? resolve(root, args[logDirArg + 1]) : null;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
let lastPrune = "";

/** 古いログ（server-YYYYMMDD.log が LOG_KEEP_DAYS 日より前）を消す */
function pruneLogs() {
  if (!logDir) return;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - LOG_KEEP_DAYS);
  const limit = ymd(cutoff);
  for (const name of readdirSync(logDir)) {
    const m = /^server-(\d{8})\.log$/.exec(name);
    if (m && m[1] < limit) rmSync(join(logDir, name), { force: true });
  }
}

/** 日付ごとのファイルに追記（日付が変わったら自動で次のファイルへ） */
function writeLog(text) {
  if (!logDir) return;
  const today = ymd(new Date());
  try {
    if (today !== lastPrune) {
      lastPrune = today;
      pruneLogs();
    }
    appendFileSync(join(logDir, `server-${today}.log`), text);
  } catch {}
}

if (logDir) {
  mkdirSync(logDir, { recursive: true });
  if (!existsSync(join(logDir, ".gitignore"))) writeFileSync(join(logDir, ".gitignore"), "*\n");
  writeFileSync(join(logDir, "server.pid"), String(process.pid));
}

const log = (m) => {
  const line = `[start-prod ${new Date().toLocaleString("ja-JP")}] ${m}\n`;
  process.stdout.write(line);
  writeLog(line);
};

/** 子プロセスの出力を画面とログファイルの両方へ（行頭に時刻を付ける） */
function pipeOutput(stream, out) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    out.write(chunk);
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    if (lines.length) {
      const ts = new Date().toLocaleString("ja-JP");
      writeLog(lines.map((l) => `${ts} ${l}\n`).join(""));
    }
  });
  stream.on("end", () => {
    if (buf) writeLog(`${new Date().toLocaleString("ja-JP")} ${buf}\n`);
  });
}

const WATCH = ["src", "public", "package.json", "package-lock.json", "next.config.ts", "next.config.mjs", "next.config.js", "tsconfig.json", "tailwind.config.ts", "postcss.config.mjs"];

function newestMtime(p) {
  let st;
  try {
    st = statSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.mtimeMs;
  let max = st.mtimeMs;
  for (const name of readdirSync(p)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    max = Math.max(max, newestMtime(join(p, name)));
  }
  return max;
}

export function buildIsStale() {
  if (!existsSync(buildId)) return { stale: true, reason: "ビルドがありません" };
  const built = statSync(buildId).mtimeMs;
  for (const w of WATCH) {
    const m = newestMtime(join(root, w));
    if (m > built) return { stale: true, reason: `${w} がビルド後に更新されています` };
  }
  return { stale: false, reason: "ビルドは最新です" };
}

const env = { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED ?? "1" };

const state = buildIsStale();
if (args.includes("--check")) {
  console.log(state.reason);
  process.exit(state.stale ? 2 : 0);
}

if (args.includes("--build") || state.stale) {
  log(`ビルドします（${args.includes("--build") ? "指定あり" : state.reason}）`);
  const r = spawnSync(process.execPath, [nextBin, "build"], { cwd: root, env, stdio: logDir ? "pipe" : "inherit", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (logDir) {
    process.stdout.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    writeLog(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  }
  if (r.status !== 0) {
    if (existsSync(buildId)) log("ビルドに失敗しました。前回のビルドで起動します（ログを確認してください）");
    else {
      log("ビルドに失敗しました（前回のビルドもありません）");
      process.exit(r.status ?? 1);
    }
  }
}

const port = String(process.env.PORT || "4322");
const startArgs = [nextBin, "start", "-p", port];
if (process.env.HOST) startArgs.push("-H", process.env.HOST);
log(`起動します: http://${process.env.HOST || "localhost"}:${port}`);
const child = spawn(process.execPath, startArgs, { cwd: root, env, stdio: logDir ? ["ignore", "pipe", "pipe"] : "inherit" });
if (logDir) {
  pipeOutput(child.stdout, process.stdout);
  pipeOutput(child.stderr, process.stderr);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {}
  });
}
child.on("exit", (code, signal) => {
  log(`サーバーが終了しました（code=${code ?? ""} signal=${signal ?? ""}）`);
  if (logDir) rmSync(join(logDir, "server.pid"), { force: true });
  process.exitCode = code ?? 1;
  setTimeout(() => process.exit(code ?? 1), 200); // ログの書き出しを待つ
});
