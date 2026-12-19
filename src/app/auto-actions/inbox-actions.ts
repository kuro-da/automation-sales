"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getLead, getOutboxItem, setOutboxStatus } from "@/lib/crm";
import {
  createAppointment,
  logCall,
  recordRun,
  setAppointmentStatus,
  CALL_OUTCOME_LABEL,
  type AppointmentStatus,
  type CallOutcome,
} from "@/lib/auto/store";
import { addManualInbound, countCallbacks, linkInboundLead, processInbox, processOne, scheduleCallback, INTENT_LABEL } from "@/lib/auto/inbox";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function go(path: string, msg: string): never {
  revalidatePath("/", "layout");
  redirect(`${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`);
}

/** 「受信を処理」: IMAP 取り込み＋未処理の分類・対応。実行ログを残す。 */
export async function processInboxAction() {
  const res = await recordRun("inbox", "", () => processInbox({ limit: 50 }));
  go("/inbox", res.summary);
}

/** LINE・電話・メールで受けた返信を貼り付けて登録し、その場で分類・対応する。 */
export async function addManualInboundAction(form: FormData) {
  const body = str(form, "body");
  if (!body) go("/inbox", "本文を入力してください");
  const leadId = str(form, "leadId") || null;
  const lead = leadId ? getLead(leadId) : null;
  const id = addManualInbound({
    leadId,
    fromAddr: str(form, "fromAddr") || lead?.email || lead?.company || "手入力",
    subject: str(form, "subject"),
    body,
    channel: str(form, "channel") || "email",
  });
  if (!id) go("/inbox", "登録できませんでした");
  const r = await processOne(id!);
  go("/inbox", r ? `判定: ${INTENT_LABEL[r.intent]} → ${r.action}` : "登録しました");
}

/** 未特定の受信をリードに紐付けて再処理。 */
export async function linkInboundAction(form: FormData) {
  const id = str(form, "id");
  const leadId = str(form, "leadId");
  if (!id || !leadId) go("/inbox", "リードを選んでください");
  linkInboundLead(id, leadId);
  const r = await processOne(id);
  go("/inbox", r ? `紐付けて再処理: ${INTENT_LABEL[r.intent]} → ${r.action}` : "紐付けました");
}

/** アポの結果（実施・不在・キャンセル）を更新。 */
export async function appointmentStatusAction(form: FormData) {
  const status = str(form, "status") as AppointmentStatus;
  if (!["scheduled", "done", "no_show", "canceled"].includes(status)) return;
  setAppointmentStatus(str(form, "id"), status);
  revalidatePath("/", "layout");
}

/** 手動のアポ登録（電話・対面・紹介など）。 */
export async function manualAppointmentAction(form: FormData) {
  const leadId = str(form, "leadId");
  if (!leadId) go("/appointments", "リードを選んでください");
  const source = (["manual", "call", "line", "form", "email_reply"].includes(str(form, "source")) ? str(form, "source") : "manual") as
    | "manual"
    | "call"
    | "line"
    | "form"
    | "email_reply";
  const appt = createAppointment({ leadId, source, scheduledAt: str(form, "scheduledAt") || null, notes: str(form, "notes") });
  go("/appointments", appt ? `アポを登録しました（${appt.company ?? getLead(leadId)?.company ?? ""}）` : "登録できませんでした");
}

/** 架電結果を記録し、その架電タスクを実施済みにする。不在・再架電は次のコールを予約。 */
export async function logCallAction(form: FormData) {
  const outboxId = str(form, "outboxId");
  const item = getOutboxItem(outboxId);
  const outcome = str(form, "outcome") as CallOutcome;
  if (!item || !Object.hasOwn(CALL_OUTCOME_LABEL, outcome)) go("/calls", "架電タスクが見つかりません");
  if (item!.channel !== "call") go("/calls", "架電タスクではありません");
  if (item!.status === "sent" || item!.status === "skipped") go("/calls", "この架電は記録済みです（二重送信を防止）");
  const note = str(form, "note").slice(0, 1000);
  const rawAt = str(form, "scheduledAt");
  if (rawAt && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawAt)) go("/calls", "日時の形式が正しくありません");
  const at = rawAt || null;
  logCall(item!.leadId, outcome, note, outcome === "appointment" ? at : null);
  setOutboxStatus(outboxId, "sent");
  let extra = "";
  if (outcome === "callback" || (outcome === "absent" && countCallbacks(item!.leadId) < 3)) {
    const due = at ? new Date(`${at}:00+09:00`) : new Date(Date.now() + 86_400_000);
    const dueIso = isNaN(due.getTime()) ? new Date(Date.now() + 86_400_000).toISOString() : due.toISOString();
    if (scheduleCallback(item!.leadId, item!.body, dueIso)) extra = "／再架電を予約";
  }
  go("/calls", `${getLead(item!.leadId)?.company ?? ""}: ${CALL_OUTCOME_LABEL[outcome]}を記録${extra}`);
}
