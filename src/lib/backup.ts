/**
 * データベース（SQLite）のバックアップ。
 * - backupDatabase() … 動作中でも安全なオンラインバックアップ（node:sqlite の backup() = sqlite3_backup_*）で
 *   data/backups/portal-YYYYMMDD-HHmm.db を作り、古いものを間引く（直近14日分の日次＋8週分の週次を残す）。
 * - maybeDailyBackup(now) … 定時チェック（scheduler）から呼ぶ用。その日のバックアップがまだ無ければ1回だけ実行する。
 * - lastBackupInfo() … 最新バックアップのファイル名・時刻（/api/health 用）。
 * 置き場所は DB と同じフォルダの backups/（BACKUP_DIR で変更可・絶対パスのみ）。BACKUP_DISABLED=1 で自動バックアップを止める。
 * 時刻はこのPCのローカル時刻（日本のPCなら JST）で扱う。
 */
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { getDb } from "./db";

export const KEEP_DAILY = 14;
export const KEEP_WEEKLY = 8;
const NAME_RE = /^portal-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\.db$/;

/** 動いているDBの場所（db.ts の getDb() と同じ決め方） */
export function databasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  return configured && isAbsolute(configured) ? configured : join(process.cwd(), "data", "portal.db");
}

export function backupDir(): string {
  const configured = process.env.BACKUP_DIR?.trim();
  return configured && isAbsolute(configured) ? configured : join(dirname(databasePath()), "backups");
}

const pad = (n: number) => String(n).padStart(2, "0");
export const backupFileName = (d: Date) =>
  `portal-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.db`;
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 週の区切り（月曜はじまり）の日付キー */
function weekKey(d: Date): string {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return dayKey(m);
}

export interface BackupFile {
  name: string;
  path: string;
  at: Date; // ファイル名の時刻
  bytes: number;
}

export function listBackups(dir = backupDir()): BackupFile[] {
  if (!existsSync(dir)) return [];
  const out: BackupFile[] = [];
  for (const name of readdirSync(dir)) {
    const m = NAME_RE.exec(name);
    if (!m) continue;
    const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const path = join(dir, name);
    let bytes = 0;
    try {
      bytes = statSync(path).size;
    } catch {}
    out.push({ name, path, at, bytes });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime() || b.name.localeCompare(a.name)); // 新しい順
}

/**
 * 残すファイルを決める: 日ごとの最新を直近 KEEP_DAILY 日分 ＋ 週ごとの最新を直近 KEEP_WEEKLY 週分。
 * それ以外（同じ日の古い分・期限切れ）は消す。名前の形式に合わないファイルには触らない。
 */
export function planRotation(files: BackupFile[], keepDaily = KEEP_DAILY, keepWeekly = KEEP_WEEKLY): { keep: BackupFile[]; remove: BackupFile[] } {
  const sorted = [...files].sort((a, b) => b.at.getTime() - a.at.getTime() || b.name.localeCompare(a.name));
  const keep = new Set<BackupFile>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const f of sorted) {
    const dk = dayKey(f.at);
    if (!days.has(dk) && days.size < keepDaily) {
      days.add(dk);
      keep.add(f);
    }
  }
  for (const f of sorted) {
    const wk = weekKey(f.at);
    if (!weeks.has(wk) && weeks.size < keepWeekly) {
      weeks.add(wk);
      keep.add(f);
    }
  }
  return { keep: sorted.filter((f) => keep.has(f)), remove: sorted.filter((f) => !keep.has(f)) };
}

export function rotateBackups(dir = backupDir()): string[] {
  const { remove } = planRotation(listBackups(dir));
  const removed: string[] = [];
  for (const f of remove) {
    try {
      rmSync(f.path, { force: true });
      removed.push(f.name);
    } catch (e) {
      console.error("[backup] 古いバックアップを消せませんでした:", f.name, e instanceof Error ? e.message : e);
    }
  }
  return removed;
}

