"use server";

import { requireUser } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getLead } from "@/lib/crm";
import { recordOrder, type OrderSource } from "@/lib/auto/orders";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const SOURCES: OrderSource[] = ["manual", "phone", "order_site"];

function back(msg: string, ok = true): never {
  redirect(`/orders?msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}`);
}

/** 注文の手入力（電話・FAX・注文サイトの管理画面で確認した注文など）。 */
export async function manualOrderAction(form: FormData) {
  await requireUser();
  const leadId = str(form, "leadId");
  const lead = leadId ? getLead(leadId) : null;
  if (!lead) back("リードを選んでください", false);
  const source = (SOURCES as string[]).includes(str(form, "source")) ? (str(form, "source") as OrderSource) : "manual";
  const rawAmount = str(form, "amount").replace(/[,，円¥\s]/g, "");
  const amount = rawAmount ? Number(rawAmount) : null;
  if (rawAmount && (!Number.isFinite(amount) || (amount as number) < 0)) back("金額は数字で入力してください", false);
  const at = str(form, "at");
  const atIso = at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) ? new Date(`${at}:00+09:00`).toISOString() : undefined;
  const r = recordOrder({
    leadId: lead.id,
    amount,
    source,
    externalId: str(form, "externalId") || null,
    note: str(form, "note"),
    at: atIso,
    won: form.get("won") === "on",
  });
  if (!r) back("注文を記録できませんでした（事業が無効です）", false);
  revalidatePath("/orders");
  revalidatePath("/autopilot");
  back(r.created ? `${lead.company} の注文を記録しました` : "同じ注文番号の注文が既にあります（二重登録しませんでした）", r.created);
}
