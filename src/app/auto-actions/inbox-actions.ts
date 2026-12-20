"use server";

import { requireUser } from "@/lib/auth";

import { onAppointmentStatusChanged } from "@/lib/auto/reminders";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getLead } from "@/lib/crm";
import { getBusiness } from "@/lib/businesses";
import { ensureCallScript, recordCallOutcome, sessionQueue, type CachedScript, type CallOutcomeResult, type SessionLead } from "@/lib/auto/calls";
import { createAppointment, getAppointment, recordRun, setAppointmentStatus, type AppointmentStatus } from "@/lib/auto/store";
import { emitAppointmentEvent, kindForStatus } from "@/lib/auto/notify";
import { addManualInbound, linkInboundLead, processInbox, processOne, INTENT_LABEL } from "@/lib/auto/inbox";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function go(path: string, msg: string): never {
  revalidatePath("/", "layout");
  redirect(`${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`);
}

/** 「受信を処理」: IMAP 取り込み＋未処理の分類・対応。実行ログを残す。 */
export async function processInboxAction() {
  await requireUser();
  const res = await recordRun("inbox", "", () => processInbox({ limit: 50 }));
  go("/inbox", res.summary);
}

/** LINE・電話・メールで受けた返信を貼り付けて登録し、その場で分類・対応する。 */
export async function addManualInboundAction(form: FormData) {
  await requireUser();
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
  await requireUser();
  const id = str(form, "id");
  const leadId = str(form, "leadId");
  if (!id || !leadId) go("/inbox", "リードを選んでください");
  linkInboundLead(id, leadId);
  const r = await processOne(id);
  go("/inbox", r ? `紐付けて再処理: ${INTENT_LABEL[r.intent]} → ${r.action}` : "紐付けました");
}

/** アポの結果（実施・不在・キャンセル）を更新。 */
export async function appointmentStatusAction(form: FormData) {
  await requireUser();
  const status = str(form, "status") as AppointmentStatus;
  if (!["scheduled", "done", "no_show", "canceled"].includes(status)) return;
  const before = getAppointment(str(form, "id"))?.status;
  setAppointmentStatus(str(form, "id"), status);
  const kind = before !== status ? kindForStatus(status) : null;
  if (kind) emitAppointmentEvent(kind, str(form, "id")); // 社内通知（キューに積むだけ・失敗しても止めない）
  onAppointmentStatusChanged(str(form, "id"), status); // 不在・すっぽかし → 日程再調整の下書き（予約リンク付き）
  revalidatePath("/", "layout");
}

/** 手動のアポ登録（電話・対面・紹介など）。 */
export async function manualAppointmentAction(form: FormData) {
  await requireUser();
  const leadId = str(form, "leadId");
  if (!leadId) go("/appointments", "リードを選んでください");
  const source = (["manual", "call", "line", "form", "email_reply"].includes(str(form, "source")) ? str(form, "source") : "manual") as
    | "manual"
    | "call"
    | "line"
    | "form"
    | "email_reply";
  const appt = createAppointment({ leadId, source, scheduledAt: str(form, "scheduledAt") || null, notes: str(form, "notes") });
  emitAppointmentEvent("created", appt?.id);
  go("/appointments", appt ? `アポを登録しました（${appt.company ?? getLead(leadId)?.company ?? ""}）` : "登録できませんでした");
}

/** 架電結果を記録し、その架電タスクを実施済みにする（一覧画面のフォーム用）。後続の自動化は calls.recordCallOutcome。 */
export async function logCallAction(form: FormData) {
  await requireUser();
  const r = recordCallOutcome({
    outboxId: str(form, "outboxId"),
    outcome: str(form, "outcome"),
    note: str(form, "note"),
    scheduledAt: str(form, "scheduledAt") || null,
  });
  go("/calls", r.message);
}

/* ---------------------------- 架電セッション（JSONを返す） ---------------------------- */

/** セッション画面から結果を記録（画面遷移しない）。二重送信は duplicate で返る。 */
export async function sessionLogCallAction(input: { outboxId: string; outcome: string; note?: string; scheduledAt?: string | null }): Promise<CallOutcomeResult> {
  await requireUser();
  const r = recordCallOutcome({
    outboxId: String(input?.outboxId ?? ""),
    outcome: String(input?.outcome ?? ""),
    note: String(input?.note ?? ""),
    scheduledAt: input?.scheduledAt ? String(input.scheduledAt) : null,
  });
  return r;
}

/** 最新の優先キュー（再架電の時刻が来た物も拾う）。 */
export async function sessionQueueAction(businessId?: string): Promise<SessionLead[]> {
  await requireUser();
  const biz = businessId && getBusiness(businessId) ? businessId : undefined;
  return sessionQueue({ businessId: biz, limit: 40 });
}

/** AIトークスクリプト（リードごとに1回だけ生成・以後はキャッシュ）。 */
export async function callScriptAction(leadId: string): Promise<{ script: CachedScript | null; error?: string }> {
  await requireUser();
  if (!getLead(String(leadId ?? ""))) return { script: null, error: "リードが見つかりません" };
  return ensureCallScript(String(leadId));
}
