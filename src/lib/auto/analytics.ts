/**
 * 営業ファネル分析（読み取り専用）。
 *  - 期間内に起きた件数で集計する（イベント基準）: 新規リード → 調査済み(verified=yes) → 接触(メール/フォーム/LINE送信)
 *    → 返信（自動応答を除く） → アポ（キャンセル除く） → 実施済み。
 *  - 返信・アポは「それ以前の最後の接触（ラストタッチ）」に帰属させ、チャネル・ステップ・送信曜日/時刻(JST) などの内訳を出す。
 *    接触には架電（call_logs）も含める（架電で取れたアポは架電に帰属）。
 *  - アポの日次推移と、設定の月間目標から引いた目標ペース線。
 * どのテーブルも書き換えない。
 */
import { cache } from "react";
import { autoDb, getSettings, goalHasOrders, monthStartJst, CALL_OUTCOME_LABEL, type CallOutcome } from "./store";
import { clickTotals, orderTotals } from "./orders";
import { BUSINESSES } from "../businesses";
import { SEQUENCE } from "../sequences";

/* ------------------------------- types ------------------------------- */

export type PeriodKind = "month" | "30d" | "custom";

export interface Period {
  kind: PeriodKind;
  from: string; // ISO（含む）
  to: string; // ISO（含まない）
  label: string;
}

export type Dimension = "channel" | "step" | "type" | "area" | "city" | "rank" | "source" | "importJob" | "weekday" | "hour";

export const DIMENSION_LABEL: Record<Dimension, string> = {
  channel: "チャネル",
  step: "ステップ",
  type: "業種",
  area: "都道府県",
  city: "市区町村",
  rank: "ランク",
  source: "獲得元",
  importJob: "取込ジョブ",
  weekday: "送信曜日（JST）",
  hour: "送信時刻（JST）",
};

export interface SegmentRow {
  key: string;
  label: string;
  sends: number; // 期間内の接触数
  leads: number; // 期間内に接触したリード数（重複なし）
  replies: number; // 期間内の返信（ラストタッチ帰属）
  appointments: number; // 期間内のアポ（ラストタッチ帰属）
  replyRate: number; // replies / leads
  apptRate: number; // appointments / leads
}

export interface FunnelStage {
  key: "leads" | "researched" | "contacted" | "replied" | "appointment" | "done" | "clicked" | "ordered";
  label: string;
  value: number;
}

export interface PacePoint {
  date: string; // YYYY-MM-DD（JST）
  appointments: number;
  cumulative: number;
  pace: number; // 目標ペース（累計）
}

export interface AnalyticsReport {
  businessId: string | null;
  period: Period;
  funnel: FunnelStage[];
  kpi: {
    appointments: number;
    targetMonthly: number;
    paceTarget: number; // 期間末時点の目標累計
    projectedMonth: number | null; // 今月の着地見込み（期間=今月のときのみ）
    sends: number;
    sendsPerAppointment: number | null;
    replyToAppointment: number | null; // アポ / 返信リード
    contactToReply: number | null;
    /** 注文がゴールの事業（全体表示なら注文事業の合計）。無ければ null */
    orders: { clickedLeads: number; clicks: number; orders: number; amount: number; target: number } | null;
  };
  breakdowns: Record<Dimension, SegmentRow[]>;
  series: PacePoint[];
  calls: { outcome: CallOutcome; label: string; count: number }[];
}

/* ------------------------------- period ------------------------------- */

const DAY = 86_400_000;
const JST = 9 * 3_600_000;

/** ISO → JST の日付文字列 */
export function jstDate(iso: string | number | Date): string {
  const t = new Date(typeof iso === "string" ? iso : iso).getTime() + JST;
  return new Date(t).toISOString().slice(0, 10);
}

export function jstHour(iso: string): number {
  return new Date(new Date(iso).getTime() + JST).getUTCHours();
}

export function jstWeekday(iso: string): number {
  return new Date(new Date(iso).getTime() + JST).getUTCDay();
}

const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];

/** YYYY-MM-DD（JST）の 0時 を ISO で */
function jstDayStart(ymd: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t - JST).toISOString() : null;
}