export interface BackupResult {
  ok: true;
  file: string;
  path: string;
  bytes: number;
  pages: number;
  ms: number;
  removed: string[];
}

/**
 * 動作中でも安全にDBを丸ごとコピーする。コピー後に開いて quick_check し、単体で開けるよう journal を DELETE にする。
 * 書き込み途中のファイルは .partial で作り、検査が通ってから正式な名前にする（壊れたバックアップを残さない）。
 */
export async function backupDatabase(opts: { now?: Date; dir?: string; db?: DatabaseSync } = {}): Promise<BackupResult> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const dir = opts.dir ?? backupDir();
  mkdirSync(dir, { recursive: true });
  const gi = join(dir, ".gitignore");
  if (!existsSync(gi)) writeFileSync(gi, "*\n"); // バックアップを git に載せない
  const file = backupFileName(now);
  const dest = join(dir, file);
  const tmp = `${dest}.partial`;
  rmSync(tmp, { force: true });
  const src = opts.db ?? getDb();
  let pages: number;
  try {
    pages = await sqliteBackup(src, tmp, { rate: 1000 });
  } catch (e) {
    // 万一 backup() が使えない環境では VACUUM INTO（これも動作中に安全）
    rmSync(tmp, { force: true });
    src.prepare("VACUUM INTO ?").run(tmp);
    pages = -1;
    console.warn("[backup] backup() に失敗したため VACUUM INTO で作成:", e instanceof Error ? e.message : e);
  }
  const check = new DatabaseSync(tmp);
  try {
    check.exec("PRAGMA journal_mode = DELETE;");
    const r = check.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const v = r ? String(Object.values(r)[0]) : "";
    if (v !== "ok") throw new Error(`バックアップの検査に失敗: ${v}`);
  } finally {
    check.close();
  }
  for (const ext of ["-wal", "-shm", "-journal"]) rmSync(tmp + ext, { force: true });
  rmSync(dest, { force: true });
  renameSync(tmp, dest);
  const removed = rotateBackups(dir);
  return { ok: true, file, path: dest, bytes: statSync(dest).size, pages, ms: Date.now() - started, removed };
}

export function lastBackupInfo(dir = backupDir()): { file: string; at: string; bytes: number } | null {
  const f = listBackups(dir)[0];
  return f ? { file: f.name, at: f.at.toISOString(), bytes: f.bytes } : null;
}

type G = typeof globalThis & { __dailyBackupRunning?: boolean };

/**
 * 1日1回の自動バックアップ。scheduler の定時チェック（10分ごと）から呼ぶ想定。
 * BACKUP_HOUR（既定 3 = 午前3時）以降で、その日のバックアップがまだ無ければ実行する。
 * 実行しなかったときは null。失敗しても例外は投げず { ok:false } を返す（サーバーを止めない）。
 */
export async function maybeDailyBackup(now = new Date()): Promise<BackupResult | { ok: false; error: string } | null> {
  if (process.env.BACKUP_DISABLED === "1") return null;
  const hourEnv = Number(process.env.BACKUP_HOUR);
  const hour = process.env.BACKUP_HOUR && Number.isInteger(hourEnv) && hourEnv >= 0 && hourEnv <= 23 ? hourEnv : 3;
  if (now.getHours() < hour) return null;
  const today = dayKey(now);
  if (listBackups().some((f) => dayKey(f.at) === today)) return null;
  const g = globalThis as G;
  if (g.__dailyBackupRunning) return null;
  g.__dailyBackupRunning = true;
  try {
    const r = await backupDatabase({ now });
    console.log(`[backup] ${r.file} を作成（${Math.round(r.bytes / 1024)}KB・${r.ms}ms）${r.removed.length ? ` 古い ${r.removed.length} 件を削除` : ""}`);
    return r;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[backup] 自動バックアップに失敗:", error);
    return { ok: false, error };
  } finally {
    g.__dailyBackupRunning = false;
  }
}
