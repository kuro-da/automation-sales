/**
 * 自動営業（オートパイロット）の共通ストア。
 * 目標設定・アポ・エージェント実行ログ・受信メッセージ・架電結果をここに集約する。
 * 各エージェント（scout / analyzer / writer / reviewer / sender / inbox / pacing / orchestrator）は
 * このファイルの関数だけを使って状態を読み書きする（テーブルを直接触らない）。
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import { BUSINESSES, getBusiness } from "../businesses";
import { countSentToday, getLead, logActivity, setStatus } from "../crm";

/* ------------------------------- schema ------------------------------- */

let ready = false;
export function autoDb() {
  const d = getDb();
  if (!ready) {
    countSentToday("email"); // leads/outbox 等の CRM テーブルを先に用意（空DBで JOIN が落ちないように）
    d.exec(`
      CREATE TABLE IF NOT EXISTS auto_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS appointments (
        id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, business_id TEXT NOT NULL,
        source TEXT NOT NULL, scheduled_at TEXT, status TEXT NOT NULL DEFAULT 'scheduled',
        notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_appt_biz_created ON appointments(business_id, created_at);
      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY, agent TEXT NOT NULL, business_id TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL, finished_at TEXT, ok INTEGER NOT NULL DEFAULT 0,
        count INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS inbound_messages (
        id TEXT PRIMARY KEY, message_id TEXT UNIQUE, lead_id TEXT, channel TEXT NOT NULL DEFAULT 'email',
        from_addr TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        received_at TEXT NOT NULL, intent TEXT NOT NULL DEFAULT '', confidence REAL NOT NULL DEFAULT 0,
        handled INTEGER NOT NULL DEFAULT 0, reply_outbox_id TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS call_logs (
        id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, outcome TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox_reviews (
        outbox_id TEXT PRIMARY KEY, verdict TEXT NOT NULL, score INTEGER NOT NULL DEFAULT 0,
        issues TEXT NOT NULL DEFAULT '[]', reviewed_at TEXT NOT NULL
      );
      -- 性能: 一覧・集計・ページ送り用の索引（何度実行しても同じ）
      CREATE INDEX IF NOT EXISTS idx_appt_created ON appointments(created_at);
      CREATE INDEX IF NOT EXISTS idx_appt_status_sched ON appointments(status, scheduled_at);
      CREATE INDEX IF NOT EXISTS idx_appt_lead_created ON appointments(lead_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_started ON agent_runs(started_at);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_started ON agent_runs(agent, started_at);
      CREATE INDEX IF NOT EXISTS idx_inbound_received ON inbound_messages(received_at);
      CREATE INDEX IF NOT EXISTS idx_inbound_handled_received ON inbound_messages(handled, received_at);
      CREATE INDEX IF NOT EXISTS idx_inbound_lead_received ON inbound_messages(lead_id, received_at);
      CREATE INDEX IF NOT EXISTS idx_call_logs_lead ON call_logs(lead_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_call_logs_created ON call_logs(created_at);
    `);
    ready = true;
  }
  return d;
}

/* ------------------------------ settings ------------------------------ */

/**
 * 事業のゴール（何を「成果」として数えるか）。
 *  appointment … アポ（説明会・面談・診断報告など）
 *  reservation … 予約（無料体験・来店予約）。予約ページ経由でアポと同じく数える
 *  order       … 価格表・注文サイトからの注文（サンプル請求・初回発注）
 *  both        … 注文を主、アポ（ヒアリング）を従に両方
 */
export type GoalType = "appointment" | "reservation" | "order" | "both";

export const GOAL_LABEL: Record<GoalType, string> = {
  appointment: "アポ",
  reservation: "予約",
  order: "注文",
  both: "注文＋アポ",
};

export const GOAL_TYPES: GoalType[] = ["appointment", "reservation", "order", "both"];

/** 注文を成果に数える事業か */
export const goalHasOrders = (g: GoalType | undefined) => g === "order" || g === "both";
/** アポ（予約）を成果に数える事業か */
export const goalHasAppointments = (g: GoalType | undefined) => g !== "order";

