/**
 * runTick（期日が来た下書きの一括生成）の速さを測る。使い捨てDBで実行し、本番DBには触れない。
 *   npx tsx scripts/ops/bench-runtick.ts 20000
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const n = Number(process.argv[2] ?? 20000);
const dir = mkdtempSync(join(tmpdir(), "autosales-bench-"));
process.env.DATABASE_PATH = join(dir, "bench.db");
process.env.AUTOPILOT_DISABLED = "1";
process.env.LINE_ADD_FRIEND_URL = process.env.LINE_ADD_FRIEND_URL || "https://lin.ee/bench";

async function main() {
  const crm = await import("../../src/lib/crm");
  const { getDb } = await import("../../src/lib/db");
  const { seedLeads } = await import("./seed-leads");
  crm.countSentToday("email"); // テーブル作成
  seedLeads(getDb(), n);
  const t0 = performance.now();
  const r1 = crm.runTick();
  const t1 = performance.now();
  const r2 = crm.runTick(new Date(Date.now() + 10 * 86_400_000));
  const t2 = performance.now();
  console.log(`leads=${n} 1回目: ${(t1 - t0).toFixed(0)}ms（作成 ${r1.created}/${r1.leads}） 2回目(+10日): ${(t2 - t1).toFixed(0)}ms（作成 ${r2.created}）`);
  getDb().close();
  rmSync(dir, { recursive: true, force: true });
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