export function resolvePeriod(input: { kind?: string; from?: string; to?: string } = {}, now = new Date()): Period {
  const kind: PeriodKind = input.kind === "30d" || input.kind === "custom" ? input.kind : "month";
  if (kind === "custom") {
    const f = jstDayStart(input.from ?? "");
    const tStart = jstDayStart(input.to ?? "");
    if (f && tStart && f <= tStart) {
      return { kind, from: f, to: new Date(Date.parse(tStart) + DAY).toISOString(), label: `${input.from} 〜 ${input.to}` };
    }
  }
  if (kind === "30d" || kind === "custom") {
    return { kind: "30d", from: new Date(now.getTime() - 30 * DAY).toISOString(), to: now.toISOString(), label: "直近30日" };
  }
  return { kind: "month", from: monthStartJst(now), to: now.toISOString(), label: `今月（${jstDate(now).slice(0, 7)}）` };
}

/* -------------------------------- data -------------------------------- */

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

interface LeadInfo {
  id: string;
  businessId: string;
  source: string;
  createdAt: string;
  meta: Record<string, string | number>;
}

export interface Touch {
  id: string;
  leadId: string;
  channel: string; // email | form | line | call
  stepKey: string; // A1… / 架電は "call"
  at: string;
}

interface Dataset {
  leads: Map<string, LeadInfo>;
  touches: Touch[]; // at 昇順
  touchesByLead: Map<string, Touch[]>;
  replies: { leadId: string; at: string }[];
  appointments: { id: string; leadId: string; at: string; status: string; source: string }[];
  calls: { leadId: string; outcome: string; at: string }[];
}

function parseMeta(v: unknown): Record<string, string | number> {
  try {
    return JSON.parse(s(v) || "{}");
  } catch {
    return {};
  }
}

/**
 * 対象事業（null=全体）のデータを読む。to 以前のものだけ（ラストタッチ判定のため from より前も読む）。
 * 性能: 1回の画面描画（React のリクエスト）の中では同じ (businessId, to) を1回だけ読む（学習ヒント等で何度も呼ばれるため）。
 * 画面の外（サイクル・テスト）では毎回読む。
 */
const loadDataset = cache((businessId: string | null, to: string): Dataset => loadDatasetUncached(businessId, to));

function loadDatasetUncached(businessId: string | null, to: string): Dataset {
  const d = autoDb();
  const bizWhere = businessId ? "AND l.business_id=?" : "";
  const bizArgs = businessId ? [businessId] : [];
  const leads = new Map<string, LeadInfo>();
  for (const r of d.prepare(`SELECT l.id, l.business_id, l.source, l.created_at, l.meta FROM leads l WHERE 1=1 ${bizWhere}`).all(...bizArgs) as Row[]) {
    leads.set(s(r.id), { id: s(r.id), businessId: s(r.business_id), source: s(r.source), createdAt: s(r.created_at), meta: parseMeta(r.meta) });
  }
  const touches: Touch[] = [];
  for (const r of d
    .prepare(
      `SELECT o.id, o.lead_id, o.channel, o.step_key, o.sent_at FROM outbox o JOIN leads l ON l.id=o.lead_id
        WHERE o.status='sent' AND o.sent_at IS NOT NULL AND o.sent_at<? AND o.channel IN ('email','form','line') ${bizWhere}`,
    )
    .all(to, ...bizArgs) as Row[]) {
    touches.push({ id: s(r.id), leadId: s(r.lead_id), channel: s(r.channel), stepKey: s(r.step_key), at: s(r.sent_at) });
  }
  const calls: Dataset["calls"] = [];
  for (const r of d
    .prepare(`SELECT c.id, c.lead_id, c.outcome, c.created_at FROM call_logs c JOIN leads l ON l.id=c.lead_id WHERE c.created_at<? ${bizWhere}`)
    .all(to, ...bizArgs) as Row[]) {
    calls.push({ leadId: s(r.lead_id), outcome: s(r.outcome), at: s(r.created_at) });
    touches.push({ id: `call:${s(r.id)}`, leadId: s(r.lead_id), channel: "call", stepKey: "call", at: s(r.created_at) });
  }
  // ISO 時刻の文字列なので単純比較で同じ順（localeCompare は数万件で遅い）
  touches.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const touchesByLead = new Map<string, Touch[]>();
  for (const t of touches) {
    const arr = touchesByLead.get(t.leadId) ?? [];
    arr.push(t);
    touchesByLead.set(t.leadId, arr);
  }
  const replies = (
    d
      .prepare(
        `SELECT m.lead_id, m.received_at FROM inbound_messages m JOIN leads l ON l.id=m.lead_id
          WHERE m.intent!='auto_reply' AND m.received_at<? ${bizWhere}`,
      )
      .all(to, ...bizArgs) as Row[]
  ).map((r) => ({ leadId: s(r.lead_id), at: s(r.received_at) }));
  const appointments = (
    d
      .prepare(`SELECT id, lead_id, created_at, status, source FROM appointments WHERE created_at<? ${businessId ? "AND business_id=?" : ""}`)
      .all(to, ...bizArgs) as Row[]
  ).map((r) => ({ id: s(r.id), leadId: s(r.lead_id), at: s(r.created_at), status: s(r.status), source: s(r.source) }));
  return { leads, touches, touchesByLead, replies, appointments, calls };
}

