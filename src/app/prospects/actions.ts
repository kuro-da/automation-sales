"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { getBusiness } from "@/lib/businesses";
import { goal, prepareFirstEmails, prospects } from "@/lib/prospects";
import { scoutLeads } from "@/lib/auto/scout";
import { enrichLeads } from "@/lib/auto/analyzer";
import { cycleStatus } from "@/lib/auto/orchestrator";

const running = new Set<string>();

export async function prospectAction(data: FormData) {
  await requireUser();
  const value = (name: string) => String(data.get(name) ?? "").trim();
  const b = getBusiness(value("biz"));
  if (!b) redirect("/prospects");
  const id = b.id;
  const finish = (message: string): never => redirect("/prospects?" + new URLSearchParams({ biz: id, message }));
  if (running.has(id) || cycleStatus().running) return finish("処理中です。完了後に一覧を更新してください。");
  running.add(id);
  let message = "";
  try {
    const left = goal - prospects(id).length;
    switch (value("task")) {
      case "search": {
        const region = value("region").slice(0, 80);
        const audience = value("audience").slice(0, 150);
        const count = Math.min(left, Number(value("count")));
        if (!region || !audience || !Number.isInteger(count) || count < 1) return finish("地域、業種、残りの件数を確認してください。");
        const result = await scoutLeads(id, { region, audience, count, product: value("product") });
        message = result.ok ? result.summary : "検索できませんでした。初期設定でAPI接続と利用枠を確認してください。";
        break;
      }
      case "verify": {
        const result = await enrichLeads(id, { limit: 30 });
        message = result.ok ? result.summary : "調査できませんでした。API接続を確認してください。";
        break;
      }
      case "draft": {
        const n = prepareFirstEmails(id, data.getAll("lead").map(String));
        message = "初回メールを" + n + "件下書きに保存しました。送信は行っていません。";
        break;
      }
    }
  } finally {
    running.delete(id);
  }
  revalidatePath("/", "layout");
  finish(message);
}
