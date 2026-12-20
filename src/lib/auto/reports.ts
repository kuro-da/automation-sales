/**
 * 週次オーナーレポート（月曜 08:00 JST に REPORT_TO へメール、画面は /reports/weekly?week=YYYY-MM-DD）。
 * 対象週は月曜 0:00〜翌月曜 0:00（JST）。事業ごと＋グループ全体で、
 * 今週のアポ・今月の累計と目標・月末見込み（planAll）・アポの経路・リードの出どころ・送信・返信・架電・フォーム・
 * リマインド／すっぽかし・要対応（本番稼働チェック・停止中の送信ボックス・失敗したエージェント実行）をまとめる。
 * 送信は週1回だけ（weekly_reports に記録）。MAIL_MODE=dry でも「dry」として記録し再送しない。
 */
import { getDb } from "../db";
import { BUSINESSES } from "../businesses";
import { sendMail, getMailConfig } from "../mailer";
import { autoDb, countMonthAppointments, listAgentRuns, type AgentName } from "./store";
import { planAll, type PaceStatus } from "./pacing";
import { readiness } from "./readiness";
import { boxStatuses } from "./mailboxes";
import { appUrl } from "./booking";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

/* ------------------------------- week (JST) ------------------------------- */

/** JST の日付 "YYYY-MM-DD" */
export function jstDateOf(t: number): string {
  const j = new Date(t + 9 * HOUR);
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}`;
}

/** その時刻を含む週の月曜 0:00（JST）の epoch ms */
export function mondayStart(t: number): number {
  const j = new Date(t + 9 * HOUR);
  const midnight = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - 9 * HOUR;
  return midnight - ((j.getUTCDay() + 6) % 7) * DAY;
}

export interface WeekRange {
  weekStart: string; // 月曜 "YYYY-MM-DD"
  weekEnd: string; // 日曜 "YYYY-MM-DD"
  startIso: string;
  endIso: string; // 翌月曜 0:00（含まない）
  label: string;
}

export function weekRangeOf(weekStartMs: number): WeekRange {
  const start = mondayStart(weekStartMs);
  const end = start + 7 * DAY;
  const ws = jstDateOf(start);
  const we = jstDateOf(end - 1);
  const f = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return { weekStart: ws, weekEnd: we, startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString(), label: `${ws.slice(0, 4)}年 ${f(ws)}(月)〜${f(we)}(日)` };
}

/** "YYYY-MM-DD"（その日を含む週）→ 週。不正なら null */
export function parseWeekParam(v: string | undefined | null): WeekRange | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) - 9 * HOUR;
  return Number.isFinite(t) ? weekRangeOf(t) : null;
}

/** weekEnd（その時刻より前に終わった最後の週）。月曜朝に呼べば先週。 */
export function lastCompletedWeek(weekEnd: Date): WeekRange {
  return weekRangeOf(mondayStart(weekEnd.getTime()) - 7 * DAY);
}

/* ------------------------------- data ------------------------------- */

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

/** 未作成テーブル（その機能をまだ使っていない）でも落ちないクエリ */
function safeAll(sql: string, ...args: (string | number)[]): Row[] {
  try {
    return getDb().prepare(sql).all(...args) as Row[];
  } catch {
    return [];
  }
}

export const SOURCE_LABEL: Record<string, string> = { email_reply: "メール返信", line: "LINE", call: "架電", form: "フォーム", booking: "予約ページ", manual: "手動" };
export const CHANNEL_LABEL: Record<string, string> = { email: "メール", line: "LINE", form: "フォーム", call: "架電" };
export const INTENT_LABEL: Record<string, string> = {
  appointment_yes: "アポOK",
  interested_question: "興味・質問",
  not_now: "今は不要",
  unsubscribe: "配信停止",
  negative: "お断り",
  auto_reply: "自動返信・不在",
  other: "その他",
  "": "未判定",
};
export const CALL_LABEL: Record<string, string> = {
  appointment: "アポ獲得",
  callback: "再架電",
  materials: "資料送付",
  absent: "不在",
  rejected: "不要",
  invalid: "番号違い",
};
export const FORM_LABEL: Record<string, string> = {
  submitted: "送信済み",
  dry: "ドライラン",
  captcha: "CAPTCHA",
  refused: "営業お断り",
  unsupported: "未対応フォーム",
  failed: "失敗",
};
export const PACE_LABEL: Record<PaceStatus, string> = { "on-track": "順調", "at-risk": "要注意", behind: "遅れ" };

export type Counts = Record<string, number>;

export interface BizWeekly {
  businessId: string; // "" = グループ全体
  name: string;
  hex: string;
  appointmentsWeek: number;
  noShowWeek: number; // 今週予定だったアポのうち不在
  doneWeek: number;
  monthToDate: number;
  target: number;
  projected: number;
  pace: PaceStatus;
  apptSources: Counts; // アポの経路
  leadSources: Counts; // アポになったリードの出どころ
  sends: Counts; // チャネル別の送信（outbox sent）
  replies: Counts; // 返信の意図
  calls: Counts;
  forms: Counts;
  newLeads: number;
  reminders: number;
  /** 注文（ゴールが注文・注文＋アポの事業。グループは注文事業の合計）。無ければ null */
  orders: { label: string; week: number; amountWeek: number; clicksWeek: number; monthToDate: number; target: number; projected: number; pace: PaceStatus } | null;
}

export interface WeeklyIssue {
  level: "todo" | "warn";
  text: string;
  href?: string;
}

export interface WeeklyReport {
  week: WeekRange;
  generatedAt: string;
  asOf: string; // 月次の集計時点
  group: BizWeekly;
  businesses: BizWeekly[];
  issues: WeeklyIssue[];
  failedRuns: { agent: AgentName; businessId: string; startedAt: string; summary: string }[];
}

const add = (c: Counts, k: string, n = 1) => ((c[k] = (c[k] ?? 0) + n), c);
const total = (c: Counts) => Object.values(c).reduce((a, b) => a + b, 0);

function emptyBiz(businessId: string, name: string, hex: string): BizWeekly {
  return {
    businessId,
    name,
    hex,
    appointmentsWeek: 0,
    noShowWeek: 0,
    doneWeek: 0,
    monthToDate: 0,
    target: 0,
    projected: 0,
    pace: "on-track",
    apptSources: {},
    leadSources: {},
    sends: {},
    replies: {},
    calls: {},
    forms: {},
    newLeads: 0,
    reminders: 0,
    orders: null,
  };
}

/**
 * 週次レポートを組み立てる。weekEnd より前に終わった最後の週（月曜0時区切り）が対象。
 * 週を直接指定するなら opts.week（parseWeekParam の結果）。
 */
export function buildWeeklyReport(weekEnd: Date = new Date(), opts: { week?: WeekRange; now?: Date } = {}): WeeklyReport {
  autoDb();
  const week = opts.week ?? lastCompletedWeek(weekEnd);
  const now = opts.now ?? new Date();
  const { startIso: a, endIso: b } = week;
  // 月次は週末時点（進行中の週なら今）で数える
  const asOf = new Date(Math.min(Date.parse(b) - 1, now.getTime()));
  const plan = planAll(asOf);

  const list = BUSINESSES.filter((x) => !x.draft);
  const map = new Map<string, BizWeekly>();
  for (const x of list) map.set(x.id, emptyBiz(x.id, x.name, x.hex));
  const biz = (id: string) => {
    let v = map.get(id);
    if (!v) {
      v = emptyBiz(id, id, "#64748b");
      map.set(id, v);
    }
    return v;
  };

  // アポ（予約）の数字はアポだけで、注文は orders に分けて出す（注文がゴールの事業）
  const ordersWeek = safeAll("SELECT business_id, COUNT(*) AS n, COALESCE(SUM(amount),0) AS amt FROM orders WHERE at>=? AND at<? GROUP BY business_id", a, b);
  const clicksWeek = safeAll("SELECT business_id, COUNT(*) AS n FROM order_clicks WHERE at>=? AND at<? GROUP BY business_id", a, b);
  for (const p of plan.businesses) {
    const v = biz(p.businessId);
    v.target = p.appointments.target;
    v.projected = p.appointments.projected;
    v.pace = p.appointments.status;
    if (p.orders) {
      const w = ordersWeek.find((r) => s(r.business_id) === p.businessId);
      v.orders = {
        label: p.conversionLabel || "注文",
        week: Number(w?.n) || 0,
        amountWeek: Number(w?.amt) || 0,
        clicksWeek: Number(clicksWeek.find((r) => s(r.business_id) === p.businessId)?.n) || 0,
        monthToDate: p.orders.actual,
        target: p.orders.target,
        projected: p.orders.projected,
        pace: p.orders.status,
      };
    }
  }
  for (const v of map.values()) v.monthToDate = countMonthAppointments(v.businessId, asOf);

  // アポ（今週登録・キャンセル除く）
  for (const r of safeAll(
    "SELECT a.business_id, a.source, COALESCE(l.source,'') AS lsrc FROM appointments a LEFT JOIN leads l ON l.id=a.lead_id WHERE a.created_at>=? AND a.created_at<? AND a.status!='canceled'",
    a,
    b,
  )) {
    const v = biz(s(r.business_id));
    v.appointmentsWeek++;
    add(v.apptSources, SOURCE_LABEL[s(r.source)] ?? s(r.source));
    add(v.leadSources, s(r.lsrc).trim() || "不明");
  }
  // 今週が予定日だったアポの結果（scheduled_at は JST "YYYY-MM-DDTHH:mm"）
  for (const r of safeAll(
    "SELECT business_id, status, COUNT(*) AS n FROM appointments WHERE scheduled_at>=? AND scheduled_at<? GROUP BY business_id, status",
    `${week.weekStart}T00:00`,
    `${jstDateOf(Date.parse(b))}T00:00`,
  )) {
    const v = biz(s(r.business_id));
    if (s(r.status) === "no_show") v.noShowWeek += Number(r.n) || 0;
    if (s(r.status) === "done") v.doneWeek += Number(r.n) || 0;
  }
  // 送信（outbox で送信済みになった物）
  for (const r of safeAll(
    "SELECT l.business_id, o.channel, COUNT(*) AS n FROM outbox o JOIN leads l ON l.id=o.lead_id WHERE o.status='sent' AND o.sent_at>=? AND o.sent_at<? GROUP BY l.business_id, o.channel",
    a,
    b,
  ))
    add(biz(s(r.business_id)).sends, CHANNEL_LABEL[s(r.channel)] ?? s(r.channel), Number(r.n) || 0);
  // 返信
  for (const r of safeAll(
    "SELECT COALESCE(l.business_id,'') AS business_id, m.intent, COUNT(*) AS n FROM inbound_messages m LEFT JOIN leads l ON l.id=m.lead_id WHERE m.received_at>=? AND m.received_at<? GROUP BY l.business_id, m.intent",
    a,
    b,
  )) {
    const id = s(r.business_id);
    if (!id) continue; // リード未特定の受信は全体にだけ数える（下で別集計）
    add(biz(id).replies, INTENT_LABEL[s(r.intent)] ?? s(r.intent), Number(r.n) || 0);
  }
  const unmatchedReplies = safeAll(
    "SELECT COUNT(*) AS n FROM inbound_messages m LEFT JOIN leads l ON l.id=m.lead_id WHERE m.received_at>=? AND m.received_at<? AND l.id IS NULL",
    a,
    b,
  ).reduce((x, r) => x + (Number(r.n) || 0), 0);
  // 架電
  for (const r of safeAll(
    "SELECT l.business_id, c.outcome, COUNT(*) AS n FROM call_logs c JOIN leads l ON l.id=c.lead_id WHERE c.created_at>=? AND c.created_at<? GROUP BY l.business_id, c.outcome",
    a,
    b,
  ))
    add(biz(s(r.business_id)).calls, CALL_LABEL[s(r.outcome)] ?? s(r.outcome), Number(r.n) || 0);
  // フォーム
  for (const r of safeAll(
    "SELECT business_id, status, COUNT(*) AS n FROM form_submissions WHERE created_at>=? AND created_at<? GROUP BY business_id, status",
    a,
    b,
  ))
    add(biz(s(r.business_id)).forms, FORM_LABEL[s(r.status)] ?? s(r.status), Number(r.n) || 0);
  // 新規リード
  for (const r of safeAll("SELECT business_id, COUNT(*) AS n FROM leads WHERE created_at>=? AND created_at<? GROUP BY business_id", a, b))
    biz(s(r.business_id)).newLeads += Number(r.n) || 0;
  // リマインド（送信・ドライラン）
  for (const r of safeAll(
    "SELECT a.business_id, COUNT(*) AS n FROM appointment_reminders r JOIN appointments a ON a.id=r.appointment_id WHERE r.kind IN ('day_before','hour_before') AND r.ok=1 AND r.channel IN ('email','line') AND r.created_at>=? AND r.created_at<? GROUP BY a.business_id",
    a,
    b,
  ))
    biz(s(r.business_id)).reminders += Number(r.n) || 0;

  const businesses = [...map.values()].filter((v) => list.some((x) => x.id === v.businessId) || v.appointmentsWeek || total(v.sends));

  // グループ合計
  const group = emptyBiz("", "グループ全体", "#0f172a");
  for (const v of businesses) {
    group.appointmentsWeek += v.appointmentsWeek;
    group.noShowWeek += v.noShowWeek;
    group.doneWeek += v.doneWeek;
    group.newLeads += v.newLeads;
    group.reminders += v.reminders;
    for (const k of ["apptSources", "leadSources", "sends", "replies", "calls", "forms"] as const) for (const [kk, n] of Object.entries(v[k])) add(group[k], kk, n);
  }
  if (unmatchedReplies) add(group.replies, "リード未特定", unmatchedReplies);
  const ob = businesses.filter((v) => v.orders);
  if (ob.length) {
    const sum = (k: "week" | "amountWeek" | "clicksWeek" | "monthToDate" | "target" | "projected") => ob.reduce((x, v) => x + (v.orders?.[k] ?? 0), 0);
    const target = sum("target");
    const projected = sum("projected");
    group.orders = {
      label: "注文",
      week: sum("week"),
      amountWeek: sum("amountWeek"),
      clicksWeek: sum("clicksWeek"),
      monthToDate: sum("monthToDate"),
      target,
      projected,
      pace: target <= 0 || projected >= target ? "on-track" : projected >= target * 0.8 ? "at-risk" : "behind",
    };
  }
  group.monthToDate = countMonthAppointments(undefined, asOf);
  group.target = plan.group.target;
  group.projected = plan.group.projected;
  group.pace = plan.group.status;

  // 要対応
  const issues: WeeklyIssue[] = [];
  try {
    const rd = readiness();
    for (const c of rd.checks) if (c.level === "todo") issues.push({ level: "todo", text: `本番稼働チェック: ${c.label} — ${c.detail}`, href: c.href ?? "/autopilot" });
  } catch (e) {
    issues.push({ level: "warn", text: `本番稼働チェックを実行できませんでした（${e instanceof Error ? e.message : String(e)}）` });
  }
  try {
    for (const bx of boxStatuses(now)) {
      if (bx.configured && (bx.autoPaused || !bx.enabled))
        issues.push({ level: "warn", text: `送信ボックス ${bx.from || bx.id} が${bx.autoPaused ? `自動停止中（${bx.pauseReason || "失敗が多い"}）` : "停止中"}`, href: "/autopilot/mailboxes" });
    }
  } catch {
    /* メール未設定 */
  }
  const failedRuns = listAgentRuns({ limit: 500 })
    .filter((r) => !r.ok && r.finishedAt && r.startedAt >= a && r.startedAt < b)
    .map((r) => ({ agent: r.agent, businessId: r.businessId, startedAt: r.startedAt, summary: r.summary }));
  if (failedRuns.length) issues.push({ level: "warn", text: `失敗したエージェント実行 ${failedRuns.length}件`, href: "/autopilot" });
  for (const v of businesses) {
    if (v.target > 0 && v.pace === "behind") issues.push({ level: "warn", text: `${v.name}: 月末見込み ${v.projected}件 / 目標 ${v.target}件（遅れ）`, href: `/appointments?biz=${v.businessId}` });
    if (v.orders && v.orders.target > 0 && v.orders.pace === "behind")
      issues.push({ level: "warn", text: `${v.name}: ${v.orders.label} 月末見込み ${v.orders.projected}件 / 目標 ${v.orders.target}件（遅れ）`, href: `/orders?biz=${v.businessId}` });
  }
  const due = safeAll(
    "SELECT COUNT(*) AS n FROM appointment_reminders r JOIN appointments a ON a.id=r.appointment_id WHERE r.kind='result_due' AND a.status='scheduled'",
  ).reduce((x, r) => x + (Number(r.n) || 0), 0);
  if (due) issues.push({ level: "warn", text: `結果が未記録のアポ ${due}件`, href: "/autopilot/reminders" });

  return { week, generatedAt: now.toISOString(), asOf: asOf.toISOString(), group, businesses, issues, failedRuns };
}

/* ------------------------------- render ------------------------------- */

export function fmtCounts(c: Counts, max = 5): string {
  const e = Object.entries(c).sort((x, y) => y[1] - x[1]);
  if (!e.length) return "—";
  return e
    .slice(0, max)
    .map(([k, n]) => `${k} ${n}`)
    .join("、");
}

function bizLines(v: BizWeekly): string[] {
  const pct = v.target > 0 ? Math.round((v.monthToDate / v.target) * 100) : 0;
  return [
    `■ ${v.name}`,
    `  今週のアポ: ${v.appointmentsWeek}件（予定日だった分: 実施 ${v.doneWeek}・不在 ${v.noShowWeek}）`,
    `  今月の累計: ${v.monthToDate} / 目標 ${v.target}件（${pct}%）・月末見込み ${v.projected}件【${PACE_LABEL[v.pace]}】`,
    `  アポの経路: ${fmtCounts(v.apptSources)}`,
    `  リードの出どころ: ${fmtCounts(v.leadSources)}`,
    `  送信: ${total(v.sends)}件（${fmtCounts(v.sends)}）・新規リード ${v.newLeads}件`,
    `  返信: ${total(v.replies)}件（${fmtCounts(v.replies)}）`,
    `  架電: ${total(v.calls)}件（${fmtCounts(v.calls)}）`,
    `  フォーム: ${total(v.forms)}件（${fmtCounts(v.forms)}）`,
    `  リマインド送信: ${v.reminders}件`,
    ...(v.orders
      ? [
          `  ${v.orders.label}（注文）: 今週 ${v.orders.week}件${v.orders.amountWeek ? `（${v.orders.amountWeek.toLocaleString("ja-JP")}円）` : ""}・注文リンクを開いた ${v.orders.clicksWeek}回`,
          `  ${v.orders.label}の今月の累計: ${v.orders.monthToDate} / 目標 ${v.orders.target}件・月末見込み ${v.orders.projected}件【${PACE_LABEL[v.orders.pace]}】`,
        ]
      : []),
  ];
}

export function weeklySubject(r: WeeklyReport): string {
  return `【週次レポート】${r.week.label} アポ ${r.group.appointmentsWeek}件・今月 ${r.group.monthToDate}/${r.group.target}${r.group.orders ? `・注文 ${r.group.orders.week}件` : ""}`;
}

export function renderWeeklyText(r: WeeklyReport): string {
  const lines: string[] = [
    `営業オートパイロット 週次レポート`,
    `対象週: ${r.week.label}`,
    "",
    ...bizLines(r.group),
    "",
    ...r.businesses.flatMap((v) => [...bizLines(v), ""]),
    "■ 要対応",
    ...(r.issues.length ? r.issues.map((i) => `  ${i.level === "todo" ? "[要設定]" : "[注意]"} ${i.text}`) : ["  なし"]),
  ];
  if (r.failedRuns.length) {
    lines.push("", "■ 失敗したエージェント実行（最新10件）");
    for (const f of r.failedRuns.slice(0, 10)) lines.push(`  ${f.startedAt.slice(0, 16).replace("T", " ")}Z ${f.agent}${f.businessId ? `(${f.businessId})` : ""}: ${f.summary}`);
  }
  lines.push("", `画面で見る: ${appUrl()}/reports/weekly?week=${r.week.weekStart}`);
  return lines.join("\n");
}

/* ------------------------------- send ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS weekly_reports (
        week_start TEXT PRIMARY KEY, sent_at TEXT NOT NULL, recipients TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1, detail TEXT NOT NULL DEFAULT '', manual INTEGER NOT NULL DEFAULT 0
      );
    `);
    ready = true;
  }
  return d;
}

