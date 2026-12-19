/**
 * 1日1回の自動サイクル（オーケストレーター）。
 * 事業ごと: 計画(manager) → 候補発掘(scout) → 調査(analyzer)
 * 全体: 期日ドラフト生成(runTick) → 個別化(writer) → 品質確認(reviewer) → 送信(sender) → 受信仕分け(inbox)
 * すべての工程は recordRun で agent_runs に残り、サイクル全体は agent "cycle" として記録される。
 */
import { autoConcludeExperiments } from "./experiments";
import { processLineEvents } from "./line";
import { sendLine } from "./linesender";
import { countSentToday, runTick } from "../crm";
import { getMailConfig } from "../mailer";
import { enrichLeads } from "./analyzer";
import { processInbox } from "./inbox";
import { planFor, type Pace } from "./pacing";
import { reviewDrafts } from "./reviewer";
import { scoutLeads } from "./scout";
import { sendApproved } from "./sender";
import { sendForms } from "./formsender";
import { activeBusinessIds, autoDb, businessName, getSettings, recordRun, type AgentResult } from "./store";
import { personalizeDrafts } from "./writer";

const LOCK_KEY = "cycle_lock";
const LAST_RUN_KEY = "last_scheduled_run";
const LOCK_STALE_MS = 2 * 3_600_000; // 2時間以上残ったロックは異常終了とみなす
const TICK_LOOPS = 4; // runTick は1回でリードごと1件なので、数回回して追いつかせる

type G = typeof globalThis & { __autoCycleRunning?: boolean };
const g = globalThis as G;

/* ------------------------------ lock ------------------------------ */

function acquireLock(): string | null {
  if (g.__autoCycleRunning) return null;
  const token = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, r: Math.random().toString(36).slice(2) });
  const staleBefore = new Date(Date.now() - LOCK_STALE_MS).toISOString();
  const res = autoDb()
    .prepare(
      `INSERT INTO auto_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value
       WHERE json_extract(auto_settings.value, '$.at') < ?`,
    )
    .run(LOCK_KEY, token, staleBefore);
  if (Number(res.changes) !== 1) return null;
  g.__autoCycleRunning = true;
  return token;
}

function releaseLock(token: string) {
  g.__autoCycleRunning = false;
  try {
    autoDb().prepare("DELETE FROM auto_settings WHERE key=? AND value=?").run(LOCK_KEY, token);
  } catch {
    /* 次回は stale 判定で回収される */
  }
}

/** サイクル実行中か（画面表示用） */
export function cycleStatus(): { running: boolean; since: string | null; lastScheduledRun: string | null } {
  const d = autoDb();
  const lock = d.prepare("SELECT value FROM auto_settings WHERE key=?").get(LOCK_KEY) as { value?: string } | undefined;
  const last = d.prepare("SELECT value FROM auto_settings WHERE key=?").get(LAST_RUN_KEY) as { value?: string } | undefined;
  let since: string | null = null;
  if (lock?.value) {
    try {
      const at = String(JSON.parse(lock.value).at);
      if (Date.now() - new Date(at).getTime() < LOCK_STALE_MS) since = at;
    } catch {}
  }
  return { running: !!since || !!g.__autoCycleRunning, since, lastScheduledRun: last?.value ?? null };
}

/* ------------------------------ cycle ------------------------------ */

export interface CycleStep {
  agent: string;
  businessId: string;
  ok: boolean;
  count: number;
  summary: string;
}

export interface CycleResult {
  started: boolean; // false = 別のサイクルが実行中で、今回は何もしなかった
  ok: boolean;
  summary: string;
  steps: CycleStep[];
  plans: Pace[];
}

const ok = (count: number, summary: string, detail?: unknown): AgentResult => ({ ok: true, count, summary, detail });

