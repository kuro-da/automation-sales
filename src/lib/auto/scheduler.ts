/**
 * オートパイロットの定時チェック（Node.js ランタイム専用。instrumentation から読み込む）。
 * 10分ごとに maybeRunScheduled を呼ぶ。開発中のホットリロードで二重に動かないよう、タイマーは globalThis に1つだけ持つ。
 */
import { maybeRunScheduled } from "./orchestrator";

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
  };
  if (g.__autopilotTimer) clearInterval(g.__autopilotTimer);
  if (g.__autopilotFirst) clearTimeout(g.__autopilotFirst);
  g.__autopilotTimer = setInterval(check, INTERVAL_MS);
  g.__autopilotFirst = setTimeout(check, 60_000); // 起動直後の負荷を避けて1分後に初回チェック
  g.__autopilotTimer.unref?.();
  g.__autopilotFirst.unref?.();
}
