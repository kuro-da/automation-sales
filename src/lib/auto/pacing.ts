/**
 * マネージャー（とことんぶー）の逆算ロジック。
 * 月間アポ目標 → 残り営業日 → 実績の転換率（事前値でならす）→ 1日あたりの必要件数、を計算する。
 * 画面で「なぜこの件数か」を説明できるよう、使った数字はすべて Pace に入れて返す。
 */
import { BUSINESSES, getBusiness } from "../businesses";
import { countSentToday } from "../crm";
import { mailCapacityToday } from "./mailboxes";
import { countMonthOrders, countMonthOrdersByBusiness, countOrdersByBusiness } from "./orders";
import {
  autoDb,
  countMonthAppointments,
  countMonthAppointmentsByBusiness,
  defaultTarget,
  getSettings,
  goalHasAppointments,
  goalHasOrders,
  type AutoSettings,
  type GoalType,
} from "./store";

const DAY = 86_400_000;
const LOOKBACK_DAYS = 60;
const CALL_ATTEMPTS_PER_LEAD = 2;

/** 事前値（実績が少ないうちはこちらに寄る）。weight は「何件分の実績とみなすか」 */
export const PRIORS = {
  verify: { rate: 0.6, weight: 30, label: "新規候補 → 連絡先あり" },
  reply: { rate: 0.03, weight: 200, label: "初回配信 → 返信" },
  replyToAppt: { rate: 0.35, weight: 20, label: "返信 → アポ" },
  connect: { rate: 0.35, weight: 40, label: "架電 → 担当者につながる" },
  connectToAppt: { rate: 0.08, weight: 50, label: "通話 → アポ" },
} as const;

export type RateKey = keyof typeof PRIORS;

export interface Rate {
  key: RateKey;
  label: string;
  successes: number; // 直近60日の実績（分子）
  trials: number; // 直近60日の実績（分母）
  observed: number | null; // 実績だけの率（分母0なら null）
  prior: number;
  priorWeight: number;
  value: number; // 計画に使う率 = (実績成功 + 事前値×重み) / (実績分母 + 重み)
}

export type PaceStatus = "on-track" | "at-risk" | "behind";

export interface Pace {
  businessId: string;
  name: string;
  hex: string;
  enabled: boolean;
  primaryChannel: "email" | "line";
  /** 事業のゴール。target/actual は「成果」の数: appointment/reservation=アポ（予約）、order=注文、both=アポ＋注文 */
  goal: GoalType;
  conversionLabel: string;
  target: number;
  actual: number;
  /** アポ（予約）の内訳（order のときは目標0） */
  appointments: { target: number; actual: number; projected: number; status: PaceStatus };
  /** 注文の内訳（order/both のときだけ） */
  orders: { target: number; actual: number; projected: number; status: PaceStatus } | null;
  remaining: number;
  bizDaysTotal: number;
  bizDaysElapsed: number; // 今日より前の営業日
  bizDaysLeft: number; // 今日を含む残り営業日
  perDayNeeded: number; // 1営業日あたりに必要なアポ
  projected: number; // 今のペースのままの月末見込み
  status: PaceStatus;
  rates: Record<RateKey, Rate>;
  yields: { perFirstTouch: number; perCall: number }; // 1件あたりのアポ期待値
  caps: { mailPerBusiness: number | null; dailyScoutMax: number };
  daily: {
    newLeads: number; // 発掘すべき新規候補
    firstTouches: number; // 初回配信（email は自動送信、line は人が送信）
    calls: number; // 架電（人）
    apptsFromMessages: number; // 配信経由で見込むアポ/日
    apptsFromCalls: number; // 架電で補うアポ/日
  };
  why: string[];
}

export interface GroupPace {
  target: number;
  actual: number; // 今月のアポ（予約）合計
  projected: number;
  status: PaceStatus;
  orders?: number; // 今月の注文合計（注文がゴールの事業）
}

/* ------------------------------ 日付（JST） ------------------------------ */

function jstParts(now: Date) {
  const j = new Date(now.getTime() + 9 * 3_600_000);
  return { y: j.getUTCFullYear(), m: j.getUTCMonth(), d: j.getUTCDate() };
}

const isWeekday = (y: number, m: number, d: number) => {
  const w = new Date(Date.UTC(y, m, d)).getUTCDay();
  return w !== 0 && w !== 6;
};

/** 今月の営業日（月〜金。祝日は考慮しない） */
export function businessDays(now = new Date()) {
  const { y, m, d } = jstParts(now);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  let total = 0;
  let elapsed = 0;
  for (let i = 1; i <= last; i++) {
    if (!isWeekday(y, m, i)) continue;
    total++;
    if (i < d) elapsed++;
  }
  return { total, elapsed, left: total - elapsed };
}

