/**
 * アポの社内通知（Slack・Chatwork・Google Chat・Teams・汎用Webhook）。
 * - emitAppointmentEvent(kind, id) … アポが登録・変更・取消・不在・実施になった所から1行で呼ぶ。
 *   絶対に例外を投げず、待たせない（キューに積むだけ。送信は setImmediate とスケジューラの tick）。
 * - processNotifyQueue() … 送信待ちを送る（失敗は最大5回まで間隔を空けて再送）。朝8時の「今日のアポ」もここで積む。
 * - NOTIFY_MODE=dry（既定）は記録だけで送らない。live で実送信。設定（環境変数）があるチャネルにだけ送る。
 */
import { createHmac, randomUUID } from "node:crypto";
import { autoDb } from "./store";
import { apptLabel, getApptDetail, jstDate, listForExport, parseApptTime, SOURCE_LABEL, STATUS_LABEL, touchAppointment, type ApptDetail } from "./calendar";
import { enqueueSuiteAppointment } from "./suite";

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS notify_events (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, appointment_id TEXT, channel TEXT NOT NULL,
        dedupe_key TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sent_at TEXT,
        UNIQUE(dedupe_key, channel)
      );
      CREATE INDEX IF NOT EXISTS idx_notify_status_next ON notify_events(status, next_at);
      CREATE INDEX IF NOT EXISTS idx_notify_created ON notify_events(created_at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

/* ------------------------------- 種類・チャネル ------------------------------- */

export type ApptEventKind = "created" | "rescheduled" | "canceled" | "no_show" | "done";
export type NotifyKind = ApptEventKind | "daily_summary" | "test";
export type NotifyChannel = "slack" | "chatwork" | "gchat" | "teams" | "webhook";
export type NotifyStatus = "pending" | "sending" | "sent" | "dry" | "failed" | "skipped";

export const KIND_LABEL: Record<NotifyKind, string> = {
  created: "アポ獲得",
  rescheduled: "日程変更",
  canceled: "キャンセル",
  no_show: "不在・すっぽかし",
  done: "実施済み",
  daily_summary: "今日のアポ",
  test: "テスト送信",
};
export const CHANNEL_LABEL: Record<NotifyChannel | "none", string> = {
  slack: "Slack",
  chatwork: "Chatwork",
  gchat: "Google Chat",
  teams: "Microsoft Teams",
  webhook: "汎用Webhook",
  none: "（送信先なし）",
};
export const CHANNELS: NotifyChannel[] = ["slack", "chatwork", "gchat", "teams", "webhook"];

export const MAX_ATTEMPTS = 5;
/** 失敗した n 回目のあと次を試すまで（ms）: 1分・5分・30分・2時間 */
export const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];

const env = (k: string) => process.env[k]?.trim() ?? "";

export function notifyMode(): "dry" | "live" {
  return env("NOTIFY_MODE").toLowerCase() === "live" ? "live" : "dry";
}

export interface ChannelInfo {
  channel: NotifyChannel;
  label: string;
  configured: boolean;
  /** 設定の状態（秘密は伏せる） */
  detail: string;
  envKeys: string[];
}