/** at より前の最後の接触（同時刻も含む） */
export function lastTouchBefore(list: Touch[] | undefined, at: string): Touch | null {
  if (!list) return null;
  let found: Touch | null = null;
  for (const t of list) {
    if (t.at <= at) found = t;
    else break;
  }
  return found;
}

/** アポのラストタッチ帰属（期間内のアポ） */
export function attributeAppointments(opts: { businessId?: string | null; period: Period }): { appointmentId: string; leadId: string; touch: Touch | null }[] {
  const ds = loadDataset(opts.businessId ?? null, opts.period.to);
  return ds.appointments
    .filter((a) => a.status !== "canceled" && a.at >= opts.period.from)
    .map((a) => ({ appointmentId: a.id, leadId: a.leadId, touch: lastTouchBefore(ds.touchesByLead.get(a.leadId), a.at) }));
}

/* ------------------------------ dimensions ------------------------------ */

const CHANNEL_LABEL: Record<string, string> = { email: "メール", form: "問い合わせフォーム", line: "LINE", call: "架電", none: "接触記録なし" };
const SOURCE_LABEL: Record<string, string> = { booking: "予約ページ", email_reply: "メール返信", line: "LINE", call: "架電", form: "フォーム", manual: "手入力" };

const metaStr = (lead: LeadInfo | undefined, k: string) => String(lead?.meta[k] ?? "").trim();

/**
 * 次元ごとのキー。touch が null（接触記録なし）のときは、リード属性の次元はリードから、接触の次元は "none"。
 * 曜日・時刻はメッセージ送信の時刻なので、架電は対象外（null）。
 */
function keyOf(dim: Dimension, lead: LeadInfo | undefined, touch: Touch | null): string | null {
  switch (dim) {
    case "channel":
      return touch ? touch.channel : "none";
    case "step":
      return touch ? touch.stepKey : "none";
    case "type":
      return metaStr(lead, "type") || "(不明)";
    case "area":
      return metaStr(lead, "area") || "(不明)";
    case "city": {
      const a = metaStr(lead, "area");
      const c = metaStr(lead, "city");
      return c ? `${a}${c}` : a || "(不明)";
    }
    case "rank":
      return metaStr(lead, "rank") || "(未調査)";
    case "source":
      return lead?.source || "(不明)";
    case "importJob":
      return metaStr(lead, "importJob") || "(取込以外)";
    case "weekday":
      return touch && touch.channel !== "call" ? String(jstWeekday(touch.at)) : null;
    case "hour":
      return touch && touch.channel !== "call" ? String(jstHour(touch.at)) : null;
  }
}

function labelOf(dim: Dimension, key: string): string {
  if (dim === "channel") return CHANNEL_LABEL[key] ?? key;
  if (dim === "step") {
    if (key === "call") return "架電";
    if (key === "none") return "接触記録なし";
    const st = SEQUENCE.find((x) => x.key === key);
    return st ? `${key} ${st.label}` : key;
  }
  if (dim === "weekday") return `${WEEKDAY[Number(key)] ?? key}曜`;
  if (dim === "hour") return `${key}時台`;
  return key;
}

function sortRows(dim: Dimension, rows: SegmentRow[]): SegmentRow[] {
  if (dim === "hour" || dim === "weekday") return rows.sort((a, b) => Number(a.key) - Number(b.key));
  if (dim === "step") return rows.sort((a, b) => a.key.localeCompare(b.key));
  return rows.sort((a, b) => b.appointments - a.appointments || b.leads - a.leads || a.key.localeCompare(b.key));
}