/* ------------------------------ 実績の集計 ------------------------------ */

type Row = Record<string, string | number | null>;
const n = (r: Row | undefined, k = "n") => Number(r?.[k]) || 0;

function observed(businessId: string, since: string) {
  countSentToday("email"); // leads / outbox テーブルの初期化を保証する（crm 側の遅延初期化）
  const d = autoDb();
  const leads = d.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN email!='' OR phone!='' THEN 1 ELSE 0 END) AS c FROM leads WHERE business_id=? AND created_at>=?").get(businessId, since) as Row;
  const contacted = d
    .prepare(
      "SELECT COUNT(DISTINCT o.lead_id) AS n FROM outbox o JOIN leads l ON l.id=o.lead_id WHERE l.business_id=? AND o.status='sent' AND o.channel!='call' AND o.sent_at>=?",
    )
    .get(businessId, since) as Row;
  const replies = d
    .prepare(
      `SELECT COUNT(DISTINCT m.lead_id) AS n FROM inbound_messages m JOIN leads l ON l.id=m.lead_id
       WHERE l.business_id=? AND m.received_at>=?
         AND EXISTS (SELECT 1 FROM outbox o WHERE o.lead_id=m.lead_id AND o.status='sent' AND o.channel!='call')`,
    )
    .get(businessId, since) as Row;
  const msgAppts = d
    .prepare("SELECT COUNT(*) AS n FROM appointments WHERE business_id=? AND created_at>=? AND source!='call' AND status!='canceled'")
    .get(businessId, since) as Row;
  const calls = d
    .prepare(
      `SELECT COUNT(*) AS n,
              SUM(CASE WHEN c.outcome NOT IN ('absent','invalid') THEN 1 ELSE 0 END) AS c,
              SUM(CASE WHEN c.outcome='appointment' THEN 1 ELSE 0 END) AS a
       FROM call_logs c JOIN leads l ON l.id=c.lead_id WHERE l.business_id=? AND c.created_at>=?`,
    )
    .get(businessId, since) as Row;
  return {
    leads: n(leads),
    withContact: n(leads, "c"),
    contacted: n(contacted),
    replies: n(replies),
    msgAppts: n(msgAppts),
    calls: n(calls),
    connected: n(calls, "c"),
    callAppts: n(calls, "a"),
  };
}

type Observed = ReturnType<typeof observed>;

/**
 * observed() を全事業まとめて数える（事業ごとに同じ集計を繰り返さない。planAll 用）。
 * 各値は observed(businessId, since) と同じ定義。
 */
function observedAll(since: string): Map<string, Observed> {
  countSentToday("email");
  const d = autoDb();
  const out = new Map<string, Observed>();
  const get = (id: string) => {
    let o = out.get(id);
    if (!o) out.set(id, (o = { leads: 0, withContact: 0, contacted: 0, replies: 0, msgAppts: 0, calls: 0, connected: 0, callAppts: 0 }));
    return o;
  };
  for (const r of d
    .prepare("SELECT business_id AS b, COUNT(*) AS n, SUM(CASE WHEN email!='' OR phone!='' THEN 1 ELSE 0 END) AS c FROM leads WHERE created_at>=? GROUP BY business_id")
    .all(since) as Row[]) {
    const o = get(String(r.b));
    o.leads = n(r);
    o.withContact = n(r, "c");
  }
  for (const r of d
    .prepare(
      "SELECT l.business_id AS b, COUNT(DISTINCT o.lead_id) AS n FROM outbox o JOIN leads l ON l.id=o.lead_id WHERE o.status='sent' AND o.channel!='call' AND o.sent_at>=? GROUP BY l.business_id",
    )
    .all(since) as Row[])
    get(String(r.b)).contacted = n(r);
  for (const r of d
    .prepare(
      `SELECT l.business_id AS b, COUNT(DISTINCT m.lead_id) AS n FROM inbound_messages m JOIN leads l ON l.id=m.lead_id
       WHERE m.received_at>=? AND EXISTS (SELECT 1 FROM outbox o WHERE o.lead_id=m.lead_id AND o.status='sent' AND o.channel!='call')
       GROUP BY l.business_id`,
    )
    .all(since) as Row[])
    get(String(r.b)).replies = n(r);
  for (const r of d
    .prepare("SELECT business_id AS b, COUNT(*) AS n FROM appointments WHERE created_at>=? AND source!='call' AND status!='canceled' GROUP BY business_id")
    .all(since) as Row[])
    get(String(r.b)).msgAppts = n(r);
  for (const r of d
    .prepare(
      `SELECT l.business_id AS b, COUNT(*) AS n,
              SUM(CASE WHEN c.outcome NOT IN ('absent','invalid') THEN 1 ELSE 0 END) AS c,
              SUM(CASE WHEN c.outcome='appointment' THEN 1 ELSE 0 END) AS a
       FROM call_logs c JOIN leads l ON l.id=c.lead_id WHERE c.created_at>=? GROUP BY l.business_id`,
    )
    .all(since) as Row[]) {
    const o = get(String(r.b));
    o.calls = n(r);
    o.connected = n(r, "c");
    o.callAppts = n(r, "a");
  }
  return out;
}

