"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getBusiness } from "@/lib/businesses";
import {
  EXPERIMENT_PRESETS,
  autoConcludeExperiments,
  clearExperimentCache,
  concludeExperiment,
  createExperiment,
  experimentStats,
  getExperiment,
  stopExperiment,
} from "@/lib/auto/experiments";

const PATH = "/autopilot/experiments";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function back(msg: string, ok = true, biz = ""): never {
  redirect(`${PATH}?${biz ? `biz=${encodeURIComponent(biz)}&` : ""}msg=${encodeURIComponent(msg)}&ok=${ok ? 1 : 0}`);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 実験を作る（プリセット or 自由入力） */
export async function createExperimentAction(form: FormData) {
  await requireUser();
  const businessId = str(form, "businessId");
  const biz = getBusiness(businessId);
  if (!biz || biz.draft) back("事業を選んでください", false);
  const stepKey = str(form, "stepKey") || "A1";
  const minSample = Number(str(form, "minSample")) || undefined;
  const presetId = str(form, "preset");
  let name = str(form, "name");
  let variants: { label: string; directive: string; subjectTemplate: string }[];
  if (presetId) {
    const p = EXPERIMENT_PRESETS.find((x) => x.id === presetId);
    if (!p) back("プリセットが見つかりません", false, businessId);
    variants = p.variants;
    name = name || p.name;
  } else {
    variants = ["A", "B", "C"].map((k) => ({
      label: str(form, `v${k}.label`),
      directive: str(form, `v${k}.directive`),
      subjectTemplate: str(form, `v${k}.subject`),
    }));
  }
  let msg = "";
  try {
    const e = createExperiment({ businessId, stepKey, name, variants, minSample });
    msg = `実験「${e.name}」を開始しました（${biz.name}・${e.stepKey}）`;
  } catch (e) {
    back(errText(e), false, businessId);
  }
  revalidatePath(PATH);
  back(msg, true, businessId);
}

export async function stopExperimentAction(form: FormData) {
  await requireUser();
  const id = str(form, "id");
  const exp = getExperiment(id);
  if (!exp) back("実験が見つかりません", false);
  stopExperiment(id);
  revalidatePath(PATH);
  back(`実験「${exp.name}」を停止しました（勝者なし）`, true, exp.businessId);
}

/** 手動で勝者を確定（指定が無ければ現在の最有力案） */
export async function concludeExperimentAction(form: FormData) {
  await requireUser();
  const id = str(form, "id");
  const exp = getExperiment(id);
  if (!exp) back("実験が見つかりません", false);
  const st = experimentStats(exp, { fresh: true });
  const winner = str(form, "winner") || st.leader;
  if (!winner) back("まだ送信実績がないため勝者を決められません", false, exp.businessId);
  try {
    concludeExperiment(id, winner, st.metric, `手動で確定（${st.reason}）`);
  } catch (e) {
    back(errText(e), false, exp.businessId);
  }
  revalidatePath(PATH);
  back(`実験「${exp.name}」の勝者を案${winner}に確定しました。以後この書き方が既定になります`, true, exp.businessId);
}

/** 自動判定を今すぐ実行 */
export async function autoConcludeAction(form: FormData) {
  await requireUser();
  const businessId = str(form, "businessId") || undefined;
  clearExperimentCache();
  const r = autoConcludeExperiments(businessId);
  revalidatePath(PATH);
  back(
    r.concluded.length ? `勝者を確定: ${r.concluded.map((c) => `「${c.name}」→案${c.winner}`).join("、")}` : "確定できる実験はまだありません（サンプル数・確率の条件待ち）",
    true,
    businessId ?? "",
  );
}