export interface BusinessTarget {
  enabled: boolean; // オートパイロットの対象にするか
  monthlyAppointments: number; // 月間アポ目標（reservation は予約の目標）
  region: string; // 候補発掘の対象エリア（例: 山梨県, 東京都23区）
  dailyScoutMax: number; // 1日に発掘する新規候補の上限
  goal: GoalType; // 何を成果として数えるか
  orderUrl: string; // 注文サイト・注文フォームのURL（order/both）
  priceListUrl: string; // 価格表（PDF・ページ）のURL（order/both）
  monthlyOrders: number; // 月間注文目標（order/both）
  conversionLabel: string; // 成果の呼び名（例: 初回注文・サンプル請求・無料体験の予約）
}

export interface AutoSettings {
  autopilot: boolean; // 毎日の自動サイクルを動かす
  runHour: number; // 自動サイクルを実行する時刻（0-23, JST）
  autoApprove: boolean; // レビュー合格のドラフトを自動承認
  autoSend: boolean; // 承認済みメールを自動送信（MAIL_MODE と1日上限は常に優先）
  groupMonthlyTarget: number; // メディアブレイン全体の月間アポ目標
  targets: Record<string, BusinessTarget>;
}

const DEFAULT_REGION: Record<string, string> = { meat: "山梨県" };

/** 事業ごとのゴールの既定値（/autopilot/settings で変更できる） */
export const DEFAULT_GOALS: Record<string, { goal: GoalType; conversionLabel: string; monthlyOrders: number }> = {
  oa: { goal: "both", conversionLabel: "初回注文", monthlyOrders: 30 },
  meat: { goal: "order", conversionLabel: "サンプル請求", monthlyOrders: 30 },
  agency: { goal: "appointment", conversionLabel: "説明会・面談", monthlyOrders: 0 },
  web: { goal: "appointment", conversionLabel: "無料診断の報告", monthlyOrders: 0 },
  sports: { goal: "reservation", conversionLabel: "無料体験の予約", monthlyOrders: 0 },
  food: { goal: "reservation", conversionLabel: "来店予約", monthlyOrders: 0 },
};

export function defaultTarget(businessId: string): BusinessTarget {
  const b = getBusiness(businessId);
  const g = DEFAULT_GOALS[businessId] ?? { goal: "appointment" as GoalType, conversionLabel: "アポ", monthlyOrders: 0 };
  return {
    enabled: !!b && !b.draft,
    monthlyAppointments: 50,
    region: DEFAULT_REGION[businessId] ?? "山梨県・東京都",
    dailyScoutMax: 40,
    goal: g.goal,
    orderUrl: "",
    priceListUrl: "",
    monthlyOrders: g.monthlyOrders,
    conversionLabel: g.conversionLabel,
  };
}

export function defaultSettings(): AutoSettings {
  const targets: Record<string, BusinessTarget> = {};
  for (const b of BUSINESSES) targets[b.id] = defaultTarget(b.id);
  return { autopilot: false, runHour: 9, autoApprove: false, autoSend: false, groupMonthlyTarget: 200, targets };
}

/** 保存済みの事業設定に、後から足した項目（ゴール等）の既定値を補う（古い保存値でも壊れない）。 */
function mergeTarget(base: BusinessTarget, saved: Partial<BusinessTarget> | undefined): BusinessTarget {
  const t = { ...base, ...(saved ?? {}) };
  if (!GOAL_TYPES.includes(t.goal)) t.goal = base.goal;
  t.orderUrl = typeof t.orderUrl === "string" ? t.orderUrl : "";
  t.priceListUrl = typeof t.priceListUrl === "string" ? t.priceListUrl : "";
  t.monthlyOrders = Number.isFinite(Number(t.monthlyOrders)) ? Number(t.monthlyOrders) : base.monthlyOrders;
  t.conversionLabel = typeof t.conversionLabel === "string" && t.conversionLabel.trim() ? t.conversionLabel : base.conversionLabel;
  return t;
}

