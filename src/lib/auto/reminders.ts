/**
 * アポのリマインド（すっぽかし防止）と、すっぽかし後の再調整。
 * - 前日リマインド: 前日 18:00（JST）。それより後に予約が入った場合は、開始の3時間より前ならすぐ送る。
 * - 1時間前リマインド: 開始1時間前〜開始まで。
 * - 結果の記録待ち: 開始から3時間たっても「予定」のままなら、社内タスク（活動ログ＋一覧の「結果を記録」）にする。
 * - すっぽかし（no_show）: 予約リンク付きの再調整の下書き（NS-<アポID先頭8>）を outbox に作り、レビュアー→送信の通常経路に乗せる。
 * 送り先: LINE 連携済み＋LINE 設定済みなら LINE、無ければメール、どちらも無ければ送らず記録だけ。
 * 二重送信防止: appointment_reminders（アポID＋種類が主キー）。MAIL_MODE / LINE_MODE=dry は「dry」として記録し、再送しない。
 * 止め方: 環境変数 REMINDERS_ENABLED=0、または /autopilot/reminders のスイッチ。
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import { getBusiness, type Business } from "../businesses";
import { getLead, logActivity, type Lead } from "../crm";
import { getMailConfig, sendMail } from "../mailer";
import { autoDb, getAppointment, getSettings, type Appointment, type AppointmentStatus } from "./store";
import { bookingUrl, labelJst, METHOD_LABEL, parseJst, type BookingMethod } from "./booking";
import { isLineUserId, lineConfig, linePush, linePushedToday, recordLineMessage } from "./line";
import { markPersonalized } from "./wr-checks";

/* ------------------------------- schema ------------------------------- */

export type ReminderKind = "day_before" | "hour_before" | "result_due" | "no_show";
export type ReminderChannel = "line" | "email" | "none" | "internal";

