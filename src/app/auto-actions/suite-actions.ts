"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { backfillSuite, pollSuiteOutcomes, processSuiteQueue, retrySuiteItem, testSuiteConnection } from "@/lib/auto/suite";

const PAGE = "/autopilot/suite";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function go(msg: string, ok = true): never {
  revalidatePath(PAGE);
  redirect(`${PAGE}?msg=${encodeURIComponent(msg)}${ok ? "" : "&ok=0"}`);
}

/** 接続テスト（読むだけ） */
export async function testSuiteAction() {
  await requireUser();
  const r = await testSuiteConnection();
  go(r.message, r.ok);
}

/** 送信待ちを今すぐ送り、結果も今すぐ読む */
export async function syncSuiteNowAction() {
  await requireUser();
  const q = await processSuiteQueue(new Date());
  const p = await pollSuiteOutcomes(new Date(), { force: true });
  const poll = p ? (p.ok ? `・結果 ${p.read}件を読み ${p.applied}件を反映` : `・結果の読み込みに失敗: ${p.error}`) : "";
  go(`送信 ${q.sent}・再送待ち ${q.retried}・失敗 ${q.failed}${poll}`, !p || p.ok);
}

/** 失敗した1件を再送 */
export async function retrySuiteAction(form: FormData) {
  await requireUser();
  const ok = retrySuiteItem(str(form, "id"));
  go(ok ? "再送を予約しました" : "再送できるものではありません", ok);
}

/** 過去のアポ・注文をまとめて送る（dry なら記録だけ） */
export async function backfillSuiteAction(form: FormData) {
  await requireUser();
  const days = Number(str(form, "days")) || 90;
  const r = backfillSuite({ days });
  if (!r.enabled) go("SUITE_URL が未設定です", false);
  go(
    r.mode === "live"
      ? `アポ ${r.appointments}件・注文 ${r.orders}件のうち、まだ送っていない ${r.queued}件を送信待ちにしました`
      : `SUITE_MODE=dry のため記録だけしました（アポ ${r.appointments}件・注文 ${r.orders}件）。live にしてもう一度押すと送ります`,
  );
}