export function getSettings(): AutoSettings {
  const row = autoDb().prepare("SELECT value FROM auto_settings WHERE key='settings'").get() as { value?: string } | undefined;
  const base = defaultSettings();
  if (!row?.value) return base;
  try {
    const saved = JSON.parse(row.value) as Partial<AutoSettings>;
    const targets: Record<string, BusinessTarget> = { ...base.targets };
    for (const [id, t] of Object.entries(saved.targets ?? {})) targets[id] = mergeTarget(base.targets[id] ?? defaultTarget(id), t);
    const settings = { ...base, ...saved, targets };
    // The cloud operator's approval policy takes precedence over saved UI settings.
    if (process.env.STAFF_CLOUD === "1") {
      settings.autoApprove = false;
      settings.autoSend = false;
    }
    return settings;
  } catch {
    return base;
  }
}

export function saveSettings(next: AutoSettings) {
  autoDb()
    .prepare("INSERT INTO auto_settings (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify(next));
}

/* ---------------------------- appointments ---------------------------- */

export type AppointmentSource = "email_reply" | "line" | "call" | "form" | "manual" | "booking";
export type AppointmentStatus = "scheduled" | "done" | "no_show" | "canceled";

export interface Appointment {
  id: string;
  leadId: string;
  businessId: string;
  source: AppointmentSource;
  scheduledAt: string | null;
  status: AppointmentStatus;
  notes: string;
  createdAt: string;
  company?: string;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

const toAppt = (r: Row): Appointment => ({
  id: s(r.id),
  leadId: s(r.lead_id),
  businessId: s(r.business_id),
  source: s(r.source) as AppointmentSource,
  scheduledAt: r.scheduled_at ? s(r.scheduled_at) : null,
  status: s(r.status) as AppointmentStatus,
  notes: s(r.notes),
  createdAt: s(r.created_at),
  company: r.company != null ? s(r.company) : undefined,
});

/**
 * アポを登録する（＝月次カウントの唯一の入口）。リードは appointed / Stage B に移る。
 * 同じリードの「予定中」アポが既にあれば二重登録しない。
 */
export function createAppointment(input: {
  leadId: string;
  source: AppointmentSource;
  scheduledAt?: string | null;
  notes?: string;
  at?: string;
}): Appointment | null {
  const lead = getLead(input.leadId);
  if (!lead) return null;
  const d = autoDb();
  // 予定中、または直近30日に登録済み（実施済み・不在含む）のアポがあれば二重計上しない
  const recent = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const dup = d
    .prepare("SELECT id FROM appointments WHERE lead_id=? AND (status='scheduled' OR (status!='canceled' AND created_at>=?)) ORDER BY created_at DESC")
    .get(input.leadId, recent) as Row | undefined;
  if (dup) return getAppointment(s(dup.id));
  const id = randomUUID();
  const now = input.at ?? new Date().toISOString();
  d.prepare(
    "INSERT INTO appointments (id, lead_id, business_id, source, scheduled_at, status, notes, created_at) VALUES (?,?,?,?,?, 'scheduled', ?, ?)",
  ).run(id, lead.id, lead.businessId, input.source, input.scheduledAt ?? null, input.notes ?? "", now);
  if (lead.status !== "appointed" && lead.status !== "won") setStatus(lead.id, "appointed");
  logActivity(lead.id, `アポ登録（${input.source}${input.scheduledAt ? `・${input.scheduledAt.slice(0, 16).replace("T", " ")}` : ""}）`, now);
  return getAppointment(id);
}

export function getAppointment(id: string): Appointment | null {
  const r = autoDb().prepare("SELECT * FROM appointments WHERE id=?").get(id) as Row | undefined;
  return r ? toAppt(r) : null;
}

export function setAppointmentStatus(id: string, status: AppointmentStatus) {
  autoDb().prepare("UPDATE appointments SET status=? WHERE id=?").run(status, id);
}

export interface AppointmentQuery {
  businessId?: string;
  since?: string;
  status?: AppointmentStatus;
  limit?: number;
  offset?: number;
}

function apptWhere(opts: AppointmentQuery): { sql: string; args: string[] } {
  const where: string[] = [];
  const args: string[] = [];
  if (opts.businessId) (where.push("a.business_id=?"), args.push(opts.businessId));
  if (opts.since) (where.push("a.created_at>=?"), args.push(opts.since));
  if (opts.status) (where.push("a.status=?"), args.push(opts.status));
  return { sql: where.length ? "WHERE " + where.join(" AND ") : "", args };
}

export function listAppointments(opts: AppointmentQuery = {}): Appointment[] {
  const w = apptWhere(opts);
  const sql = `SELECT a.*, l.company FROM appointments a LEFT JOIN leads l ON l.id=a.lead_id ${w.sql} ORDER BY a.created_at DESC LIMIT ${Math.max(
    1,
    Math.min(1000, opts.limit ?? 200),
  )} OFFSET ${Math.max(0, Math.floor(opts.offset ?? 0))}`;
  return (autoDb().prepare(sql).all(...w.args) as Row[]).map(toAppt);
}

/** 指定日（JST の "YYYY-MM-DD"）に予定されている、まだ実施前のアポ（時刻順）。scheduled_at は JST の "YYYY-MM-DDTHH:mm"。 */
export function listAppointmentsOn(dateJst: string, limit = 100): Appointment[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateJst)) return [];
  return (
    autoDb()
      .prepare(
        `SELECT a.*, l.company FROM appointments a LEFT JOIN leads l ON l.id=a.lead_id
         WHERE a.status='scheduled' AND a.scheduled_at >= ? AND a.scheduled_at < ? ORDER BY a.scheduled_at ASC LIMIT ?`,
      )
      .all(dateJst, `${dateJst}~`, Math.max(1, Math.min(500, limit))) as Row[]
  ).map(toAppt);
}