const mask = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}/…`;
  } catch {
    return "（URLの形式が正しくありません）";
  }
};
const isHttpUrl = (v: string) => /^https?:\/\/[^\s]+$/i.test(v);

export function channelInfo(): ChannelInfo[] {
  const slack = env("SLACK_WEBHOOK_URL");
  const cwTok = env("CHATWORK_API_TOKEN");
  const cwRoom = env("CHATWORK_ROOM_ID");
  const gchat = env("GOOGLE_CHAT_WEBHOOK_URL");
  const teams = env("TEAMS_WEBHOOK_URL");
  const hook = env("APPT_WEBHOOK_URL");
  const secret = env("APPT_WEBHOOK_SECRET");
  return [
    { channel: "slack", label: CHANNEL_LABEL.slack, configured: isHttpUrl(slack), detail: slack ? mask(slack) : "未設定", envKeys: ["SLACK_WEBHOOK_URL"] },
    {
      channel: "chatwork",
      label: CHANNEL_LABEL.chatwork,
      configured: !!cwTok && /^\d+$/.test(cwRoom),
      detail: cwTok && cwRoom ? `ルーム ${cwRoom}` : cwTok ? "CHATWORK_ROOM_ID が未設定" : "未設定",
      envKeys: ["CHATWORK_API_TOKEN", "CHATWORK_ROOM_ID"],
    },
    { channel: "gchat", label: CHANNEL_LABEL.gchat, configured: isHttpUrl(gchat), detail: gchat ? mask(gchat) : "未設定", envKeys: ["GOOGLE_CHAT_WEBHOOK_URL"] },
    { channel: "teams", label: CHANNEL_LABEL.teams, configured: isHttpUrl(teams), detail: teams ? mask(teams) : "未設定", envKeys: ["TEAMS_WEBHOOK_URL"] },
    {
      channel: "webhook",
      label: CHANNEL_LABEL.webhook,
      configured: isHttpUrl(hook),
      detail: hook ? `${mask(hook)}${secret ? "・署名あり" : "・署名なし（APPT_WEBHOOK_SECRET 未設定）"}` : "未設定",
      envKeys: ["APPT_WEBHOOK_URL", "APPT_WEBHOOK_SECRET"],
    },
  ];
}

export function configuredChannels(): NotifyChannel[] {
  return channelInfo()
    .filter((c) => c.configured)
    .map((c) => c.channel);
}

/* ------------------------------- 設定 ------------------------------- */

export interface NotifySettings {
  /** 朝に「今日のアポ一覧」を送る */
  dailySummary: boolean;
  /** 送る時刻（JST・時） */
  dailyHour: number;
}
const SETTINGS_KEY = "notify_settings";
const DAILY_LAST_KEY = "notify_daily_last";

export function getNotifySettings(): NotifySettings {
  const def: NotifySettings = { dailySummary: false, dailyHour: 8 };
  try {
    const r = db().prepare("SELECT value FROM auto_settings WHERE key=?").get(SETTINGS_KEY) as Row | undefined;
    const o = r ? JSON.parse(s(r.value)) : {};
    const h = Number(o.dailyHour);
    return { dailySummary: o.dailySummary === true, dailyHour: Number.isInteger(h) && h >= 0 && h <= 23 ? h : def.dailyHour };
  } catch {
    return def;
  }
}

export function saveNotifySettings(v: NotifySettings) {
  const h = Number.isInteger(v.dailyHour) && v.dailyHour >= 0 && v.dailyHour <= 23 ? v.dailyHour : 8;
  db()
    .prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(SETTINGS_KEY, JSON.stringify({ dailySummary: !!v.dailySummary, dailyHour: h }));
}

/* ------------------------------- 中身（payload） ------------------------------- */

export interface ApptPayload {
  id: string;
  lead_id: string;
  business_id: string;
  business_name: string;
  company: string;
  contact_name: string;
  phone: string;
  email: string;
  /** JST の壁時計 "YYYY-MM-DDTHH:mm"（登録時の値そのまま。未定は null） */
  scheduled_at: string | null;
  /** 同じ時刻の ISO 8601（UTC）。日付だけ・未定は null */
  scheduled_at_iso: string | null;
  scheduled_label: string;
  status: string;
  status_label: string;
  method: string;
  source: string;
  source_label: string;
  location: string;
  notes: string;
  lead_url: string;
  created_at: string;
}

export interface NotifyEventBody {
  event_id: string;
  type: string; // appointment.created など / appointments.daily / test
  kind: NotifyKind;
  occurred_at: string;
  appointment?: ApptPayload;
  previous_scheduled_at?: string | null;
  previous_appointment_id?: string | null;
  date?: string;
  appointments?: ApptPayload[];
  message?: string;
}

export function apptPayload(a: ApptDetail): ApptPayload {
  const t = parseApptTime(a.scheduledAt);
  return {
    id: a.id,
    lead_id: a.leadId,
    business_id: a.businessId,
    business_name: a.businessName,
    company: a.company,
    contact_name: a.contactName,
    phone: a.phone,
    email: a.email,
    scheduled_at: a.scheduledAt,
    scheduled_at_iso: t?.kind === "time" ? new Date(t.epoch).toISOString() : null,
    scheduled_label: apptLabel(a.scheduledAt, true),
    status: a.status,
    status_label: STATUS_LABEL[a.status] ?? a.status,
    method: a.method,
    source: a.source,
    source_label: SOURCE_LABEL[a.source] ?? a.source,
    location: a.location,
    notes: a.notes,
    lead_url: a.leadUrl,
    created_at: a.createdAt,
  };
}

const typeOf = (k: NotifyKind) => (k === "daily_summary" ? "appointments.daily" : k === "test" ? "test" : `appointment.${k}`);

/** 人が読む本文（Slack・Chatwork・Google Chat・Teams 共通） */
export function messageText(ev: NotifyEventBody): { title: string; body: string } {
  if (ev.kind === "test") return { title: "【テスト】営業オートパイロット", body: ev.message ?? "通知のテスト送信です。このメッセージが見えれば設定は正しく動いています。" };
  if (ev.kind === "daily_summary") {
    const list = ev.appointments ?? [];
    const title = `【今日のアポ】${apptLabel(ev.date ?? "")} ${list.length}件`;
    const body = list.length
      ? list
          .map((a) => `・${a.scheduled_label.replace(/^.*?\) /, "")} ${a.company}（${a.business_name}）${a.method ? ` ${a.method}` : ""}${a.contact_name ? ` ${a.contact_name}様` : ""}${a.phone ? ` TEL ${a.phone}` : ""}\n  ${a.lead_url}`)
          .join("\n")
      : "今日の予定はありません。";
    return { title, body };
  }
  const a = ev.appointment!;
  const title = `【${KIND_LABEL[ev.kind]}】${a.company}（${a.business_name}）`;
  const lines = [
    ev.kind === "rescheduled" && ev.previous_scheduled_at
      ? `日時: ${apptLabel(ev.previous_scheduled_at, true)} → ${a.scheduled_label}`
      : `日時: ${a.scheduled_label}`,
    a.contact_name && `担当者: ${a.contact_name}`,
    a.phone && `電話: ${a.phone}`,
    a.email && `メール: ${a.email}`,
    a.method && `方法: ${a.method}`,
    a.location && `場所: ${a.location}`,
    `経路: ${a.source_label}`,
    a.notes && `メモ: ${a.notes.slice(0, 500)}`,
    a.lead_url,
  ].filter(Boolean);
  return { title, body: lines.join("\n") };
}

export interface HttpRequestSpec {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

/** HMAC-SHA256 の署名（"sha256=<hex>"）。受け手は生の本文で同じ計算をして比べる */
export function signBody(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

/** チャネルごとの HTTP リクエスト（送る直前に組み立てる） */
export function buildRequest(channel: NotifyChannel, ev: NotifyEventBody, now = new Date()): HttpRequestSpec {
  const { title, body } = messageText(ev);
  const text = `${title}\n${body}`;
  switch (channel) {
    case "slack":
      return { url: env("SLACK_WEBHOOK_URL"), method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) };
    case "gchat":
      return { url: env("GOOGLE_CHAT_WEBHOOK_URL"), method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ text }) };
    case "teams":
      return { url: env("TEAMS_WEBHOOK_URL"), method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: text.replace(/\n/g, "  \n") }) };
    case "chatwork":
      return {
        url: `https://api.chatwork.com/v2/rooms/${encodeURIComponent(env("CHATWORK_ROOM_ID"))}/messages`,
        method: "POST",
        headers: { "X-ChatWorkToken": env("CHATWORK_API_TOKEN"), "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ body: `[info][title]${title}[/title]${body}[/info]`, self_unread: "0" }).toString(),
      };
    case "webhook": {
      const raw = JSON.stringify({ ...ev, sent_at: now.toISOString() });
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "automation-sales-webhook/1",
        "X-Event-Id": ev.event_id,
        "X-Event-Type": ev.type,
      };
      const secret = env("APPT_WEBHOOK_SECRET");
      if (secret) headers["X-Signature"] = signBody(raw, secret);
      return { url: env("APPT_WEBHOOK_URL"), method: "POST", headers, body: raw };
    }
  }
}

