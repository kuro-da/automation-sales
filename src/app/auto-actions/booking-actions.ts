"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getLead } from "@/lib/crm";
import { bookSlot, bookingUrl, cancelBooking, getRules, labelJst, saveRules, type BookingMethod } from "@/lib/auto/booking";

export interface BookState {
  ok: boolean;
  message: string;
  at?: string;
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/* ------------------------- 見込み客（公開ページ） ------------------------- */

export async function bookAction(_prev: BookState | null, form: FormData): Promise<BookState> {
  const token = str(form, "token");
  const at = str(form, "at");
  if (!at) return { ok: false, message: "ご希望の日時をお選びください。" };
  if (form.get("consent") !== "on") return { ok: false, message: "個人情報の取り扱いへの同意にチェックしてください。" };
  const r = await bookSlot({
    token,
    at,
    method: str(form, "method"),
    contactName: str(form, "contactName"),
    phone: str(form, "phone"),
    note: str(form, "note"),
  });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath(`/book/${token}`);
  revalidatePath("/appointments");
  return { ok: true, at: r.at, message: `${labelJst(r.at, true)} で${r.changed ? "日程を変更しました" : "ご予約を承りました"}。` };
}

export async function cancelBookingAction(_prev: BookState | null, form: FormData): Promise<BookState> {
  const token = str(form, "token");
  const r = await cancelBooking(token);
  if (r.ok) revalidatePath(`/book/${token}`);
  return r;
}

/* ------------------------------- 管理画面 ------------------------------- */

function back(msg: string, ok = true, extra = ""): never {
  redirect(`/autopilot/booking?msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}${extra}`);
}

export async function saveBookingRulesAction(form: FormData) {
  await requireUser();
  const businessId = str(form, "businessId");
  if (!businessId) back("事業が指定されていません", false);
  const cur = getRules(businessId);
  const num = (k: string, fb: number) => (str(form, k) === "" ? fb : Number(str(form, k)));
  saveRules({
    businessId,
    enabled: form.get("enabled") === "on",
    weekdays: form.getAll("weekdays").map((v) => Number(v)),
    startHour: num("startHour", cur.startHour),
    endHour: num("endHour", cur.endHour),
    slotMinutes: num("slotMinutes", cur.slotMinutes),
    bufferMinutes: num("bufferMinutes", cur.bufferMinutes),
    maxPerSlot: num("maxPerSlot", cur.maxPerSlot),
    leadHours: num("leadHours", cur.leadHours),
    horizonDays: num("horizonDays", cur.horizonDays),
    methods: form.getAll("methods").map(String) as BookingMethod[],
    closedDates: str(form, "closedDates").split(/[,\s、]+/).filter(Boolean),
  });
  revalidatePath("/autopilot/booking");
  back("受付ルールを保存しました", true, `&biz=${encodeURIComponent(businessId)}`);
}

export async function makeTestLinkAction(form: FormData) {
  await requireUser();
  const leadId = str(form, "leadId");
  const lead = leadId ? getLead(leadId) : null;
  if (!lead) back("リードを選んでください", false);
  back(`${lead.company} の予約リンクを作りました（45日有効）`, true, `&biz=${lead.businessId}&link=${encodeURIComponent(bookingUrl(lead.id))}`);
}
