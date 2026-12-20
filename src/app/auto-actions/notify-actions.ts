"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { regenerateCalendarToken } from "@/lib/auto/calendar";
import {
  CHANNELS,
  getNotifySettings,
  maybeEnqueueDailySummary,
  processNotifyQueue,
  retryNotifyEvent,
  saveNotifySettings,
  sendTestNotification,
  type NotifyChannel,
} from "@/lib/auto/notify";

const PAGE = "/autopilot/integrations-out";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function go(msg: string, ok = true): never {
  revalidatePath(PAGE);
  redirect(`${PAGE}?msg=${encodeURIComponent(msg)}${ok ? "" : "&ok=0"}`);
}

/** 購読URLを再発行（古いURLは無効になる） */
export async function regenerateCalendarTokenAction() {
  await requireUser();
  regenerateCalendarToken();
  go("購読URLを再発行しました。古いURLは使えなくなったので、カレンダー側で新しいURLを登録し直してください。");
}

/** チャネルごとのテスト送信 */
export async function testNotifyAction(form: FormData) {
  await requireUser();
  const ch = str(form, "channel") as NotifyChannel;
  if (!CHANNELS.includes(ch)) go("送信先が正しくありません", false);
  const r = await sendTestNotification(ch);
  go(r.message, r.ok);
}

/** 朝の「今日のアポ」設定 */
export async function saveNotifySettingsAction(form: FormData) {
  await requireUser();
  const h = Number(str(form, "dailyHour"));
  saveNotifySettings({ ...getNotifySettings(), dailySummary: str(form, "dailySummary") === "1", dailyHour: Number.isInteger(h) ? h : 8 });
  go("通知の設定を保存しました");
}

/** 「今日のアポ」を今すぐ積んで送る */
export async function sendDailySummaryNowAction() {
  await requireUser();
  maybeEnqueueDailySummary(new Date(), true);
  const r = await processNotifyQueue(new Date());
  go(`今日のアポ一覧を処理しました（送信 ${r.sent}・再送待ち ${r.retried}・失敗 ${r.failed}）`);
}

/** 送信待ちを今すぐ処理 */
export async function processNotifyNowAction() {
  await requireUser();
  const r = await processNotifyQueue(new Date());
  go(`送信待ちを処理しました（送信 ${r.sent}・再送待ち ${r.retried}・失敗 ${r.failed}）`);
}

/** 失敗した通知をもう一度送る */
export async function retryNotifyAction(form: FormData) {
  await requireUser();
  const ok = retryNotifyEvent(str(form, "id"));
  go(ok ? "再送を予約しました" : "再送できる通知ではありません", ok);
}
