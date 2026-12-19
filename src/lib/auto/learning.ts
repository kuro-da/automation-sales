/**
 * 学習ループ：どの業種・エリア・送信時刻がアポにつながっているかを、実績から計算する。
 *  - 率は平滑化（事業全体のアポ率を事前分布にした加重平均）し、最小サンプル未満の区分は採用しない。
 *  - scoutFocusHints(): 発掘（scout.ts）に「実績の良い業種・エリア」をヒントとして渡す。
 *  - bestSendHours(): 送信時刻の上位（送信側で将来使う。いまは公開のみ）。
 */
import { breakdown, type Dimension, type Period, type SegmentRow } from "./analytics";

export interface SegmentScore {
  key: string;
  label: string;
  n: number; // 分母（リード数、時刻はリード数）
  appointments: number;
  rawRate: number;
  smoothedRate: number;
  lift: number; // smoothedRate / 全体のアポ率
}

export interface LearningOptions {
  sinceDays?: number; // 何日分の実績を見るか（既定180日）
  minSample?: number; // 区分の最小リード数（既定20）
  priorWeight?: number; // 平滑化の強さ（既定20件ぶん）
  now?: Date;
}

const DAY = 86_400_000;
const UNKNOWN = new Set(["(不明)", "(未調査)", "(取込以外)", "none"]);

function windowPeriod(opts: LearningOptions): Period {
  const now = opts.now ?? new Date();
  const days = Math.max(7, Math.min(730, opts.sinceDays ?? 180));
  return { kind: "custom", from: new Date(now.getTime() - days * DAY).toISOString(), to: now.toISOString(), label: `直近${days}日` };
}

/** 区分ごとの平滑化アポ率（高い順） */
export function segmentScores(businessId: string, dim: Dimension, opts: LearningOptions = {}): SegmentScore[] {
  const rows: SegmentRow[] = breakdown({ businessId, period: windowPeriod(opts), dim });
  return scoreRows(rows, opts);
}

/** 内訳行を平滑化して並べる（テスト用にも公開） */
export function scoreRows(rows: SegmentRow[], opts: LearningOptions = {}): SegmentScore[] {
  const minSample = Math.max(1, opts.minSample ?? 20);
  const k = Math.max(0, opts.priorWeight ?? 20);
  const totalN = rows.reduce((a, r) => a + r.leads, 0);
  const totalA = rows.reduce((a, r) => a + r.appointments, 0);
  const base = totalN ? totalA / totalN : 0;
  return rows
    .filter((r) => !UNKNOWN.has(r.key) && r.leads >= minSample)
    .map((r) => {
      const smoothed = (r.appointments + k * base) / (r.leads + k || 1);
      return {
        key: r.key,
        label: r.label,
        n: r.leads,
        appointments: r.appointments,
        rawRate: r.leads ? r.appointments / r.leads : 0,
        smoothedRate: smoothed,
        lift: base > 0 ? smoothed / base : 0,
      };
    })
    .sort((a, b) => b.smoothedRate - a.smoothedRate || b.n - a.n);
}

/** 実績が平均以上で、アポが1件以上ある区分の上位 */
function winners(scores: SegmentScore[], top: number): SegmentScore[] {
  return scores.filter((x) => x.appointments > 0 && x.lift >= 1).slice(0, top);
}

export interface ScoutHints {
  industries: string[];
  areas: string[];
  detail: { industries: SegmentScore[]; areas: SegmentScore[] };
}

/** 発掘のヒント：アポ率の高い業種・エリア（市区町村、無ければ都道府県）の上位3つずつ */
export function scoutFocusHints(businessId: string, opts: LearningOptions = {}): ScoutHints {
  opts = { ...opts, now: opts.now ?? new Date() }; // 3つの内訳で同じ期間を使う（描画中は同じデータの読み込みを共有できる）
  const ind = winners(segmentScores(businessId, "type", opts), 3);
  const cities = winners(segmentScores(businessId, "city", opts), 3);
  const areas = cities.length ? cities : winners(segmentScores(businessId, "area", opts), 3);
  return { industries: ind.map((x) => x.key), areas: areas.map((x) => x.key), detail: { industries: ind, areas } };
}

/** scout のプロンプトに入れる文（ヒントが無ければ空文字） */
export function scoutHintText(businessId: string, opts: LearningOptions = {}): string {
  const h = scoutFocusHints(businessId, opts);
  if (!h.industries.length && !h.areas.length) return "";
  return [
    "実績からの手がかり（アポにつながりやすかった切り口。今回はこれに近い業種・エリアを優先して探す。ただし過去の検索語と同じ検索はしない）:",
    h.industries.length ? `- 業種: ${h.industries.join("、")}` : "",
    h.areas.length ? `- エリア: ${h.areas.join("、")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 送信時刻（JST・1時間枠）の上位。実績が足りなければ空配列。 */
export function bestSendHours(businessId: string, opts: LearningOptions & { top?: number } = {}): { hour: number; label: string; smoothedRate: number; n: number }[] {
  return winners(segmentScores(businessId, "hour", opts), Math.max(1, opts.top ?? 3)).map((x) => ({
    hour: Number(x.key),
    label: x.label,
    smoothedRate: x.smoothedRate,
    n: x.n,
  }));
}