export async function runDailyCycle(opts: { businessId?: string; dryRun?: boolean } = {}): Promise<CycleResult> {
  const token = acquireLock();
  if (!token) return { started: false, ok: false, summary: "別のサイクルが実行中のため、今回はスキップしました", steps: [], plans: [] };

  const steps: CycleStep[] = [];
  const plans: Pace[] = [];
  try {
    const settings = getSettings();
    const active = activeBusinessIds(settings);
    const ids = opts.businessId ? active.filter((id) => id === opts.businessId) : active;
    const scope = opts.businessId ?? "";

    const cycle = await recordRun("cycle", scope, async () => {
      const step = async (agent: Parameters<typeof recordRun>[0], businessId: string, fn: () => Promise<AgentResult>) => {
        const r = await recordRun(agent, businessId, fn);
        steps.push({ agent, businessId, ok: r.ok, count: r.count, summary: r.summary });
        return r;
      };

      if (opts.businessId && ids.length === 0) {
        return { ok: false, count: 0, summary: `${businessName(opts.businessId)} はオートパイロット対象外です（設定で有効にしてください）` };
      }

      // 1) 事業ごと: 計画 → 発掘 → 調査
      for (const id of ids) {
        const p = planFor(id);
        plans.push(p);
        await step("manager", id, async () =>
          ok(p.daily.newLeads, `今日の計画: 新規候補${p.daily.newLeads}・初回配信${p.daily.firstTouches}・架電${p.daily.calls}（今月 ${p.actual}/${p.target}・見込み ${p.projected}）`, {
            daily: p.daily,
            why: p.why,
          }),
        );
        if (opts.dryRun) continue;
        const count = Math.max(0, Math.min(p.daily.newLeads, settings.targets[id]?.dailyScoutMax ?? 0));
        if (count > 0) await step("scout", id, () => scoutLeads(id, { count }));
        else await step("scout", id, async () => ok(0, "今日は新規発掘なし（目標達成済み、または上限0）"));
        await step("analyzer", id, () => enrichLeads(id, { limit: Math.max(count, 10) }));
      }
      if (opts.dryRun) return ok(plans.length, `計画のみ更新（${plans.length}事業）。発掘・配信は行っていません`);

      // 受信の仕分けを送信より先に行う（配信停止・お断りを、その日の送信より前に反映する）
      await step("inbox", "", async () => {
        // LINE の Webhook で取りこぼしたイベントを回収してから、メール受信を仕分ける
        const l = await processLineEvents({ limit: 100 });
        const m = await processInbox({ limit: 50 });
        return { ok: m.ok, count: l.processed + m.count, summary: `${m.summary}${l.processed ? `・LINEイベント ${l.processed}件を処理` : ""}` };
      });

      // 2) 全体: 期日ドラフト生成（数回回してリードごとの遅れを取り戻す）
      await step("writer", "", async () => {
        let created = 0;
        let leads = 0;
        for (let i = 0; i < TICK_LOOPS; i++) {
          const r = runTick();
          created += r.created;
          leads = r.leads;
          if (r.created === 0) break;
        }
        return ok(created, `シーケンス: 期日が来たドラフトを${created}件生成（対象リード${leads}件）`);
      });

      // A/Bテスト: 十分なデータが溜まった実験の勝者を確定（以後の文面の既定になる）
      try {
        autoConcludeExperiments();
      } catch {
        /* 実験の判定失敗はサイクルを止めない */
      }

      const draftLimit = Math.max(20, plans.reduce((a, p) => a + p.daily.firstTouches * 3 + p.daily.calls, 0));
      await step("writer", scope, () => personalizeDrafts({ businessId: opts.businessId, limit: draftLimit }));
      await step("reviewer", scope, () => reviewDrafts({ businessId: opts.businessId, limit: draftLimit }));

      // 3) 送信: 自動送信ONのときだけ。MAIL_DAILY_LIMIT の残りと、計画の必要量（フォロー分込みで初回×2）の小さい方
      const mail = getMailConfig();
      const mailLeft = Math.max(0, mail.dailyLimit - countSentToday("email"));
      const planned = Math.max(10, plans.reduce((a, p) => a + (p.primaryChannel === "email" ? p.daily.firstTouches * 2 : 0), 0));
      const budget = Math.min(mailLeft, planned);
      if (!settings.autoSend) {
        await step("sender", "", async () => ok(0, "自動送信がオフのため送信していません（配信キューで人が承認・送信）"));
      } else if (budget <= 0) {
        await step("sender", "", async () => ok(0, `本日のメール送信枠（${mail.dailyLimit}通）を使い切ったため送信なし`));
      } else {
        await step("sender", "", () => sendApproved({ limit: budget }));
      }

      // 3b) 問い合わせフォーム（メール未取得の会社への初回のみ）。autoSend・FORM_MODE・FORM_DAILY_LIMIT は sendForms 側で守る
      if (settings.autoSend) await step("line", "", () => sendLine({ limit: Math.max(0, Number(process.env.LINE_DAILY_LIMIT ?? 200) || 0) }));
      if (settings.autoSend) await step("form", "", () => sendForms({ limit: Math.max(0, Number(process.env.FORM_DAILY_LIMIT ?? 30) || 0) }));


      const failed = steps.filter((s) => !s.ok);
      const scouted = steps.filter((s) => s.agent === "scout").reduce((a, s) => a + s.count, 0);
      const sent = steps.filter((s) => s.agent === "sender").reduce((a, s) => a + s.count, 0);
      return {
        ok: failed.length === 0,
        count: steps.length,
        summary: `${ids.length}事業を実行: 発掘${scouted}件・送信${sent}件${failed.length ? `・失敗${failed.length}工程（${[...new Set(failed.map((f) => f.agent))].join("/")}）` : ""}${
          mail.mode !== "live" ? `（MAIL_MODE=${mail.mode}）` : ""
        }`,
        detail: { steps },
      };
    });
    return { started: true, ok: cycle.ok, summary: cycle.summary, steps, plans };
  } finally {
    releaseLock(token);
  }
}

/* ------------------------------ schedule ------------------------------ */

function jstDateHour(now: Date) {
  const j = new Date(now.getTime() + 9 * 3_600_000);
  return { date: j.toISOString().slice(0, 10), hour: j.getUTCHours() };
}

/**
 * オートパイロットONなら、JSTで1日1回、runHour 以降に1サイクル実行する。
 * 実行日は auto_settings に保存（再起動しても同じ日に二度走らない）。
 */
/** 手動の全体実行も「今日の定時実行」として記録し、同じ日に二重で発掘・送信しないようにする。 */
export function markTodayRun(now = new Date()) {
  autoDb()
    .prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(LAST_RUN_KEY, jstDateHour(now).date);
}

export async function maybeRunScheduled(now = new Date()): Promise<CycleResult | null> {
  const settings = getSettings();
  if (!settings.autopilot) return null;
  const { date, hour } = jstDateHour(now);
  if (hour < settings.runHour) return null;
  const d = autoDb();
  const last = d.prepare("SELECT value FROM auto_settings WHERE key=?").get(LAST_RUN_KEY) as { value?: string } | undefined;
  if (last?.value === date) return null;
  if (cycleStatus().running) return null;
  const r = await runDailyCycle();
  // 実際に走ったときだけ実行日を記録（工程の失敗は recordRun 内で吸収されるので、同じ日に再試行はしない）
  if (r.started) {
    d.prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(LAST_RUN_KEY, date);
  }
  return r;
}