const EMPTY_OBSERVED: Observed = { leads: 0, withContact: 0, contacted: 0, replies: 0, msgAppts: 0, calls: 0, connected: 0, callAppts: 0 };

function smooth(key: RateKey, successes: number, trials: number): Rate {
  const p = PRIORS[key];
  // 分子が分母を超える（返信→アポで、別経路のアポが混ざる等）ことがあるので丸める
  const s = Math.min(successes, trials);
  return {
    key,
    label: p.label,
    successes: s,
    trials,
    observed: trials > 0 ? s / trials : null,
    prior: p.rate,
    priorWeight: p.weight,
    value: (s + p.rate * p.weight) / (trials + p.weight),
  };
}

/* ------------------------------ 計画 ------------------------------ */

const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const r1 = (v: number) => Math.round(v * 10) / 10;

function statusOf(projected: number, target: number): PaceStatus {
  if (target <= 0 || projected >= target) return "on-track";
  if (projected >= target * 0.8) return "at-risk";
  return "behind";
}

interface Ctx {
  now: Date;
  settings: AutoSettings;
  days: ReturnType<typeof businessDays>;
  mailLimit: number;
  mailNote: string; // メール枠の内訳（why[] 用）
  formLimit: number;
  emailBusinesses: number;
  /** planAll で全事業ぶんを先にまとめて数えたもの（無ければ事業ごとに数える） */
  bulk?: {
    since: string;
    observed: Map<string, Observed>;
    monthAppointments: Record<string, number>;
    monthOrders: Record<string, number>;
    recentOrders: Record<string, number>;
  };
}

function context(now = new Date()): Ctx {
  const settings = getSettings();
  const emailBusinesses = BUSINESSES.filter((b) => !b.draft && settings.targets[b.id]?.enabled && b.primaryChannel === "email").length;
  const cap = mailCapacityToday(now);
  const mailNote = cap.pool
    ? `送信ボックス ${cap.active}/${cap.boxes.length} 個の合計 ${cap.boxTotal} 通${cap.warming ? `〔うち慣らし運転中 ${cap.warming} 個〕` : ""}${cap.ceiling != null && cap.ceiling < cap.boxTotal ? `・全体の天井 MAIL_DAILY_LIMIT ${cap.ceiling}` : ""}`
    : `MAIL_DAILY_LIMIT ${cap.total}（送信ボックス1個）`;
  return { now, settings, days: businessDays(now), mailLimit: cap.total, mailNote, formLimit: Math.max(0, Number(process.env.FORM_DAILY_LIMIT ?? 30) || 0), emailBusinesses: Math.max(1, emailBusinesses) };
}

