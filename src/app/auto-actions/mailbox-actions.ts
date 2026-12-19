"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getMailAccounts, resetBoxFailures, setBoxEnabled } from "@/lib/auto/mailboxes";
import { verifySmtp } from "@/lib/mailer";

const PATH = "/autopilot/mailboxes";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function back(msg: string, ok = true): never {
  redirect(`${PATH}?msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}`);
}

function boxLabel(id: string) {
  const a = getMailAccounts().find((x) => x.id === id);
  if (!a) back(`ボックス ${id} が見つかりません`, false);
  return a!.from || a!.id;
}

/** 送信ボックスの停止・再開（手動） */
export async function toggleMailboxAction(form: FormData) {
  await requireUser();
  const id = str(form, "id");
  const label = boxLabel(id);
  const enable = str(form, "enable") === "1";
  setBoxEnabled(id, enable);
  revalidatePath("/", "layout");
  back(enable ? `${label} を再開しました` : `${label} を停止しました（担当リードへの続きのメールは再開まで保留）`);
}

/** 失敗多発による本日の自動停止を解除（それまでの失敗を数えない） */
export async function resumeMailboxAction(form: FormData) {
  await requireUser();
  const id = str(form, "id");
  const label = boxLabel(id);
  resetBoxFailures(id);
  revalidatePath("/", "layout");
  back(`${label} の自動停止を解除しました。原因（認証・送信制限・不達）を確認してから送ってください`);
}

/** SMTP 接続テスト（メールは送らない）。id 省略で全ボックス */
export async function verifyMailboxAction(form: FormData) {
  await requireUser();
  const id = str(form, "id") || undefined;
  const r = await verifySmtp(id);
  back(r.message, r.ok);
}