const ALL_DIMS: Dimension[] = ["channel", "step", "type", "area", "city", "rank", "source", "importJob", "weekday", "hour"];

/** 期間内の接触・返信・アポと、返信・アポのラストタッチ（全次元で共通なので1回だけ求める） */
interface Prepared {
  touches: Touch[];
  replies: { lead: LeadInfo | undefined; touch: Touch | null }[];
  appts: { lead: LeadInfo | undefined; touch: Touch | null }[];
}

function prepare(ds: Dataset, period: Period): Prepared {
  const inP = (at: string) => at >= period.from && at < period.to;
  return {
    touches: ds.touches.filter((t) => inP(t.at)),
    replies: ds.replies
      .filter((r) => inP(r.at) && ds.leads.has(r.leadId))
      .map((r) => ({ lead: ds.leads.get(r.leadId), touch: lastTouchBefore(ds.touchesByLead.get(r.leadId), r.at) })),
    appts: ds.appointments
      .filter((ap) => inP(ap.at) && ap.status !== "canceled")
      .map((ap) => ({ lead: ds.leads.get(ap.leadId), touch: lastTouchBefore(ds.touchesByLead.get(ap.leadId), ap.at) })),
  };
}

function computeBreakdown(ds: Dataset, period: Period, dim: Dimension, prep: Prepared = prepare(ds, period)): SegmentRow[] {
  const acc = new Map<string, { sends: number; leads: Set<string>; replies: number; appts: number }>();
  const get = (k: string) => {
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { sends: 0, leads: new Set(), replies: 0, appts: 0 }));
    return a;
  };
  for (const t of prep.touches) {
    const k = keyOf(dim, ds.leads.get(t.leadId), t);
    if (k == null) continue;
    const a = get(k);
    a.sends++;
    a.leads.add(t.leadId);
  }
  for (const r of prep.replies) {
    const k = keyOf(dim, r.lead, r.touch);
    if (k != null) get(k).replies++;
  }
  for (const ap of prep.appts) {
    const k = keyOf(dim, ap.lead, ap.touch);
    if (k != null) get(k).appts++;
  }
  const rows: SegmentRow[] = [...acc.entries()].map(([key, a]) => ({
    key,
    label: labelOf(dim, key),
    sends: a.sends,
    leads: a.leads.size,
    replies: a.replies,
    appointments: a.appts,
    replyRate: a.leads.size ? a.replies / a.leads.size : 0,
    apptRate: a.leads.size ? a.appts / a.leads.size : 0,
  }));
  return sortRows(dim, rows);
}

/** 単独の内訳（learning.ts からも使う） */
export function breakdown(opts: { businessId?: string | null; period: Period; dim: Dimension }): SegmentRow[] {
  return computeBreakdown(loadDataset(opts.businessId ?? null, opts.period.to), opts.period, opts.dim);
}

/* -------------------------------- report -------------------------------- */

function monthlyTarget(businessId: string | null): number {
  const st = getSettings();
  if (businessId) return st.targets[businessId]?.monthlyAppointments ?? 0;
  return st.groupMonthlyTarget;
}