function plan(businessId: string, ctx: Ctx): Pace {
  const biz = getBusiness(businessId);
  const t = ctx.settings.targets[businessId] ?? { ...defaultTarget(businessId), enabled: false, monthlyAppointments: 0, dailyScoutMax: 0 };
  const since = new Date(ctx.now.getTime() - LOOKBACK_DAYS * DAY).toISOString();
  const bulk = ctx.bulk && ctx.bulk.since === since ? ctx.bulk : undefined;
  const o0 = bulk ? (bulk.observed.get(businessId) ?? EMPTY_OBSERVED) : observed(businessId, since);
  const goal = t.goal;
  const withOrders = goalHasOrders(goal);
  const withAppts = goalHasAppointments(goal);
  // 注文がゴールの事業では、配信経由の「成果」= アポ（both のみ）＋注文。返信→成果の率もこれで測る
  const recentOrders = withOrders ? (bulk ? (bulk.recentOrders[businessId] ?? 0) : (countOrdersByBusiness(since)[businessId] ?? 0)) : 0;
  const o: Observed = withOrders ? { ...o0, msgAppts: (withAppts ? o0.msgAppts : 0) + recentOrders } : o0;

  const rates: Record<RateKey, Rate> = {
    verify: smooth("verify", o.withContact, o.leads),
    reply: smooth("reply", o.replies, o.contacted),
    replyToAppt: smooth("replyToAppt", o.msgAppts, o.replies),
    connect: smooth("connect", o.connected, o.calls),
    connectToAppt: smooth("connectToAppt", o.callAppts, o.connected),
  };
  const perFirstTouch = rates.reply.value * rates.replyToAppt.value;
  const perCall = rates.connect.value * rates.connectToAppt.value;

  const apptTarget = withAppts ? Math.max(0, t.monthlyAppointments) : 0;
  const apptActual = withAppts ? (bulk ? (bulk.monthAppointments[businessId] ?? 0) : countMonthAppointments(businessId, ctx.now)) : 0;
  const orderTarget = withOrders ? Math.max(0, t.monthlyOrders) : 0;
  const orderActual = withOrders ? (bulk ? (bulk.monthOrders[businessId] ?? 0) : countMonthOrders(businessId, ctx.now)) : 0;
  const target = apptTarget + orderTarget;
  const actual = apptActual + orderActual;
  const unit = goal === "order" ? `${t.conversionLabel || "注文"}` : goal === "both" ? `成果（アポ＋${t.conversionLabel || "注文"}）` : goal === "reservation" ? "予約" : "アポ";
  const remaining = Math.max(0, target - actual);
  const { total, elapsed, left } = ctx.days;
  const perDayNeeded = remaining / Math.max(1, left);

  // 今のペース: 経過営業日あたりの実績 × 残り営業日（経過0日なら実績のまま）
  const pacePerDay = elapsed > 0 ? actual / elapsed : 0;
  const projected = Math.round(actual + pacePerDay * left);
  const orderProjected = Math.round(orderActual + (elapsed > 0 ? orderActual / elapsed : 0) * left);
  const apptProjected = Math.round(apptActual + (elapsed > 0 ? apptActual / elapsed : 0) * left);

  const primaryChannel = biz?.primaryChannel ?? "email";
  // メールは本日の送信枠（送信ボックスの上限の合計。単一アカウントなら MAIL_DAILY_LIMIT）を、メール主体の事業で等分する（フォロー配信分も同じ枠を使うので半分を初回に回す）
  const mailOnly = primaryChannel === "email" ? Math.max(1, Math.floor(ctx.mailLimit / ctx.emailBusinesses / 2)) : null;
  // 問い合わせフォーム（メール未取得の会社へ初回のみ）は FORM_DAILY_LIMIT を同じく等分。初回接触の枠に上乗せする。
  const formPerBusiness = primaryChannel === "email" ? Math.floor(ctx.formLimit / ctx.emailBusinesses) : 0;
  const mailPerBusiness = mailOnly == null ? null : mailOnly + formPerBusiness;

  // まず配信で必要アポを取りにいき、届かない分を架電で補う
  const touchesWanted = perFirstTouch > 0 ? Math.ceil(perDayNeeded / perFirstTouch) : 0;
  // 新規候補の上限からも初回配信数は縛られる（連絡先が取れる割合を掛ける）
  const scoutCapTouches = Math.floor(t.dailyScoutMax * rates.verify.value);
  const firstTouches = Math.min(touchesWanted, mailPerBusiness ?? Infinity, Math.max(scoutCapTouches, 0));
  const apptsFromMessages = firstTouches * perFirstTouch;
  const gap = Math.max(0, perDayNeeded - apptsFromMessages);
  const calls = perCall > 0 ? Math.ceil(gap / perCall) : 0;
  // 架電先も発掘が必要（1社あたり平均 CALL_ATTEMPTS_PER_LEAD 回かける想定）
  const callLeads = Math.ceil(calls / CALL_ATTEMPTS_PER_LEAD);
  const newLeads = remaining > 0 ? Math.min(t.dailyScoutMax, Math.ceil((firstTouches + callLeads) / Math.max(0.01, rates.verify.value))) : 0;

  const why: string[] = [
    goal === "both"
      ? `目標 ${target} 件（アポ ${apptTarget} ＋ ${t.conversionLabel || "注文"} ${orderTarget}）− 今月の実績 ${actual} 件（アポ ${apptActual} ＋ ${t.conversionLabel || "注文"} ${orderActual}）= 残り ${remaining} 件。残り営業日 ${left} 日（月〜金、今日を含む）→ 1日 ${r1(perDayNeeded)} 件の成果が必要。`
      : `目標 ${target} 件 − 今月の実績 ${actual} 件 = 残り ${remaining} 件。残り営業日 ${left} 日（月〜金、今日を含む）→ 1日 ${r1(perDayNeeded)} 件の${unit}が必要。`,
    `初回配信1件あたりの${unit}期待値 = 返信率 ${pct(rates.reply.value)} × 返信→${withOrders ? "成果" : "アポ"} ${pct(rates.replyToAppt.value)} = ${pct(perFirstTouch)}。${
      withOrders ? `（注文は価格表・注文リンク経由も含めて、返信→成果の率に数えている）` : ""
    }`,
    `配信だけなら1日 ${touchesWanted} 件必要。上限は ${
      mailPerBusiness != null
        ? `メール枠 ${mailOnly} 件（送信枠 ${ctx.mailLimit} 通 = ${ctx.mailNote} ÷ メール事業 ${ctx.emailBusinesses} ÷ 2）＋フォーム枠 ${formPerBusiness} 件（FORM_DAILY_LIMIT ${ctx.formLimit} ÷ ${ctx.emailBusinesses}）・`
        : "LINE（人が送信）・"
    }発掘上限 ${t.dailyScoutMax} 件 × 連絡先あり ${pct(rates.verify.value)} → 初回配信は 1日 ${firstTouches} 件。`,
    gap > 0
      ? `配信で見込めるのは 1日 ${r1(apptsFromMessages)} 件。不足 ${r1(gap)} 件を架電（1件あたり ${pct(perCall)} = 接続 ${pct(rates.connect.value)} × 通話→アポ ${pct(rates.connectToAppt.value)}）で補う → 1日 ${calls} 件。`
      : `配信だけで必要件数に届く見込み（架電は未反応者へのシーケンス分のみ）。`,
    `新規候補 = （初回配信 ${firstTouches} ＋ 架電先 ${callLeads} 社〔架電 ${calls} ÷ 1社${CALL_ATTEMPTS_PER_LEAD}回〕）÷ 連絡先あり ${pct(rates.verify.value)} → 1日 ${newLeads} 件（上限 ${t.dailyScoutMax}）。`,
    `転換率は直近${LOOKBACK_DAYS}日の実績を事前値でならした値（実績が少ないうちは事前値に近い）。配信からアポまでの時間差は考慮していない。`,
  ];

  return {
    businessId,
    name: biz?.name ?? businessId,
    hex: biz?.hex ?? "#64748b",
    enabled: !!t.enabled && !biz?.draft,
    primaryChannel,
    goal,
    conversionLabel: t.conversionLabel,
    target,
    actual,
    appointments: { target: apptTarget, actual: apptActual, projected: apptProjected, status: statusOf(apptProjected, apptTarget) },
    orders: withOrders ? { target: orderTarget, actual: orderActual, projected: orderProjected, status: statusOf(orderProjected, orderTarget) } : null,
    remaining,
    bizDaysTotal: total,
    bizDaysElapsed: elapsed,
    bizDaysLeft: left,
    perDayNeeded,
    projected,
    status: statusOf(projected, target),
    rates,
    yields: { perFirstTouch, perCall },
    caps: { mailPerBusiness, dailyScoutMax: t.dailyScoutMax },
    daily: { newLeads, firstTouches, calls, apptsFromMessages, apptsFromCalls: gap },
    why,
  };
}