/* ------------------------------- 積む ------------------------------- */

function insertRows(kind: NotifyKind, appointmentId: string | null, dedupeKey: string, ev: NotifyEventBody, now: Date): number {
  const d = db();
  const mode = notifyMode();
  const channels = configuredChannels();
  const at = now.toISOString();
  const ins = d.prepare(
    "INSERT INTO notify_events (id, kind, appointment_id, channel, dedupe_key, payload, status, attempts, next_at, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,?,0,?,?,?,?) ON CONFLICT(dedupe_key, channel) DO NOTHING",
  );
  let pending = 0;
  if (!channels.length) {
    ins.run(randomUUID(), kind, appointmentId, "none", dedupeKey, JSON.stringify(ev), "skipped", at, "送信先が未設定", at, at);
    return 0;
  }
  for (const ch of channels) {
    const status: NotifyStatus = mode === "live" ? "pending" : "dry";
    const r = ins.run(randomUUID(), kind, appointmentId, ch, dedupeKey, JSON.stringify(ev), status, at, mode === "live" ? "" : "NOTIFY_MODE=dry のため記録のみ", at, at);
    if (Number(r.changes) === 1 && status === "pending") pending++;
  }
  return pending;
}

/** 送信を後ろで走らせる（呼び出し元を待たせない） */
function kick() {
  setImmediate(() => {
    processNotifyQueue().catch(() => {});
  });
}