export function reportRecipients(): string[] {
  return (process.env.REPORT_TO ?? "")
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
}

export interface WeeklySendRecord {
  weekStart: string;
  sentAt: string;
  recipients: string;
  mode: string;
  ok: boolean;
  detail: string;
  manual: boolean;
}

export function listWeeklySends(limit = 20): WeeklySendRecord[] {
  return (db().prepare("SELECT * FROM weekly_reports ORDER BY sent_at DESC LIMIT ?").all(limit) as Row[]).map((r) => ({
    weekStart: s(r.week_start),
    sentAt: s(r.sent_at),
    recipients: s(r.recipients),
    mode: s(r.mode),
    ok: Number(r.ok) === 1,
    detail: s(r.detail),
    manual: Number(r.manual) === 1,
  }));
}

export function getWeeklySend(weekStart: string): WeeklySendRecord | null {
  return listWeeklySends(200).find((x) => x.weekStart === weekStart) ?? null;
}

export interface WeeklySendResult {
  sent: boolean; // 送った（dry 含め記録した）
  skipped?: "not_due" | "already" | "no_recipients";
  weekStart: string;
  message: string;
}

async function deliverReport(r: WeeklyReport, manual: boolean, now: Date): Promise<WeeklySendResult> {
  const to = reportRecipients();
  if (!to.length) return { sent: false, skipped: "no_recipients", weekStart: r.week.weekStart, message: "REPORT_TO が未設定です" };
  const subject = weeklySubject(r);
  const body = renderWeeklyText(r);
  const results: string[] = [];
  let ok = true;
  for (const addr of to) {
    const res = await sendMail({ to: addr, subject, body }).catch((e) => ({ ok: false, sent: false, message: String(e) }));
    if (!res.ok) ok = false;
    results.push(`${addr}: ${res.message}`);
  }
  const mode = getMailConfig().mode;
  db()
    .prepare(
      `INSERT INTO weekly_reports (week_start, sent_at, recipients, mode, ok, detail, manual) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(week_start) DO UPDATE SET sent_at=excluded.sent_at, recipients=excluded.recipients, mode=excluded.mode, ok=excluded.ok, detail=excluded.detail, manual=excluded.manual`,
    )
    .run(r.week.weekStart, now.toISOString(), to.join(","), mode, ok ? 1 : 0, results.join(" / ").slice(0, 1000), manual ? 1 : 0);
  return { sent: true, weekStart: r.week.weekStart, message: `${mode === "dry" ? "ドライラン（MAIL_MODE=dry）" : ok ? "送信しました" : "一部失敗"}: ${results.join(" / ")}` };
}

