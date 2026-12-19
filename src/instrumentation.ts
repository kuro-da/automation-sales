/**
 * サーバー起動時に1度だけ呼ばれる（Next.js instrumentation）。
 * Node.js ランタイムでのみオートパイロットの定時チェックを開始する（edge では node:sqlite 等を読み込まない）。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { startScheduler } = await import("./lib/auto/scheduler");
      startScheduler();
    } catch (e) {
      console.error("[autopilot] 起動に失敗:", e instanceof Error ? e.message : e);
    }
  }
}
