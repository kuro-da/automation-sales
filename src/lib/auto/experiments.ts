/**
 * 文面の A/B テスト（実験）。
 * 事業 × ステップ（主に A1 初回ご案内）ごとに 2〜3 個のバリアント（＝書き方の指示＋任意の件名テンプレ）を用意し、
 * 配信キューの1件ごとにバリアントを割り当てる。
 *  - 割当はアイテムごとに決定論的（outbox_id のハッシュ）。データが溜まったら Thompson サンプリング
 *    （アポ率の Beta 事後分布。アポがまだ少ないうちは返信率で代用）。乱数もハッシュ由来なので同じアイテムは常に同じ結果。
 *  - 割当は experiment_assignments に記録し、送信済み（outbox.status='sent'）のものだけを成果の分母にする。
 *  - 送信数の合計が「バリアント数×最小サンプル（既定200）」に達し（全案ウォームアップ30通以上）、どれかが「最良である確率」95%以上になったら自動で勝者を決め、
 *    以後その事業×ステップの既定の書き方になる（新しい実験が走っている間は実験が優先）。
 * ライター（writer.ts）は experimentVariantFor() で指示を受け取り、プロンプトに足す。APIキーが無いときは件名テンプレだけ安全に適用する。
 */
import { createHash, randomUUID } from "node:crypto";
import { autoDb } from "./store";

/* ------------------------------- types ------------------------------- */

export type ExperimentStatus = "running" | "concluded" | "stopped";
export type ExperimentMetric = "appointment" | "reply";

export interface Variant {
  key: string; // "A" | "B" | "C"
  label: string; // 画面表示用（例: 件名 質問型）
  directive: string; // ライターへの書き方の指示
  subjectTemplate: string; // 任意。{会社名} {業種} {エリア} {事業名} {フック商材} を差し込み
}

export interface Experiment {
  id: string;
  businessId: string;
  stepKey: string;
  name: string;
  status: ExperimentStatus;
  variants: Variant[];
  minSample: number; // バリアントごとの最小送信数（自動判定の条件）
  winner: string | null;
  winnerMetric: ExperimentMetric | null;
  note: string;
  createdAt: string;
  concludedAt: string | null;
}

export interface VariantStats {
  key: string;
  label: string;
  assigned: number;
  sent: number;
  replies: number;
  appointments: number;
  replyRate: number;
  apptRate: number;
  pBest: number; // 選ばれた指標での「最良である確率」
}

export interface ExperimentStats {
  experimentId: string;
  metric: ExperimentMetric;
  totalSent: number;
  variants: VariantStats[];
  leader: string | null;
  readyToConclude: boolean;
  reason: string; // 判定状況の日本語説明
}

/** バリアントの書き方をライターへ渡す形 */
export interface AppliedVariant {
  experimentId: string;
  experimentName: string;
  variant: Variant;
  fromWinner: boolean; // 終了した実験の勝者（既定の書き方）として適用
  mode: "hash" | "thompson" | "winner";
}

/* ------------------------------ constants ------------------------------ */