function daysInMonthOf(ymd: string): number {
  const [y, m] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function getAnalytics(opts: { businessId?: string | null; period: Period; now?: Date }): AnalyticsReport {
  const businessId = opts.businessId || null;
  const { period } = opts;
  const ds = loadDataset(businessId, period.to);
  const inP = (at: string) => at >= period.from && at < period.to;

  const createdIn = [...ds.leads.values()].filter((l) => inP(l.createdAt));
  const researched = createdIn.filter((l) => l.meta.verified === "yes").length;
  const contacted = new Set(ds.touches.filter((t) => t.channel !== "call" && inP(t.at)).map((t) => t.leadId));
  const replied = new Set(ds.replies.filter((r) => inP(r.at)).map((r) => r.leadId));
  const appts = ds.appointments.filter((a) => inP(a.at) && a.status !== "canceled");
  const done = appts.filter((a) => a.status === "done").length;
  const sends = ds.touches.filter((t) => t.channel !== "call" && inP(t.at)).length;

  const funnel: FunnelStage[] = [
    { key: "leads", label: "新規リード", value: createdIn.length },
    { key: "researched", label: "調査済み", value: researched },
    { key: "contacted", label: "接触（送信）", value: contacted.size },
    { key: "replied", label: "返信", value: replied.size },
    { key: "appointment", label: "アポ", value: appts.length },
    { key: "done", label: "実施済み", value: done },
  ];

  // 注文がゴールの事業: 注文リンクを開いた → 注文 の段を足す（SQL で件数だけ数える）
  const st = getSettings();
  const orderBizIds = businessId
    ? goalHasOrders(st.targets[businessId]?.goal) ? [businessId] : []
    : BUSINESSES.filter((b) => !b.draft && goalHasOrders(st.targets[b.id]?.goal)).map((b) => b.id);
  let orderKpi: AnalyticsReport["kpi"]["orders"] = null;
  if (orderBizIds.length) {
    const range = { since: period.from, until: period.to };
    const c = businessId ? clickTotals({ ...range, businessId }) : clickTotals(range);
    const o = businessId ? orderTotals({ ...range, businessId }) : orderTotals(range);
    orderKpi = {
      clickedLeads: c.leads,
      clicks: c.clicks,
      orders: o.orders,
      amount: o.amount,
      target: orderBizIds.reduce((a, id) => a + (st.targets[id]?.monthlyOrders ?? 0), 0),
    };
    funnel.push({ key: "clicked", label: "注文リンクを開いた", value: c.leads }, { key: "ordered", label: "注文", value: o.orders });
  }

  // 日次推移と目標ペース
  const target = monthlyTarget(businessId);
  const perDay = new Map<string, number>();
  for (const a of appts) perDay.set(jstDate(a.at), (perDay.get(jstDate(a.at)) ?? 0) + 1);
  const series: PacePoint[] = [];
  const startDay = jstDate(period.from);
  const endDay = jstDate(new Date(Date.parse(period.to) - 1));
  let cum = 0,
    pace = 0;
  for (let t = Date.parse(`${startDay}T00:00:00Z`); ; t += DAY) {
    const ymd = new Date(t).toISOString().slice(0, 10);
    if (ymd > endDay || series.length > 400) break;
    const n = perDay.get(ymd) ?? 0;
    cum += n;
    pace += target / daysInMonthOf(ymd);
    series.push({ date: ymd, appointments: n, cumulative: cum, pace: Math.round(pace * 10) / 10 });
  }

  let projectedMonth: number | null = null;
  if (period.kind === "month") {
    const now = opts.now ?? new Date(period.to);
    const elapsed = Math.max(1, (now.getTime() - Date.parse(period.from)) / DAY);
    projectedMonth = Math.round((appts.length / elapsed) * daysInMonthOf(jstDate(now)));
  }

  const callCounts = new Map<string, number>();
  for (const c of ds.calls) if (inP(c.at)) callCounts.set(c.outcome, (callCounts.get(c.outcome) ?? 0) + 1);
  const calls = (Object.keys(CALL_OUTCOME_LABEL) as CallOutcome[]).map((o) => ({ outcome: o, label: CALL_OUTCOME_LABEL[o], count: callCounts.get(o) ?? 0 }));

  const prep = prepare(ds, period); // 期間内の接触・ラストタッチは全次元で共通（次元ごとに求め直さない）
  const breakdowns = Object.fromEntries(ALL_DIMS.map((dim) => [dim, computeBreakdown(ds, period, dim, prep)])) as Record<Dimension, SegmentRow[]>;

  return {
    businessId,
    period,
    funnel,
    kpi: {
      appointments: appts.length,
      targetMonthly: target,
      paceTarget: series.length ? series[series.length - 1].pace : 0,
      projectedMonth,
      sends,
      sendsPerAppointment: appts.length ? Math.round((sends / appts.length) * 10) / 10 : null,
      replyToAppointment: replied.size ? appts.length / replied.size : null,
      contactToReply: contacted.size ? replied.size / contacted.size : null,
      orders: orderKpi,
    },
    breakdowns,
    series,
    calls,
  };
}

export const APPOINTMENT_SOURCE_LABEL = SOURCE_LABEL;

/** 画面の事業セレクタ用（下書きの事業を除く） */
export function analyticsBusinesses(): { id: string; name: string }[] {
  return BUSINESSES.filter((b) => !b.draft).map((b) => ({ id: b.id, name: b.name }));
}
