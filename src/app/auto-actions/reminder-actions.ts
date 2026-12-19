"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getReminderSettings, saveReminderSettings, sendDueReminders } from "@/lib/auto/reminders";
import { lastCompletedWeek, parseWeekParam, sendWeeklyReportNow } from "@/lib/auto/reports";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function go(path: string, msg: string, ok = true): never {
  revalidatePath("/", "layout");
  redirect(`${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}${ok ? "" : "&ok=0"}`);
}

/** リマインドのオン・オフ */
export async function toggleRemindersAction(form: FormData) {
  await requireUser();
  const enabled = str(form, "enabled") === "1";
  saveReminderSettings({ ...getReminderSettings(), enabled });
  go("/autopilot/reminders", enabled ? "リマインドをオンにしました" : "リマインドをオフにしました");
}

/** 今すぐリマインドを確認（定時チェックと同じ処理） */
export async function runRemindersNowAction() {
  await requireUser();
  const r = await sendDueReminders(new Date());
  go("/autopilot/reminders", r.summary, r.ok);
}

/** 週次レポートを今すぐ送る（送信済みの週でも送り直す） */
export async function sendWeeklyReportNowAction(form: FormData) {
  await requireUser();
  const week = parseWeekParam(str(form, "week")) ?? lastCompletedWeek(new Date());
  const r = await sendWeeklyReportNow(week);
  go(`/reports/weekly?week=${week.weekStart}`, r.message, r.sent && !r.skipped);
}