export const DEFAULT_MIN_SAMPLE = 200;
export const CONCLUDE_PROB = 0.95;
/** アポ数がこの件数以上になったらアポ率で比べる（それまでは返信率） */
export const APPT_METRIC_MIN = 5;
/** バリアントあたりこの送信数を超えたら Thompson サンプリングに切り替える */
export const WARMUP_PER_VARIANT = 30;
const MC_DRAWS = 4000;

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS experiments (
        id TEXT PRIMARY KEY, business_id TEXT NOT NULL, step_key TEXT NOT NULL, name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running', variants TEXT NOT NULL DEFAULT '[]',
        min_sample INTEGER NOT NULL DEFAULT 200, winner TEXT, winner_metric TEXT,
        note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, concluded_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_experiments_biz_step ON experiments(business_id, step_key, status);
      CREATE TABLE IF NOT EXISTS experiment_assignments (
        outbox_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL, variant TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'hash', assigned_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exp_assign_exp ON experiment_assignments(experiment_id);
      CREATE INDEX IF NOT EXISTS idx_inbound_lead_received ON inbound_messages(lead_id, received_at);
      CREATE INDEX IF NOT EXISTS idx_appt_lead_created ON appointments(lead_id, created_at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

function parseVariants(v: unknown): Variant[] {
  try {
    const arr = JSON.parse(s(v) || "[]") as Partial<Variant>[];
    return arr.map((x, i) => ({
      key: s(x.key) || String.fromCharCode(65 + i),
      label: s(x.label),
      directive: s(x.directive),
      subjectTemplate: s(x.subjectTemplate),
    }));
  } catch {
    return [];
  }
}

const toExp = (r: Row): Experiment => ({
  id: s(r.id),
  businessId: s(r.business_id),
  stepKey: s(r.step_key),
  name: s(r.name),
  status: s(r.status) as ExperimentStatus,
  variants: parseVariants(r.variants),
  minSample: Number(r.min_sample) || DEFAULT_MIN_SAMPLE,
  winner: r.winner ? s(r.winner) : null,
  winnerMetric: r.winner_metric ? (s(r.winner_metric) as ExperimentMetric) : null,
  note: s(r.note),
  createdAt: s(r.created_at),
  concludedAt: r.concluded_at ? s(r.concluded_at) : null,
});

/* ------------------------------- presets ------------------------------- */

export const EXPERIMENT_PRESETS: { id: string; name: string; variants: Omit<Variant, "key">[] }[] = [
  {
    id: "subject_style",
    name: "件名スタイル：質問型 vs メリット提示型",
    variants: [
      { label: "件名 質問型", directive: "件名は相手が「はい/いいえ」で答えられる短い質問の形にする（例:「〜でお困りではありませんか？」）。疑問符で終える。", subjectTemplate: "" },
      { label: "件名 メリット提示型", directive: "件名は相手が得られる具体的なメリットを先頭に置いた言い切りにする（数字は資料にあるものだけ）。疑問形にしない。", subjectTemplate: "" },
    ],
  },
  {
    id: "body_length",
    name: "本文の長さ：短 vs 中",
    variants: [
      { label: "本文 短（約200字）", directive: "本文は200字前後に収め、要点を3文以内にする。前置きを省く。", subjectTemplate: "" },
      { label: "本文 中（約400字）", directive: "本文は350〜450字。相手に合う理由を2点挙げてから提案する。", subjectTemplate: "" },
    ],
  },
  {
    id: "cta_position",
    name: "予約リンク・CTAの位置：先頭 vs 末尾",
    variants: [
      { label: "CTA 先頭", directive: "最初の2文以内で「ご都合の良い日時を選べる」ことを伝え、日程の呼びかけを本文の前半に置く。", subjectTemplate: "" },
      { label: "CTA 末尾", directive: "相手に合う理由と提案を先に述べ、日程の呼びかけは本文の最後に1回だけ置く。", subjectTemplate: "" },
    ],
  },
  {
    id: "subject_template",
    name: "件名テンプレ：会社名入り vs 業種入り（APIキー無しでも適用）",
    variants: [
      { label: "件名 会社名入り", directive: "件名に相手の会社・店舗名を入れる。", subjectTemplate: "{会社名}様へ{フック商材}のご案内" },
      { label: "件名 業種入り", directive: "件名に相手の業種を入れる。", subjectTemplate: "{業種}の皆さまへ{フック商材}のご案内" },
    ],
  },
];

/* --------------------------------- CRUD --------------------------------- */

export function listExperiments(opts: { businessId?: string; status?: ExperimentStatus } = {}): Experiment[] {
  const where: string[] = [];
  const args: string[] = [];
  if (opts.businessId) (where.push("business_id=?"), args.push(opts.businessId));
  if (opts.status) (where.push("status=?"), args.push(opts.status));
  const sql = `SELECT * FROM experiments ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC`;
  return (db().prepare(sql).all(...args) as Row[]).map(toExp);
}

export function getExperiment(id: string): Experiment | null {
  const r = db().prepare("SELECT * FROM experiments WHERE id=?").get(id) as Row | undefined;
  return r ? toExp(r) : null;
}

export function runningExperiment(businessId: string, stepKey: string): Experiment | null {
  const r = db()
    .prepare("SELECT * FROM experiments WHERE business_id=? AND step_key=? AND status='running' ORDER BY created_at DESC LIMIT 1")
    .get(businessId, stepKey) as Row | undefined;
  return r ? toExp(r) : null;
}

/** 実験を作る。同じ事業×ステップで実行中の実験があればエラー。 */
export function createExperiment(input: {
  businessId: string;
  stepKey?: string;
  name: string;
  variants: Omit<Variant, "key">[];
  minSample?: number;
  at?: string;
}): Experiment {
  const stepKey = (input.stepKey || "A1").trim();
  const variants = input.variants
    .map((v) => ({ label: v.label.trim(), directive: v.directive.trim(), subjectTemplate: (v.subjectTemplate ?? "").trim() }))
    .filter((v) => v.label || v.directive || v.subjectTemplate);
  if (variants.length < 2 || variants.length > 3) throw new Error("バリアントは2〜3個にしてください");
  if (variants.some((v) => !v.directive && !v.subjectTemplate)) throw new Error("各バリアントに書き方の指示か件名テンプレを入れてください");
  if (runningExperiment(input.businessId, stepKey)) throw new Error(`この事業の ${stepKey} では別の実験が実行中です。先に停止してください`);
  const id = randomUUID();
  const keyed: Variant[] = variants.map((v, i) => ({ ...v, key: String.fromCharCode(65 + i), label: v.label || `案${String.fromCharCode(65 + i)}` }));
  db()
    .prepare("INSERT INTO experiments (id, business_id, step_key, name, status, variants, min_sample, created_at) VALUES (?,?,?,?, 'running', ?, ?, ?)")
    .run(
      id,
      input.businessId,
      stepKey,
      input.name.trim() || "無題の実験",
      JSON.stringify(keyed),
      Math.max(10, Math.min(100_000, Math.round(input.minSample ?? DEFAULT_MIN_SAMPLE))),
      input.at ?? new Date().toISOString(),
    );
  return getExperiment(id)!;
}

export function stopExperiment(id: string, note = "手動で停止") {
  db().prepare("UPDATE experiments SET status='stopped', note=?, concluded_at=? WHERE id=? AND status='running'").run(note, new Date().toISOString(), id);
  statsCache.delete(id);
}

/** 勝者を確定する（手動・自動共通）。以後この事業×ステップの既定の書き方になる。 */
export function concludeExperiment(id: string, winner: string, metric: ExperimentMetric, note = "") {
  const exp = getExperiment(id);
  if (!exp) throw new Error("実験が見つかりません");
  if (!exp.variants.some((v) => v.key === winner)) throw new Error("勝者のバリアントが見つかりません");
  db()
    .prepare("UPDATE experiments SET status='concluded', winner=?, winner_metric=?, note=?, concluded_at=? WHERE id=?")
    .run(winner, metric, note, new Date().toISOString(), id);
  statsCache.delete(id);
}

/** 終了した実験の勝者（＝既定の書き方）。最新のものを使う。 */
export function winnerDefault(businessId: string, stepKey: string): { experiment: Experiment; variant: Variant } | null {
  const r = db()
    .prepare("SELECT * FROM experiments WHERE business_id=? AND step_key=? AND status='concluded' AND winner IS NOT NULL ORDER BY concluded_at DESC LIMIT 1")
    .get(businessId, stepKey) as Row | undefined;
  if (!r) return null;
  const experiment = toExp(r);
  const variant = experiment.variants.find((v) => v.key === experiment.winner);
  return variant ? { experiment, variant } : null;
}

export function getAssignment(outboxId: string): { experimentId: string; variant: string; mode: string } | null {
  const r = db().prepare("SELECT * FROM experiment_assignments WHERE outbox_id=?").get(outboxId) as Row | undefined;
  return r ? { experimentId: s(r.experiment_id), variant: s(r.variant), mode: s(r.mode) } : null;
}

/* ------------------------------ randomness ------------------------------ */

/** 文字列から 32bit の種（決定論的） */
export function hash32(text: string): number {
  return createHash("sha256").update(text).digest().readUInt32BE(0);
}

/** 種つき乱数（mulberry32） */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Gamma(shape, 1)（Marsaglia–Tsang） */
function gamma(shape: number, rng: () => number): number {
  if (shape < 1) return gamma(shape + 1, rng) * Math.pow(rng() || 1e-12, 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do {
      x = normal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function betaSample(a: number, b: number, rng: () => number): number {
  const x = gamma(a, rng);
  const y = gamma(b, rng);
  return x / (x + y);
}

/** 各バリアントが最良である確率（Beta(1+成功, 1+失敗) のモンテカルロ。種固定で決定論的） */
export function probabilityBest(arms: { successes: number; trials: number }[], seed = 1, draws = MC_DRAWS): number[] {
  if (!arms.length) return [];
  const rng = seededRng(seed);
  const wins = arms.map(() => 0);
  for (let i = 0; i < draws; i++) {
    let best = -1,
      bestIdx = 0;
    arms.forEach((a, j) => {
      const x = betaSample(1 + a.successes, 1 + Math.max(0, a.trials - a.successes), rng);
      if (x > best) (best = x), (bestIdx = j);
    });
    wins[bestIdx]++;
  }
  return wins.map((w) => w / draws);
}

/* --------------------------------- stats --------------------------------- */

const STATS_TTL_MS = 60_000;
const statsCache = new Map<string, { at: number; stats: ExperimentStats }>();

/** テスト・画面の「再計算」用 */
export function clearExperimentCache() {
  statsCache.clear();
}

/**
 * バリアントごとの成果。送信済みのアイテムを分母に、送信後のそのリードからの返信（自動応答を除く）と
 * アポ（キャンセル以外）を数える（リード単位のラストタッチではなく「この実験のタッチ以降」の成果）。
 */
export function experimentStats(exp: Experiment, opts: { fresh?: boolean } = {}): ExperimentStats {
  const hit = statsCache.get(exp.id);
  if (!opts.fresh && hit && Date.now() - hit.at < STATS_TTL_MS) return hit.stats;
  const rows = db()
    .prepare(
      `SELECT ea.variant AS variant, COUNT(*) AS assigned,
              SUM(CASE WHEN o.status='sent' AND o.sent_at IS NOT NULL THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN o.status='sent' AND o.sent_at IS NOT NULL AND EXISTS (
                    SELECT 1 FROM inbound_messages m WHERE m.lead_id=o.lead_id AND m.received_at>=o.sent_at AND m.intent!='auto_reply'
                  ) THEN 1 ELSE 0 END) AS replies,
              SUM(CASE WHEN o.status='sent' AND o.sent_at IS NOT NULL AND EXISTS (
                    SELECT 1 FROM appointments a WHERE a.lead_id=o.lead_id AND a.created_at>=o.sent_at AND a.status!='canceled'
                  ) THEN 1 ELSE 0 END) AS appts
         FROM experiment_assignments ea JOIN outbox o ON o.id=ea.outbox_id
        WHERE ea.experiment_id=? GROUP BY ea.variant`,
    )
    .all(exp.id) as Row[];
  const by = new Map(rows.map((r) => [s(r.variant), r]));
  const base = exp.variants.map((v) => {
    const r = by.get(v.key);
    const sent = Number(r?.sent) || 0;
    const replies = Number(r?.replies) || 0;
    const appointments = Number(r?.appts) || 0;
    return {
      key: v.key,
      label: v.label,
      assigned: Number(r?.assigned) || 0,
      sent,
      replies,
      appointments,
      replyRate: sent ? replies / sent : 0,
      apptRate: sent ? appointments / sent : 0,
      pBest: 0,
    };
  });
  const totalAppts = base.reduce((a, v) => a + v.appointments, 0);
  const metric: ExperimentMetric = totalAppts >= APPT_METRIC_MIN ? "appointment" : "reply";
  const p = probabilityBest(
    base.map((v) => ({ successes: metric === "appointment" ? v.appointments : v.replies, trials: v.sent })),
    hash32(`pbest:${exp.id}`),
  );
  base.forEach((v, i) => (v.pBest = p[i] ?? 0));
  const totalSent = base.reduce((a, v) => a + v.sent, 0);
  const leaderIdx = p.length ? p.indexOf(Math.max(...p)) : -1;
  const leader = totalSent > 0 && leaderIdx >= 0 ? base[leaderIdx].key : null;
  const minSent = base.length ? Math.min(...base.map((v) => v.sent)) : 0;
  const top = leaderIdx >= 0 ? p[leaderIdx] : 0;
  const successes = base.reduce((a, v) => a + (metric === "appointment" ? v.appointments : v.replies), 0);
  // Thompson は負け筋への配分を絞るので、「合計がバリアント数×最小サンプル」かつ「全案がウォームアップ以上」を条件にする
  const needTotal = exp.minSample * base.length;
  const sampleOk = totalSent >= needTotal && minSent >= Math.min(WARMUP_PER_VARIANT, exp.minSample);
  const readyToConclude = exp.status === "running" && sampleOk && successes > 0 && top >= CONCLUDE_PROB;
  const metricLabel = metric === "appointment" ? "アポ率" : "返信率（アポがまだ少ないため代用）";
  const reason =
    !sampleOk
      ? `サンプル待ち（合計 ${totalSent}/${needTotal} 通・最少の案 ${minSent} 通）`
      : successes === 0
        ? "まだ成果（返信・アポ）がありません"
        : top >= CONCLUDE_PROB
          ? `${metricLabel}で案${leader}が最良である確率 ${(top * 100).toFixed(1)}%`
          : `${metricLabel}で差がまだはっきりしません（最良確率 ${(top * 100).toFixed(1)}% < ${CONCLUDE_PROB * 100}%）`;
  const stats: ExperimentStats = { experimentId: exp.id, metric, totalSent, variants: base, leader, readyToConclude, reason };
  statsCache.set(exp.id, { at: Date.now(), stats });
  return stats;
}

/* ------------------------------- assignment ------------------------------- */

/**
 * アイテムにバリアントを割り当てる（既に割当があればそれを返す）。
 * 序盤（各バリアントの送信が WARMUP_PER_VARIANT 未満、または成果ゼロ）はハッシュで均等に、以後は Thompson サンプリング。
 * どちらも outbox_id から決まる乱数を使うので、同じアイテム・同じデータなら同じ結果になる。
 */
export function assignVariant(exp: Experiment, outboxId: string, opts: { at?: string } = {}): { variant: Variant; mode: "hash" | "thompson" } {
  const prev = getAssignment(outboxId);
  if (prev && prev.experimentId === exp.id) {
    const v = exp.variants.find((x) => x.key === prev.variant);
    if (v) return { variant: v, mode: prev.mode === "thompson" ? "thompson" : "hash" };
  }
  const n = exp.variants.length;
  const stats = experimentStats(exp);
  const successes = stats.variants.reduce((a, v) => a + (stats.metric === "appointment" ? v.appointments : v.replies), 0);
  const warm = stats.variants.every((v) => v.sent >= WARMUP_PER_VARIANT) && successes > 0;
  let idx: number;
  let mode: "hash" | "thompson";
  if (!warm) {
    idx = hash32(`${exp.id}:${outboxId}`) % n;
    mode = "hash";
  } else {
    const rng = seededRng(hash32(`ts:${exp.id}:${outboxId}`));
    let best = -1;
    idx = 0;
    stats.variants.forEach((v, j) => {
      const succ = stats.metric === "appointment" ? v.appointments : v.replies;
      const x = betaSample(1 + succ, 1 + Math.max(0, v.sent - succ), rng);
      if (x > best) (best = x), (idx = j);
    });
    mode = "thompson";
  }
  const variant = exp.variants[idx];
  db()
    .prepare(
      "INSERT INTO experiment_assignments (outbox_id, experiment_id, variant, mode, assigned_at) VALUES (?,?,?,?,?) ON CONFLICT(outbox_id) DO UPDATE SET experiment_id=excluded.experiment_id, variant=excluded.variant, mode=excluded.mode, assigned_at=excluded.assigned_at",
    )
    .run(outboxId, exp.id, variant.key, mode, opts.at ?? new Date().toISOString());
  return { variant, mode };
}

/* ------------------------------ auto conclude ------------------------------ */

/** 実行中の実験のうち、条件を満たしたものの勝者を確定する。確定した件数を返す。 */
export function autoConcludeExperiments(businessId?: string): { concluded: { id: string; name: string; winner: string; reason: string }[] } {
  const concluded: { id: string; name: string; winner: string; reason: string }[] = [];
  for (const exp of listExperiments({ businessId, status: "running" })) {
    const st = experimentStats(exp, { fresh: true });
    if (st.readyToConclude && st.leader) {
      concludeExperiment(exp.id, st.leader, st.metric, `自動判定: ${st.reason}`);
      concluded.push({ id: exp.id, name: exp.name, winner: st.leader, reason: st.reason });
    }
  }
  return { concluded };
}

const lastAutoCheck = new Map<string, number>();

/* ------------------------------- writer hook ------------------------------- */

/**
 * ライター用: このアイテムに適用する書き方（実行中の実験のバリアント、なければ終了した実験の勝者）。
 * 実験の対象なら割当を記録する。対象外なら null。
 */
export function experimentVariantFor(item: { id: string; stepKey: string }, lead: { businessId: string }): AppliedVariant | null {
  // 自動判定はライター実行時に事業ごと10分に1回だけ
  const last = lastAutoCheck.get(lead.businessId) ?? 0;
  if (Date.now() - last > 10 * 60_000) {
    lastAutoCheck.set(lead.businessId, Date.now());
    try {
      autoConcludeExperiments(lead.businessId);
    } catch {
      /* 判定失敗は清書を止めない */
    }
  }
  const exp = runningExperiment(lead.businessId, item.stepKey);
  if (exp && exp.variants.length >= 2) {
    const { variant, mode } = assignVariant(exp, item.id);
    return { experimentId: exp.id, experimentName: exp.name, variant, fromWinner: false, mode };
  }
  const w = winnerDefault(lead.businessId, item.stepKey);
  if (w) return { experimentId: w.experiment.id, experimentName: w.experiment.name, variant: w.variant, fromWinner: true, mode: "winner" };
  return null;
}

/** ライターのプロンプトに足す指示ブロック */
export function variantPromptBlock(v: AppliedVariant | null): string {
  if (!v) return "";
  const lines = [`\n# 書き方の指定（${v.fromWinner ? "検証で効果が高かった書き方" : "A/Bテスト中"}・必ず守る）`];
  if (v.variant.directive) lines.push(v.variant.directive);
  if (v.variant.subjectTemplate) lines.push(`件名はこの形にする: ${v.variant.subjectTemplate}（{…} は宛先・事業の情報で埋める。埋められない場合は同じ趣旨で書く）`);
  return lines.join("\n");
}

/**
 * 件名テンプレを差し込む。埋められない差し込み項目があれば null（＝安全に適用できない）。
 */
export function fillSubjectTemplate(
  template: string,
  ctx: { company: string; type?: string; area?: string; businessName?: string; hook?: string },
): string | null {
  if (!template.trim()) return null;
  const map: Record<string, string> = {
    会社名: ctx.company,
    業種: ctx.type ?? "",
    エリア: ctx.area ?? "",
    事業名: ctx.businessName ?? "",
    フック商材: ctx.hook ?? "",
  };
  let ok = true;
  const out = template.replace(/\{([^{}]+)\}/g, (_, k: string) => {
    const v = (map[k.trim()] ?? "").trim();
    if (!v) ok = false;
    return v;
  });
  if (!ok || /[{}]/.test(out)) return null;
  const t = out.replace(/\s+/g, " ").trim();
  return t || null;
}
