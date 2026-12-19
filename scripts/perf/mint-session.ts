/**
 * 計測用: 指定DB（DATABASE_PATH）のユーザーでログインセッションを作り、Cookie 値を標準出力に出す。
 *   DATABASE_PATH=<copy.db> npx tsx scripts/perf/mint-session.ts demo demo-password-4323
 * data/portal.db には使わない（計測用DBのコピー専用）。
 */
import { resolve } from "node:path";

async function main() {
  const db = process.env.DATABASE_PATH ?? "";
  if (!db || resolve(db).toLowerCase() === resolve("data/portal.db").toLowerCase()) throw new Error("DATABASE_PATH に計測用DBのコピーを指定してください");
  const { verifyCredentials, createSession } = await import("../../src/lib/auth");
  const u = await verifyCredentials(process.argv[2] ?? "demo", process.argv[3] ?? "demo-password-4323");
  if (!u) throw new Error("ユーザー名かパスワードが違います");
  console.log((await createSession(u)).cookie);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