export const REMINDER_KIND_LABEL: Record<ReminderKind, string> = {
  day_before: "前日リマインド",
  hour_before: "1時間前リマインド",
  result_due: "結果の記録待ち",
  no_show: "すっぽかし→再調整の下書き",
};

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS appointment_reminders (
        appointment_id TEXT NOT NULL, kind TEXT NOT NULL, lead_id TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT 'none', mode TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1,
        attempts INTEGER NOT NULL DEFAULT 1, scheduled_at TEXT, outbox_id TEXT,
        detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (appointment_id, kind)
      );
      CREATE INDEX IF NOT EXISTS idx_appt_reminders_created ON appointment_reminders(created_at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_ATTEMPTS = 3;

export interface ReminderRecord {
  appointmentId: string;
  kind: ReminderKind;
  leadId: string;
  channel: ReminderChannel;
  mode: string; // dry / test / live / skip
  ok: boolean;
  attempts: number;
  scheduledAt: string | null;
  outboxId: string | null;
  detail: string;
  createdAt: string;
  updatedAt: string;
  company?: string;
}

const toRec = (r: Row): ReminderRecord => ({
  appointmentId: s(r.appointment_id),
  kind: s(r.kind) as ReminderKind,
  leadId: s(r.lead_id),
  channel: s(r.channel) as ReminderChannel,
  mode: s(r.mode),
  ok: Number(r.ok) === 1,
  attempts: Number(r.attempts) || 0,
  scheduledAt: r.scheduled_at ? s(r.scheduled_at) : null,
  outboxId: r.outbox_id ? s(r.outbox_id) : null,
  detail: s(r.detail),
  createdAt: s(r.created_at),
  updatedAt: s(r.updated_at),
  company: r.company != null ? s(r.company) : undefined,
});

export function getReminder(appointmentId: string, kind: ReminderKind): ReminderRecord | null {
  const r = db().prepare("SELECT * FROM appointment_reminders WHERE appointment_id=? AND kind=?").get(appointmentId, kind) as Row | undefined;
  return r ? toRec(r) : null;
}

export function listReminders(opts: { appointmentId?: string; limit?: number } = {}): ReminderRecord[] {
  const where = opts.appointmentId ? "WHERE r.appointment_id=?" : "";
  const args = opts.appointmentId ? [opts.appointmentId] : [];
  const sql = `SELECT r.*, l.company FROM appointment_reminders r LEFT JOIN leads l ON l.id=r.lead_id ${where}
    ORDER BY r.updated_at DESC LIMIT ${Math.max(1, Math.min(1000, opts.limit ?? 100))}`;
  db(); // autoDb() が leads も用意する（空DBで JOIN が落ちないように）
  return (autoDb().prepare(sql).all(...args) as Row[]).map(toRec);
}

function record(r: {
  appointmentId: string;
  kind: ReminderKind;
  leadId: string;
  channel: ReminderChannel;
  mode: string;
  ok: boolean;
  scheduledAt: string | null;
  outboxId?: string | null;
  detail: string;
  now: Date;
}) {
  const at = r.now.toISOString();
  db()
    .prepare(
      `INSERT INTO appointment_reminders (appointment_id, kind, lead_id, channel, mode, ok, attempts, scheduled_at, outbox_id, detail, created_at, updated_at)
       VALUES (?,?,?,?,?,?,1,?,?,?,?,?)
       ON CONFLICT(appointment_id, kind) DO UPDATE SET channel=excluded.channel, mode=excluded.mode, ok=excluded.ok,
         attempts=appointment_reminders.attempts+1, outbox_id=COALESCE(excluded.outbox_id, appointment_reminders.outbox_id),
         detail=excluded.detail, updated_at=excluded.updated_at`,
    )
    .run(r.appointmentId, r.kind, r.leadId, r.channel, r.mode, r.ok ? 1 : 0, r.scheduledAt, r.outboxId ?? null, r.detail.slice(0, 500), at, at);
}

/** その種類をまだ処理していない（または失敗で再試行の余地がある）か */
function pending(appointmentId: string, kind: ReminderKind): boolean {
  const r = getReminder(appointmentId, kind);
  return !r || (!r.ok && r.attempts < MAX_ATTEMPTS);
}

/* ------------------------------- settings ------------------------------- */

export interface ReminderSettings {
  enabled: boolean; // 画面のスイッチ（既定 ON）
}

export function getReminderSettings(): ReminderSettings {
  const row = autoDb().prepare("SELECT value FROM auto_settings WHERE key='reminders'").get() as { value?: string } | undefined;
  try {
    const v = row?.value ? (JSON.parse(row.value) as Partial<ReminderSettings>) : {};
    return { enabled: v.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

export function saveReminderSettings(next: ReminderSettings) {
  autoDb()
    .prepare("INSERT INTO auto_settings (key, value) VALUES ('reminders', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify({ enabled: !!next.enabled }));
}

/** 環境変数 REMINDERS_ENABLED（既定 ON。0 / false / off で停止） */
export function remindersEnvEnabled(): boolean {
  const v = (process.env.REMINDERS_ENABLED ?? "").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(v);
}

export function remindersEnabled(): boolean {
  return remindersEnvEnabled() && getReminderSettings().enabled;
}

/* ------------------------------- timing ------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");
/** "YYYY-MM-DD"（JST）の前日 18:00 の epoch ms */
function dayBefore18(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d - 1, 18) - 9 * HOUR;
}

export interface ReminderTiming {
  at: number; // 開始（epoch ms）
  dayBeforeAt: number; // 前日 18:00
  hourBeforeAt: number; // 1時間前
  resultDueAt: number; // 開始＋3時間
}

export function reminderTiming(scheduledAt: string | null): ReminderTiming | null {
  if (!scheduledAt) return null;
  const at = parseJst(scheduledAt.slice(0, 16));
  if (!Number.isFinite(at)) return null;
  return { at, dayBeforeAt: dayBefore18(scheduledAt.slice(0, 10)), hourBeforeAt: at - HOUR, resultDueAt: at + 3 * HOUR };
}

/** 今この時点で送るべきリマインドの種類（送信済みかどうかは見ない） */
export function dueKinds(scheduledAt: string | null, now: Date): ReminderKind[] {
  const t = reminderTiming(scheduledAt);
  if (!t) return [];
  const n = now.getTime();
  const out: ReminderKind[] = [];
  // 前日: 前日18時を過ぎていて、開始まで3時間より長くある（直前の予約は1時間前リマインドに任せる）
  if (n >= t.dayBeforeAt && t.at - n > 3 * HOUR) out.push("day_before");
  if (n >= t.hourBeforeAt && n < t.at) out.push("hour_before");
  if (n >= t.resultDueAt) out.push("result_due");
  return out;
}

/* ------------------------------- content ------------------------------- */

/** アポの実施方法（予約ページの選択 → メモの「予約ページ: 〇〇」→ 不明） */
export function appointmentMethod(a: Appointment): string {
  try {
    const r = getDb().prepare("SELECT method FROM booking_events WHERE appointment_id=? AND method!='' ORDER BY created_at DESC").get(a.id) as
      | { method: string }
      | undefined;
    if (r?.method) return METHOD_LABEL[r.method as BookingMethod] ?? r.method;
  } catch {
    /* booking_events 未作成 */
  }
  const m = /予約ページ:\s*([^\s/]+)/.exec(a.notes);
  return m ? m[1] : "";
}

/** 自社の連絡先（事業定義の電話・メール、無ければ返信先） */
export function ourContact(b: Business | undefined): string {
  const parts: string[] = [];
  for (const [k, v] of b?.info?.company ?? []) {
    if (v.includes("未確認")) continue;
    if (/電話|TEL/i.test(k)) parts.push(`TEL ${v}`);
    else if (/メール|mail/i.test(k)) parts.push(v);
  }
  if (!parts.length) {
    const c = getMailConfig();
    const addr = c.replyTo || c.from;
    if (addr) parts.push(addr);
  }
  return parts.join(" / ");
}

function greeting(lead: Lead) {
  return `${lead.company}\n${lead.contactName ? `${lead.contactName}様` : "ご担当者様"}`;
}

export function reminderMessage(kind: "day_before" | "hour_before", a: Appointment, lead: Lead, now = new Date()): { subject: string; body: string; line: string } {
  const b = getBusiness(lead.businessId);
  const when = labelJst(a.scheduledAt!.slice(0, 16), true);
  const method = appointmentMethod(a);
  const contact = ourContact(b);
  const url = bookingUrl(lead.id, now);
  const sender = b?.sender ?? "メディアブレイン 営業担当";
  const lead1 = kind === "day_before" ? "明日のお約束のご確認です。" : "まもなくお約束の時間です。";
  const subject = `【${b?.short ?? "ご予約"}】${kind === "day_before" ? "明日" : "本日"}のお約束のご確認（${labelJst(a.scheduledAt!.slice(0, 16))}）`;
  const lines = [
    `日時: ${when}`,
    method ? `方法: ${method}` : "",
    `内容: ${b?.cta ?? "お打ち合わせ"}`,
    contact ? `連絡先: ${sender}（${contact}）` : `連絡先: ${sender}`,
  ].filter(Boolean);
  const body = [
    greeting(lead),
    "",
    `${sender}です。`,
    lead1,
    "",
    ...lines,
    "",
    "ご都合が変わった場合は、こちらから日時の変更・お取り消しができます。",
    url,
    "",
    "どうぞよろしくお願いいたします。",
    "",
    sender,
  ].join("\n");
  const line = [`${lead.company} ${lead.contactName ? `${lead.contactName}様` : "ご担当者様"}`, lead1, ...lines, "", "日時の変更・お取り消しはこちら", url].join("\n");
  return { subject, body, line };
}

/* ------------------------------- channel ------------------------------- */

export type Channel = { kind: "line"; to: string } | { kind: "email"; to: string } | { kind: "none"; reason: string };

/** LINE 連携済み＋LINE 設定済み → LINE、メールあり → メール、どちらも無し → 送らない */
export function chooseChannel(lead: Lead): Channel {
  const cfg = lineConfig();
  if (isLineUserId(lead.lineId) && !lead.meta.lineBlocked && cfg.configured) return { kind: "line", to: lead.lineId.trim() };
  const email = lead.email.trim();
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { kind: "email", to: email };
  return { kind: "none", reason: "LINE未連携・メールアドレスなし" };
}

/** 試験用: 送信手段の差し替え */
export interface ReminderTransport {
  line(to: string, text: string, retryKey: string): Promise<{ ok: boolean; status: number; message: string }>;
  mail(input: { to: string; subject: string; body: string; leadId: string }): Promise<{ ok: boolean; sent: boolean; message: string; deferred?: string }>;
}
const defaultTransport: ReminderTransport = { line: linePush, mail: sendMail };
let transport: ReminderTransport = defaultTransport;
export function setReminderTransport(t: Partial<ReminderTransport> | null) {
  transport = t ? { ...defaultTransport, ...t } : defaultTransport;
}

/** アポID＋種類から決まる LINE 再送キー（UUID 形式） */
function retryKey(appointmentId: string, kind: string): string {
  const h = Buffer.from(`${appointmentId}:${kind}`).toString("hex").padEnd(32, "0").slice(-32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type SendOutcome = { status: "recorded"; mode: string; ok: boolean; channel: ReminderChannel; detail: string } | { status: "held"; detail: string };

async function deliver(kind: "day_before" | "hour_before", a: Appointment, lead: Lead, now: Date): Promise<SendOutcome> {
  const msg = reminderMessage(kind, a, lead, now);
  if (lead.unsubscribed) return { status: "recorded", mode: "skip", ok: true, channel: "none", detail: "配信停止のリードのため送っていません" };
  const ch = chooseChannel(lead);
  const autoSend = getSettings().autoSend;

  if (ch.kind === "line") {
    const cfg = lineConfig();
    if (cfg.mode === "dry") {
      recordLineMessage({ kind: "push", userId: ch.to, leadId: lead.id, mode: "dry", ok: true, text: msg.line });
      return { status: "recorded", mode: "dry", ok: true, channel: "line", detail: "LINE ドライラン（LINE_MODE=dry のため未送信）" };
    }
    if (!autoSend) return { status: "held", detail: "自動送信オフのため保留" };
    if (linePushedToday(now) >= cfg.dailyLimit) return { status: "held", detail: `LINE の本日の上限（${cfg.dailyLimit}通）に到達` };
    const r = await transport.line(ch.to, msg.line, retryKey(a.id, kind));
    recordLineMessage({ kind: "push", userId: ch.to, leadId: lead.id, mode: "live", ok: r.ok, status: r.status, text: msg.line, error: r.ok ? "" : r.message });
    return { status: "recorded", mode: "live", ok: r.ok, channel: "line", detail: r.ok ? "LINE で送信" : r.message };
  }

  if (ch.kind === "email") {
    const mode = getMailConfig().mode;
    if (mode === "live" && !autoSend) return { status: "held", detail: "自動送信オフのため保留" };
    const r = await transport.mail({ to: ch.to, subject: msg.subject, body: msg.body, leadId: lead.id });
    if (r.deferred) return { status: "held", detail: r.message };
    return { status: "recorded", mode, ok: r.ok, channel: "email", detail: r.message };
  }

  return { status: "recorded", mode: "skip", ok: true, channel: "none", detail: `送り先なし（${ch.reason}）` };
}

/* ------------------------------- no-show ------------------------------- */

export function noShowStepKey(appointmentId: string): string {
  return `NS-${appointmentId.slice(0, 8)}`;
}

export function noShowDraft(lead: Lead, a: Appointment, channel: "email" | "line", now = new Date()): { subject: string; body: string } {
  const b = getBusiness(lead.businessId);
  const sender = b?.sender ?? "メディアブレイン 営業担当";
  const when = a.scheduledAt ? labelJst(a.scheduledAt.slice(0, 16)) : "";
  const url = bookingUrl(lead.id, now);
  if (channel === "line") {
    return {
      subject: "日程の再調整のお願い",
      body: [
        `${lead.company} ${lead.contactName ? `${lead.contactName}様` : "ご担当者様"}`,
        `${when ? `${when}の` : "先日の"}お約束の件で、お会いできず失礼いたしました。`,
        "ご都合のよい日時を、こちらからあらためてお選びいただけます。",
        url,
        sender,
      ].join("\n"),
    };
  }
  return {
    subject: `【${b?.short ?? "ご案内"}】日程の再調整のお願い`.slice(0, 60),
    body: [
      greeting(lead),
      "",
      `${sender}です。`,
      `${when ? `${when}に` : "先日"}お約束をいただいておりましたが、当日はお会いできず失礼いたしました。`,
      "お忙しいところ、ご都合がつかなかったことと存じます。",
      "",
      `あらためて「${b?.cta ?? "お打ち合わせ"}」のお時間をいただけましたら幸いです。`,
      "ご都合のよい日時は、こちらからそのままお選びいただけます（ご返信は不要です）。",
      url,
      "",
      "ご不明点は、このメールにご返信ください。",
      "",
      sender,
    ].join("\n"),
  };
}

export interface NoShowResult {
  created: boolean;
  outboxId: string | null;
  message: string;
}

function curStage(lead: Lead): "A" | "B" | "C" {
  return lead.stage === "A" || lead.stage === "B" || lead.stage === "C" ? lead.stage : "B";
}

/** すっぽかし → 再調整の下書きを作る（同じアポには1回だけ） */
function createNoShowDraft(a: Appointment, now: Date): NoShowResult {
  const done = getReminder(a.id, "no_show");
  if (done) return { created: false, outboxId: done.outboxId, message: "再調整の下書きは作成済みです" };
  const lead = getLead(a.leadId);
  if (!lead) return { created: false, outboxId: null, message: "リードが見つかりません" };
  const stepKey = noShowStepKey(a.id);
  const exists = getDb().prepare("SELECT id FROM outbox WHERE lead_id=? AND step_key=?").get(lead.id, stepKey) as { id: string } | undefined;
  if (exists) {
    record({ appointmentId: a.id, kind: "no_show", leadId: lead.id, channel: "internal", mode: "draft", ok: true, scheduledAt: a.scheduledAt, outboxId: exists.id, detail: "下書き作成済み", now });
    return { created: false, outboxId: exists.id, message: "再調整の下書きは作成済みです" };
  }
  if (lead.unsubscribed) {
    record({ appointmentId: a.id, kind: "no_show", leadId: lead.id, channel: "none", mode: "skip", ok: true, scheduledAt: a.scheduledAt, detail: "配信停止のため下書きを作りません", now });
    logActivity(lead.id, "すっぽかし: 配信停止のリードのため再調整の下書きは作りません（必要なら電話で）", now.toISOString());
    return { created: false, outboxId: null, message: "配信停止のリードのため下書きを作りません" };
  }
  const lineOk = isLineUserId(lead.lineId) && !lead.meta.lineBlocked;
  const channel: "email" | "line" | null = lineOk ? "line" : lead.email.trim() ? "email" : null;
  if (!channel) {
    record({ appointmentId: a.id, kind: "no_show", leadId: lead.id, channel: "none", mode: "skip", ok: true, scheduledAt: a.scheduledAt, detail: "LINE・メールが無いため下書きなし", now });
    logActivity(lead.id, "すっぽかし: LINE・メールが無いため再調整の下書きを作れません。電話で再調整してください", now.toISOString());
    return { created: false, outboxId: null, message: "LINE・メールが無いため下書きを作れません（電話で再調整）" };
  }
  const d = noShowDraft(lead, a, channel, now);
  const id = randomUUID();
  const res = getDb()
    .prepare(
      `INSERT OR IGNORE INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
       VALUES (?,?,?,?,?, NULL, ?, ?, 'draft', ?, ?)`,
    )
    .run(id, lead.id, stepKey, curStage(lead), channel, d.subject.slice(0, 300), d.body, now.toISOString(), now.toISOString());
  if (Number(res.changes) === 0) return { created: false, outboxId: null, message: "下書きを作れませんでした" };
  markPersonalized(id, "template", "すっぽかし後の再調整（ライターの清書対象外）");
  record({ appointmentId: a.id, kind: "no_show", leadId: lead.id, channel, mode: "draft", ok: true, scheduledAt: a.scheduledAt, outboxId: id, detail: `${channel === "line" ? "LINE" : "メール"}の再調整下書きを作成`, now });
  logActivity(lead.id, `すっぽかし → 再調整の下書き ${stepKey}（${channel === "line" ? "LINE" : "メール"}・予約リンク付き）を作成`, now.toISOString());
  return { created: true, outboxId: id, message: `再調整の下書き（${channel === "line" ? "LINE" : "メール"}）を作成しました` };
}

/**
 * アポの状態が変わったときに呼ぶ（/appointments のボタンの server action から）。
 * no_show なら再調整の下書きを作る。それ以外は何もしない。例外は投げない。
 */
export function onAppointmentStatusChanged(id: string, status: AppointmentStatus, now = new Date()): NoShowResult | null {
  try {
    if (status !== "no_show") return null;
    const a = getAppointment(id);
    if (!a || a.status !== "no_show") return null;
    return createNoShowDraft(a, now);
  } catch (e) {
    console.error("[reminders] すっぽかし処理に失敗:", e instanceof Error ? e.message : e);
    return { created: false, outboxId: null, message: `エラー: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/* --------------------------------- main --------------------------------- */

export interface ReminderRunResult {
  ok: boolean;
  enabled: boolean;
  sent: number; // 実送信（test/live）
  dry: number;
  skipped: number; // 送り先なし・配信停止
  failed: number;
  held: number; // 自動送信オフ・上限で保留（次回再判定）
  resultDue: number;
  noShowDrafts: number;
  summary: string;
  detail: { appointmentId: string; kind: ReminderKind; result: string }[];
}

const NO_SHOW_SWEEP_DAYS = 14;

/** 定時（10分ごと）に呼ぶ。リマインド送信・結果記録待ちの社内タスク・すっぽかしの下書き。例外は投げない。 */
export async function sendDueReminders(now = new Date()): Promise<ReminderRunResult> {
  const res: ReminderRunResult = { ok: true, enabled: true, sent: 0, dry: 0, skipped: 0, failed: 0, held: 0, resultDue: 0, noShowDrafts: 0, summary: "", detail: [] };
  if (!remindersEnabled()) {
    res.enabled = false;
    res.summary = remindersEnvEnabled() ? "リマインドは画面のスイッチで停止中" : "リマインドは停止中（REMINDERS_ENABLED=0）";
    return res;
  }
  db();
  const rows = autoDb()
    .prepare("SELECT id FROM appointments WHERE scheduled_at IS NOT NULL AND scheduled_at!='' AND status IN ('scheduled','no_show')")
    .all() as Row[];

  for (const row of rows) {
    const a = getAppointment(s(row.id));
    if (!a || !a.scheduledAt) continue;
    try {
      if (a.status === "no_show") {
        const t = reminderTiming(a.scheduledAt);
        if (t && now.getTime() - t.at > NO_SHOW_SWEEP_DAYS * DAY) continue; // 昔のすっぽかしには今さら送らない
        if (getReminder(a.id, "no_show")) continue;
        const r = createNoShowDraft(a, now);
        if (r.created) res.noShowDrafts++;
        res.detail.push({ appointmentId: a.id, kind: "no_show", result: r.message });
        continue;
      }
      if (a.status !== "scheduled") continue;
      const lead = getLead(a.leadId);
      if (!lead) continue;
      for (const kind of dueKinds(a.scheduledAt, now)) {
        if (!pending(a.id, kind)) continue;
        if (kind === "result_due") {
          record({ appointmentId: a.id, kind, leadId: lead.id, channel: "internal", mode: "task", ok: true, scheduledAt: a.scheduledAt, detail: "結果を記録してください", now });
          logActivity(lead.id, `【要対応】アポ（${labelJst(a.scheduledAt.slice(0, 16))}）の結果を記録してください（実施・不在・キャンセル）`, now.toISOString());
          res.resultDue++;
          res.detail.push({ appointmentId: a.id, kind, result: "社内タスク: 結果を記録" });
          continue;
        }
        const out = await deliver(kind as "day_before" | "hour_before", a, lead, now);
        if (out.status === "held") {
          res.held++;
          res.detail.push({ appointmentId: a.id, kind, result: `保留: ${out.detail}` });
          continue;
        }
        record({ appointmentId: a.id, kind, leadId: lead.id, channel: out.channel, mode: out.mode, ok: out.ok, scheduledAt: a.scheduledAt, detail: out.detail, now });
        res.detail.push({ appointmentId: a.id, kind, result: out.detail });
        if (!out.ok) {
          res.failed++;
          logActivity(lead.id, `${REMINDER_KIND_LABEL[kind]}の送信に失敗（${out.detail}）`, now.toISOString());
        } else if (out.mode === "dry") {
          res.dry++;
        } else if (out.mode === "skip") {
          res.skipped++;
          logActivity(lead.id, `${REMINDER_KIND_LABEL[kind]}: ${out.detail}`, now.toISOString());
        } else {
          res.sent++;
          logActivity(lead.id, `${REMINDER_KIND_LABEL[kind]}を送信（${out.channel === "line" ? "LINE" : "メール"}${out.mode === "test" ? "・テスト宛" : ""}）`, now.toISOString());
        }
      }
    } catch (e) {
      res.failed++;
      res.detail.push({ appointmentId: a.id, kind: "day_before", result: `エラー: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  const parts: string[] = [];
  if (res.sent) parts.push(`送信 ${res.sent}件`);
  if (res.dry) parts.push(`ドライラン ${res.dry}件`);
  if (res.skipped) parts.push(`送り先なし ${res.skipped}件`);
  if (res.failed) parts.push(`失敗 ${res.failed}件`);
  if (res.held) parts.push(`保留 ${res.held}件`);
  if (res.resultDue) parts.push(`結果の記録待ち ${res.resultDue}件`);
  if (res.noShowDrafts) parts.push(`再調整の下書き ${res.noShowDrafts}件`);
  res.ok = res.failed === 0;
  res.summary = parts.length ? `リマインド: ${parts.join("・")}` : "リマインド: 対象なし";
  return res;
}

/* ------------------------------- screens ------------------------------- */

/** 開始から3時間たっても「予定」のままのアポ（/appointments の「結果を記録」表示用） */
export function listResultDue(opts: { limit?: number } = {}): (Appointment & { flaggedAt: string })[] {
  db();
  // 性能: アポ・会社名は結合して1回で読む（行ごとに getAppointment・getLead していた）
  const rows = autoDb()
    .prepare(
      `SELECT a.*, COALESCE(l.company, '') AS company, r.created_at AS flagged_at FROM appointment_reminders r
       JOIN appointments a ON a.id=r.appointment_id LEFT JOIN leads l ON l.id=a.lead_id
       WHERE r.kind='result_due' AND a.status='scheduled' ORDER BY a.scheduled_at${opts.limit != null ? ` LIMIT ${Math.max(0, Math.floor(opts.limit))}` : ""}`,
    )
    .all() as Row[];
  return rows.map((r) => ({
    id: s(r.id),
    leadId: s(r.lead_id),
    businessId: s(r.business_id),
    source: s(r.source) as Appointment["source"],
    scheduledAt: r.scheduled_at ? s(r.scheduled_at) : null,
    status: s(r.status) as Appointment["status"],
    notes: s(r.notes),
    createdAt: s(r.created_at),
    company: s(r.company),
    flaggedAt: s(r.flagged_at),
  }));
}

/** 「結果を記録」待ちのアポの件数 */
export function countResultDue(): number {
  db();
  const r = autoDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM appointment_reminders r JOIN appointments a ON a.id=r.appointment_id WHERE r.kind='result_due' AND a.status='scheduled'",
    )
    .get() as Row;
  return Number(r.n) || 0;
}

/** アポIDが「結果を記録」待ちか */
export function needsResult(appointmentId: string): boolean {
  const a = getAppointment(appointmentId);
  return !!a && a.status === "scheduled" && !!getReminder(appointmentId, "result_due");
}

/** needsResult() を複数のアポでまとめて判定する（一覧の行ごとに2回 SELECT しない）。 */
export function resultDueSet(appointmentIds: Iterable<string>): Set<string> {
  db();
  const ids = [...new Set(appointmentIds)].filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = autoDb()
      .prepare(
        `SELECT a.id FROM appointments a JOIN appointment_reminders r ON r.appointment_id=a.id AND r.kind='result_due'
         WHERE a.status='scheduled' AND a.id IN (${chunk.map(() => "?").join(",")})`,
      )
      .all(...chunk) as Row[];
    for (const r of rows) out.add(s(r.id));
  }
  return out;
}

export interface UpcomingReminder {
  appointment: Appointment;
  method: string;
  channel: Channel;
  timing: ReminderTiming;
  records: Partial<Record<ReminderKind, ReminderRecord>>;
}

/** これからのアポ（予定中・開始前〜開始3時間後）と、リマインドの予定・実績 */
export function listUpcoming(now = new Date(), limit = 100): UpcomingReminder[] {
  db();
  const from = `${new Date(now.getTime() + 9 * HOUR - 3 * HOUR).toISOString().slice(0, 10)}T00:00`;
  const rows = autoDb()
    .prepare("SELECT id FROM appointments WHERE status='scheduled' AND scheduled_at IS NOT NULL AND scheduled_at>=? ORDER BY scheduled_at LIMIT ?")
    .all(from, limit) as Row[];
  const out: UpcomingReminder[] = [];
  for (const r of rows) {
    const a = getAppointment(s(r.id));
    const t = a && reminderTiming(a.scheduledAt);
    if (!a || !t || now.getTime() > t.resultDueAt) continue;
    const lead = getLead(a.leadId);
    const records: Partial<Record<ReminderKind, ReminderRecord>> = {};
    for (const rec of listReminders({ appointmentId: a.id })) records[rec.kind] = rec;
    out.push({
      appointment: { ...a, company: lead?.company ?? "" },
      method: appointmentMethod(a),
      channel: lead ? chooseChannel(lead) : { kind: "none", reason: "リードなし" },
      timing: t,
      records,
    });
  }
  return out;
}

/** epoch ms → "12月22日(火) 18:00" */
export function labelEpoch(t: number): string {
  const j = new Date(t + 9 * HOUR);
  return labelJst(`${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}T${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`);
}