/** listAppointments と同じ条件の件数（ページ送り用。limit/offset は無視）。 */
export function countAppointments(opts: AppointmentQuery = {}): number {
  const w = apptWhere(opts);
  return Number((autoDb().prepare(`SELECT COUNT(*) AS n FROM appointments a ${w.sql}`).get(...w.args) as Row).n) || 0;
}

/** 今月のアポ数（キャンセル除く）を事業ごとにまとめて数える（事業ごとに COUNT を繰り返さない）。 */
export function countMonthAppointmentsByBusiness(now = new Date()): Record<string, number> {
  const rows = autoDb()
    .prepare("SELECT business_id AS b, COUNT(*) AS n FROM appointments WHERE created_at>=? AND status!='canceled' GROUP BY business_id")
    .all(monthStartJst(now)) as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.b), Number(r.n) || 0]));
}

/** JST の月初（ISO文字列）。月次目標の集計起点。 */
export function monthStartJst(now = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), 1) - 9 * 3_600_000).toISOString();
}

/** 今月のアポ数（キャンセルは除く）。businessId 省略で全体。 */
export function countMonthAppointments(businessId?: string, now = new Date()): number {
  const since = monthStartJst(now);
  const sql = `SELECT COUNT(*) AS n FROM appointments WHERE created_at>=? AND status!='canceled'${businessId ? " AND business_id=?" : ""}`;
  const r = autoDb().prepare(sql).get(...(businessId ? [since, businessId] : [since])) as Row;
  return Number(r.n) || 0;
}

/* ------------------------------ agent runs ------------------------------ */

export type AgentName = "manager" | "scout" | "analyzer" | "writer" | "reviewer" | "sender" | "form" | "line" | "inbox" | "cycle";

export interface AgentResult {
  ok: boolean;
  count: number; // そのエージェントが処理・生成した件数
  summary: string; // 画面に出す日本語1行
  detail?: unknown;
}