/**
 * 定時チェック（10分ごと）から呼ぶ。月曜 08:00（JST）を過ぎていて、先週分が未送信なら1回だけ送る。
 * 月曜 0〜8時は何もしない。失敗（ok=0）でも記録するので自動では再送しない（画面の「今すぐ送信」で再送）。
 */
export async function sendWeeklyReport(now = new Date()): Promise<WeeklySendResult> {
  const thisMonday = mondayStart(now.getTime());
  const week = weekRangeOf(thisMonday - 7 * DAY);
  if (now.getTime() < thisMonday + 8 * HOUR) return { sent: false, skipped: "not_due", weekStart: week.weekStart, message: "月曜 8:00 前です" };
  if (getWeeklySend(week.weekStart)) return { sent: false, skipped: "already", weekStart: week.weekStart, message: "今週は送信済みです" };
  if (!reportRecipients().length) return { sent: false, skipped: "no_recipients", weekStart: week.weekStart, message: "REPORT_TO が未設定です" };
  return deliverReport(buildWeeklyReport(now, { week, now }), false, now);
}

/** 画面の「今すぐ送信」: 指定週を、送信済みでも送り直す */
export async function sendWeeklyReportNow(week: WeekRange, now = new Date()): Promise<WeeklySendResult> {
  return deliverReport(buildWeeklyReport(now, { week, now }), true, now);
}
