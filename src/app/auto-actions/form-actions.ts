"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { clearFailedAttempt, formConfig, inspectFormUrl, sendForms, type InspectResult } from "@/lib/auto/formsender";
import { isPublicHttpUrl, normalizeUrl } from "@/lib/auto/web";
import { getBusiness } from "@/lib/businesses";

function go(msg: string): never {
  revalidatePath("/forms");
  redirect(`/forms?msg=${encodeURIComponent(msg)}`);
}

/** 「承認済みフォームを送信」: 人が押す操作なので自動送信オフでも実行（FORM_MODE・1日上限は常に守る） */
export async function sendFormsAction() {
  await requireUser();
  const cfg = formConfig();
  const res = await sendForms({ limit: Math.max(1, Math.min(20, cfg.dailyLimit)), force: true });
  go(res.summary);
}

/** 失敗（送信ボタン未押下）の記録を消して、次回の送信対象に戻す */
export async function retryFormAction(form: FormData) {
  await requireUser();
  const id = String(form.get("id") ?? "");
  go(clearFailedAttempt(id) ? "再試行の対象に戻しました" : "この記録は再試行できません（送信ボタンを押した記録は重複防止のため残します）");
}

export interface InspectState {
  url: string;
  businessId: string;
  error?: string;
  result?: InspectResult;
}

/** 「フォームを試す」: 送信せずに検出・割り当て結果を返す */
export async function inspectFormAction(_prev: InspectState, form: FormData): Promise<InspectState> {
  await requireUser();
  const raw = String(form.get("url") ?? "").trim();
  const businessId = String(form.get("businessId") ?? "");
  const url = normalizeUrl(raw);
  if (!url) return { url: raw, businessId, error: "URL を入力してください" };
  if (!isPublicHttpUrl(url)) return { url: raw, businessId, error: "公開されている http(s) の URL を入力してください（社内ネットワークは不可）" };
  if (!formConfig().browser) return { url: raw, businessId, error: "Edge / Chrome が見つかりません（FORM_BROWSER_PATH で指定できます）" };
  try {
    const result = await inspectFormUrl(url, getBusiness(businessId) ? businessId : undefined);
    return { url: raw, businessId, result };
  } catch (e) {
    return { url: raw, businessId, error: `調べられませんでした: ${e instanceof Error ? e.message : String(e)}` };
  }
}
