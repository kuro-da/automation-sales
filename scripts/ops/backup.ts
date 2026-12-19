/**
 * 手動バックアップ（サーバーが動いたままでも安全）。
 *   npm run backup
 * data/backups/portal-YYYYMMDD-HHmm.db を作り、古いものを間引く（直近14日の日次＋8週の週次を残す）。
 * .env.local の DATABASE_PATH / BACKUP_DIR も読む。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// .env.local の DATABASE_PATH / BACKUP_DIR だけ読む（他の値は使わない）
const envFile = join(process.cwd(), ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*(DATABASE_PATH|BACKUP_DIR)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

async function main() {
  const { backupDatabase, databasePath, listBackups } = await import("../../src/lib/backup");
  if (!existsSync(databasePath())) {
    console.error(`データベースが見つかりません: ${databasePath()}`);
    process.exit(1);
  }
  const r = await backupDatabase();
  console.log(`バックアップを作成しました: ${r.path}（${Math.round(r.bytes / 1024)}KB・${r.ms}ms）`);
  if (r.removed.length) console.log(`古いバックアップを ${r.removed.length} 件削除: ${r.removed.join(", ")}`);
  console.log(`保管中: ${listBackups().length} 件`);
}
main().catch((e) => {
  console.error("バックアップに失敗しました:", e instanceof Error ? e.message : e);
  process.exit(1);
});
