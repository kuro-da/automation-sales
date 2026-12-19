"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getLead } from "@/lib/crm";
import { checkLineToken, isLineUserId, lineInviteText, lineLinkCode, linkLeadToLineUser, processLineEvents } from "@/lib/auto/line";

const PATH = "/autopilot/line";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function back(msg: string, ok = true, extra = ""): never {
  redirect(`${PATH}?msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}${extra}`);
}

/** チャネルアクセストークンの接続テスト（Bot 情報の取得のみ・送信なし） */
export async function checkLineTokenAction() {
  await requireUser();
  const r = await checkLineToken();
  back(r.message, r.ok);
}

/** リードの連携コードを発行（既にあれば同じコード） */
export async function issueLinkCodeAction(form: FormData) {
  await requireUser();
  const leadId = str(form, "leadId");
  const lead = leadId ? getLead(leadId) : null;
  if (!lead) back("リードを選んでください", false);
  const code = lineLinkCode(lead!.id);
  const invite = lineInviteText(lead!.id);
  revalidatePath(PATH);
  back(
    invite ? `${lead!.company} の連携コード: ${code}（案内文: ${invite.replace(/\n/g, " ")}）` : `${lead!.company} の連携コード: ${code}（LINE_ADD_FRIEND_URL を設定すると案内文も作れます）`,
    true,
    `&lead=${encodeURIComponent(lead!.id)}`,
  );
}

/** 友だち追加済み・未連携の人を手動でリードに結び付ける */
export async function linkPendingAction(form: FormData) {
  await requireUser();
  const userId = str(form, "userId");
  const leadId = str(form, "leadId");
  if (!isLineUserId(userId)) back("LINE userId が不正です", false);
  const lead = linkLeadToLineUser(leadId, userId, "画面から手動");
  if (!lead) back("リードが見つかりません", false);
  revalidatePath(PATH);
  back(`${lead!.company} を LINE と連携しました`);
}

/** 未処理の Webhook イベントを今すぐ処理 */
export async function processLineEventsAction() {
  await requireUser();
  const r = await processLineEvents({ limit: 100 });
  revalidatePath(PATH);
  back(r.processed ? `イベント ${r.processed}件を処理しました` : "未処理のイベントはありません");
}