/**
 * アポのできごとを通知キューに積む（hook）。例外は投げない・送信を待たない。
 * created は「いま登録されたアポ」だけ（createAppointment が既存を返した場合は数分以上前なので積まない）。
 */
export function emitAppointmentEvent(
  kind: ApptEventKind,
  appointmentId: string | null | undefined,
  extra: { previousAt?: string | null; previousId?: string | null; now?: Date; origin?: string } = {},
): void {
  try {
    if (!appointmentId) return;
    const now = extra.now ?? new Date();
    touchAppointment(appointmentId, now); // 購読カレンダーの SEQUENCE / LAST-MODIFIED
    const a = getApptDetail(appointmentId);
    if (!a) return;
    if (kind === "created") {
      const created = Date.parse(a.createdAt);
      if (Number.isFinite(created) && now.getTime() - created > 10 * 60_000) return;
    }
    const ev: NotifyEventBody = {
      event_id: randomUUID(),
      type: typeOf(kind),
      kind,
      occurred_at: now.toISOString(),
      appointment: apptPayload(a),
      ...(kind === "rescheduled" ? { previous_scheduled_at: extra.previousAt ?? null, previous_appointment_id: extra.previousId ?? null } : {}),
    };
    enqueueSuiteAppointment(kind, a.id, { now, origin: extra.origin }); // 営業スイート（SUITE_URL があるときだけ・例外を投げない）
    const key = kind === "created" ? `created:${a.id}` : `${kind}:${a.id}:${a.scheduledAt ?? ""}`;
    if (insertRows(kind, a.id, key, ev, now) > 0) kick();
  } catch (e) {
    try {
      console.error("[notify] 通知の記録に失敗:", e instanceof Error ? e.message : e);
    } catch {}
  }
}

/** 状態の変更（実施・不在・キャンセル）を通知の種類に。予定へ戻すのは通知しない */
export function kindForStatus(status: string): ApptEventKind | null {
  return status === "done" ? "done" : status === "no_show" ? "no_show" : status === "canceled" ? "canceled" : null;
}

/* ------------------------------- 送る ------------------------------- */

export interface SendOutcome {
  ok: boolean;
  status?: number;
  error?: string;
  /** 再送しても無駄（4xx） */
  permanent?: boolean;
}

