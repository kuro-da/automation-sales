/**
 * オートパイロットの定時チェック（Node.js ランタイム専用。instrumentation から読み込む）。
 * 10分ごとに maybeRunScheduled を呼ぶ。あわせてアポのリマインド（reminders.ts）と週次レポート（reports.ts・月曜8時）も確認する。開発中のホットリロードで二重に動かないよう、タイマーは globalThis に1つだけ持つ。
 */
import { maybeRunScheduled } from "./orchestrator";
import { sendDueReminders } from "./reminders";
import { sendWeeklyReport } from "./reports";

const INTERVAL_MS = 10 * 60_000;

type G = typeof globalThis & { __autopilotTimer?: ReturnType<typeof setInterval>; __autopilotFirst?: ReturnType<typeof setTimeout> };

export function startScheduler() {
  if (process.env.AUTOPILOT_DISABLED === "1") return;
  const g = globalThis as G;
  const check = async () => {
    try {
      const r = await maybeRunScheduled(new Date());
      if (r?.started) console.log(`[autopilot] ${r.summary}`);
    } catch (e) {
      console.error("[autopilot] 定時チェックに失敗:", e instanceof Error ? e.message : e);
    }
    try {
      // 毎日のDBバックアップ（BACKUP_HOUR 時以降に1日1回、ローテーションあり）
      const { maybeDailyBackup } = await import("../backup");
      await maybeDailyBackup(new Date());
    } catch (e) {
      console.error("[backup] 失敗:", e instanceof Error ? e.message : e);
    }
    try {
      // アポ通知の再送と、朝の「今日のアポ」一覧
      const { processNotifyQueue } = await import("./notify");
      const r = await processNotifyQueue(new Date());
      if (r.sent || r.failed || r.daily) console.log(`[notify] 送信${r.sent}・再送待ち${r.retried}・失敗${r.failed}`);
    } catch (e) {
      console.error("[notify] 失敗:", e instanceof Error ? e.message : e);
    }
    try {
      // 営業スイート連携: 送信待ちの再送と、商談結果（受注・失注・実施）の読み込み
      await (await import("./suite")).suiteTick(new Date());
    } catch (e) {
      console.error("[suite] 失敗:", e instanceof Error ? e.message : e);
    }
    try {
      const r = await sendDueReminders(new Date());
      if (r.sent || r.dry || r.failed || r.resultDue || r.noShowDrafts) console.log(`[autopilot] ${r.summary}`);
    } catch (e) {
      console.error("[autopilot] リマインドに失敗:", e instanceof Error ? e.message : e);
    }
    try {
      const r = await sendWeeklyReport(new Date());
      if (r.sent) console.log(`[autopilot] 週次レポート ${r.weekStart}: ${r.message}`);
    } catch (e) {
      console.error("[autopilot] 週次レポートに失敗:", e instanceof Error ? e.message : e);
    }
    // 索引の統計を更新（件数が増えても速い検索計画を選べるように。変化が無ければほぼ何もしない）
    (await import("../db")).optimizeDb();
  };
  if (g.__autopilotTimer) clearInterval(g.__autopilotTimer);
  if (g.__autopilotFirst) clearTimeout(g.__autopilotFirst);
  g.__autopilotTimer = setInterval(check, INTERVAL_MS);
  g.__autopilotFirst = setTimeout(check, 60_000); // 起動直後の負荷を避けて1分後に初回チェック
  g.__autopilotTimer.unref?.();
  g.__autopilotFirst.unref?.();
}