export interface AgentRun {
  id: string;
  agent: AgentName;
  businessId: string;
  startedAt: string;
  finishedAt: string | null;
  ok: boolean;
  count: number;
  summary: string;
}

/** エージェントを実行し、結果を agent_runs に記録する。例外は ok=false として記録し、投げ直さない。 */
export async function recordRun(agent: AgentName, businessId: string, fn: () => Promise<AgentResult>): Promise<AgentResult> {
  const id = randomUUID();
  const d = autoDb();
  d.prepare("INSERT INTO agent_runs (id, agent, business_id, started_at) VALUES (?,?,?,?)").run(id, agent, businessId, new Date().toISOString());
  let res: AgentResult;
  try {
    res = await fn();
  } catch (e) {
    res = { ok: false, count: 0, summary: `エラー: ${e instanceof Error ? e.message : String(e)}` };
  }
  d.prepare("UPDATE agent_runs SET finished_at=?, ok=?, count=?, summary=?, detail=? WHERE id=?").run(
    new Date().toISOString(),
    res.ok ? 1 : 0,
    res.count,
    res.summary,
    res.detail === undefined ? "" : JSON.stringify(res.detail).slice(0, 20_000),
    id,
  );
  return res;
}

export function listAgentRuns(opts: { businessId?: string; agent?: AgentName; limit?: number } = {}): AgentRun[] {
  const where: string[] = [];
  const args: string[] = [];
  if (opts.businessId) (where.push("business_id=?"), args.push(opts.businessId));
  if (opts.agent) (where.push("agent=?"), args.push(opts.agent));
  const sql = `SELECT * FROM agent_runs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY started_at DESC LIMIT ${Math.max(
    1,
    Math.min(500, opts.limit ?? 50),
  )}`;
  return (autoDb().prepare(sql).all(...args) as Row[]).map((r) => ({
    id: s(r.id),
    agent: s(r.agent) as AgentName,
    businessId: s(r.business_id),
    startedAt: s(r.started_at),
    finishedAt: r.finished_at ? s(r.finished_at) : null,
    ok: Number(r.ok) === 1,
    count: Number(r.count) || 0,
    summary: s(r.summary),
  }));
}

/* ------------------------------ call logs ------------------------------ */

export type CallOutcome = "appointment" | "callback" | "materials" | "absent" | "rejected" | "invalid";

export const CALL_OUTCOME_LABEL: Record<CallOutcome, string> = {
  appointment: "アポ獲得",
  callback: "再架電（日時指定）",
  materials: "資料送付で継続",
  absent: "不在・担当者不在",
  rejected: "不要",
  invalid: "番号違い・廃業",
};

/** 架電結果を記録。アポ獲得なら createAppointment まで行う。 */
export function logCall(leadId: string, outcome: CallOutcome, note = "", scheduledAt?: string | null) {
  const now = new Date().toISOString();
  autoDb().prepare("INSERT INTO call_logs (id, lead_id, outcome, note, created_at) VALUES (?,?,?,?,?)").run(randomUUID(), leadId, outcome, note, now);
  logActivity(leadId, `架電: ${CALL_OUTCOME_LABEL[outcome]}${note ? `（${note}）` : ""}`, now);
  if (outcome === "appointment") createAppointment({ leadId, source: "call", scheduledAt, notes: note });
  if (outcome === "rejected") setStatus(leadId, "lost", { lostReason: note || "架電で不要" });
}

/* ------------------------------ helpers ------------------------------ */

/** 事業のゴール設定（未登録の事業は既定値）。 */
export function goalOf(businessId: string, settings = getSettings()): BusinessTarget {
  return settings.targets[businessId] ?? defaultTarget(businessId);
}

export function activeBusinessIds(settings = getSettings()): string[] {
  return BUSINESSES.filter((b) => !b.draft && settings.targets[b.id]?.enabled).map((b) => b.id);
}

export function businessName(id: string): string {
  return getBusiness(id)?.name ?? id;
}