export async function deliver(req: HttpRequestSpec, timeoutMs = 10_000): Promise<SendOutcome> {
  try {
    const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    if (res.ok) {
      // Slack 等は本文が "ok"。読み捨てて接続を返す
      await res.text().catch(() => "");
      return { ok: true, status: res.status };
    }
    const t = (await res.text().catch(() => "")).slice(0, 200);
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    return { ok: false, status: res.status, error: `HTTP ${res.status}${t ? `: ${t}` : ""}`, permanent };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface QueueResult {
  sent: number;
  failed: number;
  retried: number;
  daily: boolean;
}

type G = typeof globalThis & { __notifyRunning?: boolean };

/** 送信待ちを送る（スケジューラの tick と、積んだ直後に呼ばれる）。二重に走らない。 */
export async function processNotifyQueue(now = new Date(), opts: { limit?: number } = {}): Promise<QueueResult> {
  const out: QueueResult = { sent: 0, failed: 0, retried: 0, daily: false };
  const g = globalThis as G;
  if (g.__notifyRunning) return out;
  g.__notifyRunning = true;
  try {
    try {
      out.daily = maybeEnqueueDailySummary(now);
    } catch (e) {
      console.error("[notify] 今日のアポの作成に失敗:", e instanceof Error ? e.message : e);
    }
    const d = db();
    const nowIso = now.toISOString();
    // sending のまま残った物（途中で落ちた）は期限が来たら送り直す
    const rows = d
      .prepare("SELECT * FROM notify_events WHERE status IN ('pending','sending') AND next_at<=? ORDER BY next_at ASC LIMIT ?")
      .all(nowIso, Math.max(1, Math.min(200, opts.limit ?? 50))) as Row[];
    for (const r of rows) {
      const id = s(r.id);
      const lease = new Date(now.getTime() + 5 * 60_000).toISOString();
      const claimed = Number(d.prepare("UPDATE notify_events SET status='sending', next_at=?, updated_at=? WHERE id=? AND status IN ('pending','sending') AND next_at<=?").run(lease, nowIso, id, nowIso).changes) === 1;
      if (!claimed) continue;
      const attempts = (Number(r.attempts) || 0) + 1;
      let res: SendOutcome;
      try {
        const ev = JSON.parse(s(r.payload)) as NotifyEventBody;
        const ch = s(r.channel) as NotifyChannel;
        if (!configuredChannels().includes(ch)) res = { ok: false, error: "送信先の設定が無くなりました", permanent: true };
        else res = await deliver(buildRequest(ch, ev, now));
      } catch (e) {
        res = { ok: false, error: e instanceof Error ? e.message : String(e), permanent: true };
      }
      const at = new Date().toISOString();
      if (res.ok) {
        d.prepare("UPDATE notify_events SET status='sent', attempts=?, last_error='', sent_at=?, updated_at=? WHERE id=?").run(attempts, at, at, id);
        out.sent++;
      } else if (res.permanent || attempts >= MAX_ATTEMPTS) {
        d.prepare("UPDATE notify_events SET status='failed', attempts=?, last_error=?, updated_at=? WHERE id=?").run(attempts, s(res.error).slice(0, 500), at, id);
        out.failed++;
      } else {
        const next = new Date(now.getTime() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]).toISOString();
        d.prepare("UPDATE notify_events SET status='pending', attempts=?, last_error=?, next_at=?, updated_at=? WHERE id=?").run(attempts, s(res.error).slice(0, 500), next, at, id);
        out.retried++;
      }
    }
  } finally {
    g.__notifyRunning = false;
  }
  return out;
}

/** 失敗した通知をもう一度送る（画面のボタン） */
export function retryNotifyEvent(id: string, now = new Date()): boolean {
  const ok = Number(db().prepare("UPDATE notify_events SET status='pending', attempts=0, next_at=?, updated_at=? WHERE id=? AND status='failed'").run(now.toISOString(), now.toISOString(), id).changes) === 1;
  if (ok) kick();
  return ok;
}

/* ------------------------------- 今日のアポ ------------------------------- */

/** 今日（JST）の予定中のアポ。時刻順 */
export function todaysAppointments(now = new Date()): ApptPayload[] {
  const date = jstDate(now.getTime());
  return listForExport({ from: date, to: date, limit: 500 })
    .filter((a) => a.status === "scheduled" && a.scheduledAt)
    .map(apptPayload);
}

/** 設定がオンで、JSTの送信時刻を過ぎていて、今日まだなら「今日のアポ」を積む（0件の日は送らない） */
export function maybeEnqueueDailySummary(now = new Date(), force = false): boolean {
  const st = getNotifySettings();
  if (!st.dailySummary && !force) return false;
  const jstHour = new Date(now.getTime() + 9 * 3_600_000).getUTCHours();
  if (!force && jstHour < st.dailyHour) return false;
  const date = jstDate(now.getTime());
  const d = db();
  const last = d.prepare("SELECT value FROM auto_settings WHERE key=?").get(DAILY_LAST_KEY) as Row | undefined;
  if (!force && s(last?.value) === date) return false;
  d.prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(DAILY_LAST_KEY, date);
  const list = todaysAppointments(now);
  if (!list.length && !force) return false;
  const ev: NotifyEventBody = { event_id: randomUUID(), type: typeOf("daily_summary"), kind: "daily_summary", occurred_at: now.toISOString(), date, appointments: list };
  insertRows("daily_summary", null, `daily:${date}${force ? `:${now.getTime()}` : ""}`, ev, now);
  return true;
}

/* ------------------------------- テスト送信 ------------------------------- */

/**
 * テスト送信（画面のボタン）。社内の送信先なので NOTIFY_MODE に関係なく実際に送り、結果を履歴に残す。
 */
export async function sendTestNotification(channel: NotifyChannel, now = new Date()): Promise<{ ok: boolean; message: string }> {
  if (!CHANNELS.includes(channel)) return { ok: false, message: "送信先が正しくありません" };
  if (!configuredChannels().includes(channel)) return { ok: false, message: `${CHANNEL_LABEL[channel]} は未設定です（.env.local に設定してください）` };
  const ev: NotifyEventBody = {
    event_id: randomUUID(),
    type: "test",
    kind: "test",
    occurred_at: now.toISOString(),
    message: `通知のテスト送信です（${CHANNEL_LABEL[channel]}）。このメッセージが見えれば設定は正しく動いています。`,
  };
  const res = await deliver(buildRequest(channel, ev, now));
  const at = new Date().toISOString();
  db()
    .prepare(
      "INSERT INTO notify_events (id, kind, appointment_id, channel, dedupe_key, payload, status, attempts, next_at, last_error, created_at, updated_at, sent_at) VALUES (?,?,?,?,?,?,?,1,?,?,?,?,?)",
    )
    .run(randomUUID(), "test", null, channel, `test:${ev.event_id}`, JSON.stringify(ev), res.ok ? "sent" : "failed", at, res.ok ? "" : s(res.error).slice(0, 500), at, at, res.ok ? at : null);
  return res.ok ? { ok: true, message: `${CHANNEL_LABEL[channel]} にテスト送信しました` } : { ok: false, message: `${CHANNEL_LABEL[channel]} への送信に失敗: ${res.error}` };
}

/* ------------------------------- 履歴 ------------------------------- */

export interface NotifyRecord {
  id: string;
  kind: NotifyKind;
  appointmentId: string | null;
  channel: NotifyChannel | "none";
  status: NotifyStatus;
  attempts: number;
  nextAt: string;
  lastError: string;
  createdAt: string;
  sentAt: string | null;
  title: string;
}

export function listNotifyEvents(opts: { limit?: number; status?: NotifyStatus } = {}): NotifyRecord[] {
  const args: (string | number)[] = [];
  let sql = "SELECT * FROM notify_events";
  if (opts.status) (sql += " WHERE status=?"), args.push(opts.status);
  sql += " ORDER BY created_at DESC LIMIT ?";
  args.push(Math.max(1, Math.min(500, opts.limit ?? 50)));
  return (db().prepare(sql).all(...args) as Row[]).map((r) => {
    let title = "";
    try {
      title = messageText(JSON.parse(s(r.payload))).title;
    } catch {}
    return {
      id: s(r.id),
      kind: s(r.kind) as NotifyKind,
      appointmentId: r.appointment_id ? s(r.appointment_id) : null,
      channel: s(r.channel) as NotifyChannel | "none",
      status: s(r.status) as NotifyStatus,
      attempts: Number(r.attempts) || 0,
      nextAt: s(r.next_at),
      lastError: s(r.last_error),
      createdAt: s(r.created_at),
      sentAt: r.sent_at ? s(r.sent_at) : null,
      title,
    };
  });
}

export function countNotifyByStatus(sinceDays = 7, now = new Date()): Record<string, number> {
  const since = new Date(now.getTime() - sinceDays * 86_400_000).toISOString();
  const rows = db().prepare("SELECT status, COUNT(*) AS n FROM notify_events WHERE created_at>=? GROUP BY status").all(since) as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.status), Number(r.n) || 0]));
}