export function planFor(businessId: string, now = new Date()): Pace {
  return plan(businessId, context(now));
}

/** 全事業（下書きワールドを除く）の計画とグループ合計 */
export function planAll(now = new Date()): { businesses: Pace[]; group: GroupPace } {
  const ctx = context(now);
  // 性能: 実績の集計は全事業まとめて1回ずつ（事業ごとに同じ集計を繰り返していた）
  const since = new Date(ctx.now.getTime() - LOOKBACK_DAYS * DAY).toISOString();
  const monthAppointments = countMonthAppointmentsByBusiness(now);
  const monthOrders = countMonthOrdersByBusiness(now);
  ctx.bulk = { since, observed: observedAll(since), monthAppointments, monthOrders, recentOrders: countOrdersByBusiness(since) };
  const businesses = BUSINESSES.filter((b) => !b.draft).map((b) => plan(b.id, ctx));
  const actual = Object.values(monthAppointments).reduce((a, x) => a + x, 0);
  const { elapsed, left } = ctx.days;
  const projected = Math.round(actual + (elapsed > 0 ? actual / elapsed : 0) * left);
  const target = ctx.settings.groupMonthlyTarget;
  // グループ目標は従来どおりアポ（予約）の合計。注文は別に合計して返す
  const orders = Object.values(monthOrders).reduce((a, x) => a + x, 0);
  return { businesses, group: { target, actual, projected, status: statusOf(projected, target), orders } };
}

