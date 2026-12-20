"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { BUSINESSES } from "@/lib/businesses";
import { cycleStatus, runDailyCycle, markTodayRun } from "@/lib/auto/orchestrator";
import { defaultTarget, getSettings, GOAL_TYPES, saveSettings, type AutoSettings, type GoalType } from "@/lib/auto/store";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const on = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "1";
const int = (f: FormData, k: string, min: number, max: number, fallback: number) => {
  const v = Math.round(Number(str(f, k)));
  return Number.isFinite(v) && str(f, k) !== "" ? Math.min(max, Math.max(min, v)) : fallback;
};

/** http(s) の URL だけ保存する（それ以外・空は空文字） */
const httpUrl = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
};

function back(path: string, msg: string, ok = true): never {
  redirect(`${path}?msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}`);
}

/** 1サイクル実行（businessId 指定でその事業のみ、dryRun=1 で計画だけ）。実行中なら即座に戻る。 */
export async function runCycleAction(form: FormData) {
  await requireUser();
  const businessId = str(form, "businessId") || undefined;
  const dryRun = str(form, "dryRun") === "1";
  if (cycleStatus().running) back("/autopilot", "別のサイクルが実行中です。終わってから再度お試しください", false);
  const r = await runDailyCycle({ businessId, dryRun });
  if (r.started && !dryRun && !businessId) markTodayRun();
  revalidatePath("/", "layout");
  back("/autopilot", r.summary, r.started && r.ok);
}

export async function saveAutopilotSettingsAction(form: FormData) {
  await requireUser();
  const cur = getSettings();
  const targets: AutoSettings["targets"] = { ...cur.targets };
  for (const b of BUSINESSES) {
    if (b.draft) continue;
    const prev = cur.targets[b.id] ?? defaultTarget(b.id);
    const goalRaw = str(form, `t.${b.id}.goal`);
    targets[b.id] = {
      ...prev,
      goal: (GOAL_TYPES as string[]).includes(goalRaw) ? (goalRaw as GoalType) : prev.goal,
      conversionLabel: str(form, `t.${b.id}.label`).slice(0, 40) || prev.conversionLabel,
      monthlyOrders: int(form, `t.${b.id}.orders`, 0, 10_000, prev.monthlyOrders),
      orderUrl: httpUrl(str(form, `t.${b.id}.orderUrl`)),
      priceListUrl: httpUrl(str(form, `t.${b.id}.priceUrl`)),
      enabled: on(form, `t.${b.id}.enabled`),
      monthlyAppointments: int(form, `t.${b.id}.target`, 0, 10_000, prev?.monthlyAppointments ?? 50),
      region: str(form, `t.${b.id}.region`) || prev?.region || "",
      dailyScoutMax: int(form, `t.${b.id}.scoutMax`, 0, 500, prev?.dailyScoutMax ?? 40),
    };
  }
  const next: AutoSettings = {
    autopilot: on(form, "autopilot"),
    autoApprove: on(form, "autoApprove"),
    autoSend: on(form, "autoSend"),
    runHour: int(form, "runHour", 0, 23, cur.runHour),
    groupMonthlyTarget: int(form, "groupMonthlyTarget", 0, 100_000, cur.groupMonthlyTarget),
    targets,
  };
  saveSettings(next);
  revalidatePath("/autopilot");
  revalidatePath("/autopilot/settings");
  back("/autopilot/settings", "設定を保存しました");
}
