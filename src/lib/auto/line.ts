/**
 * LINE 公式アカウント連携（Messaging API）。
 * - 送信: push（userId 宛）・reply（Webhook の replyToken）・プロフィール取得・Bot 情報（接続テスト）
 * - Webhook: 署名検証（HMAC-SHA256・base64・定数時間比較）→ イベントを保存（webhookEventId で重複排除）→ 処理
 * - リード連携: LINE の userId は相手が友だち追加して初めて分かるので、リードごとの「連携コード」を
 *   文面に入れて送ってもらい、届いたら leads.line_id に userId を保存する。
 * - 連携済みの人からの文面は受付エージェント（inbox.processOne）に渡し、アポ・配信停止・お断りを自動で処理。
 * 安全装置: LINE_MODE=live のときだけ実際に送る（既定 dry＝記録だけ）。push は1日上限 LINE_DAILY_LIMIT（JST）。
 */
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "../db";
import { getLead, logActivity, type Lead } from "../crm";
import { autoDb } from "./store";
import { bookingUrl } from "./booking";
import { addManualInbound, processOne } from "./inbox";

/* ------------------------------- config ------------------------------- */

export type LineMode = "dry" | "live";

export interface LineConfig {
  mode: LineMode;
  configured: boolean; // live 送信に必要な鍵がそろっているか
  missing: string[];
  dailyLimit: number;
  addFriendUrl: string;
}

const API = "https://api.line.me/v2/bot";
const env = (k: string) => (process.env[k] ?? "").trim();

export function lineConfig(): LineConfig {
  const missing: string[] = [];
  if (!env("LINE_CHANNEL_ACCESS_TOKEN")) missing.push("LINE_CHANNEL_ACCESS_TOKEN");
  if (!env("LINE_CHANNEL_SECRET")) missing.push("LINE_CHANNEL_SECRET");
  const n = Number(env("LINE_DAILY_LIMIT"));
  return {
    mode: env("LINE_MODE").toLowerCase() === "live" ? "live" : "dry",
    configured: missing.length === 0,
    missing,
    dailyLimit: env("LINE_DAILY_LIMIT") !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 200,
    addFriendUrl: env("LINE_ADD_FRIEND_URL"),
  };
}

/** LINE の userId（友だち追加で分かる内部ID）か。@xxxx のような表示用IDは push に使えない。 */
export const isLineUserId = (v: string | null | undefined) => /^U[0-9a-f]{32}$/.test(String(v ?? "").trim());

/** push の本文上限（Messaging API のテキストメッセージは 5000 字まで） */
export const LINE_TEXT_MAX = 5000;

/* ------------------------------ signature ------------------------------ */

/** Webhook 署名（x-line-signature）を検証する。生のボディで計算すること（JSON を組み直すと一致しない）。 */
export function verifyLineSignature(rawBody: string | Buffer, signature: string | null | undefined, secret = env("LINE_CHANNEL_SECRET")): boolean {
  if (!secret || !signature) return false;
  const want = createHmac("sha256", secret).update(rawBody).digest();
  let got: Buffer;
  try {
    got = Buffer.from(signature.trim(), "base64");
  } catch {
    return false;
  }
  return got.length === want.length && timingSafeEqual(got, want);
}

/* ------------------------------- schema ------------------------------- */

let ready = false;
export function lineDb() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS line_link_codes (
        code TEXT PRIMARY KEY, lead_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
        used_at TEXT, used_by TEXT
      );
      CREATE TABLE IF NOT EXISTS line_users (
        user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL DEFAULT '', lead_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending', followed_at TEXT, unfollowed_at TEXT,
        prompted_at TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS line_events (
        event_id TEXT PRIMARY KEY, type TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '', reply_token TEXT NOT NULL DEFAULT '', event_at TEXT NOT NULL,
        redelivery INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
        result TEXT NOT NULL DEFAULT '', lead_id TEXT, received_at TEXT NOT NULL, processed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_line_events_received ON line_events(received_at);
      CREATE TABLE IF NOT EXISTS line_messages (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '', lead_id TEXT, outbox_id TEXT,
        mode TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0,
        text TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_line_messages_created ON line_messages(created_at);
      CREATE INDEX IF NOT EXISTS idx_line_messages_outbox ON line_messages(outbox_id);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

/** JST の今日0時（ISO） */
export function lineTodayStart(now = new Date()): string {
  const j = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - 9 * 3_600_000).toISOString();
}

/** 本日（JST）の実送信 push 数（1日上限の判定に使う） */
export function linePushedToday(now = new Date()): number {
  return Number(
    (lineDb().prepare("SELECT COUNT(*) AS n FROM line_messages WHERE kind='push' AND mode='live' AND ok=1 AND created_at>=?").get(lineTodayStart(now)) as Row).n,
  ) || 0;
}

export function recordLineMessage(m: {
  kind: "push" | "reply";
  userId: string;
  leadId?: string | null;
  outboxId?: string | null;
  mode: LineMode;
  ok: boolean;
  status?: number;
  text: string;
  error?: string;
}) {
  lineDb()
    .prepare("INSERT INTO line_messages (id, kind, user_id, lead_id, outbox_id, mode, ok, status, text, error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), m.kind, m.userId, m.leadId ?? null, m.outboxId ?? null, m.mode, m.ok ? 1 : 0, m.status ?? 0, m.text.slice(0, 2000), (m.error ?? "").slice(0, 500), new Date().toISOString());
}

/* ------------------------------ API client ------------------------------ */

export interface LineApiResult<T = unknown> {
  ok: boolean;
  status: number;
  message: string;
  data?: T;
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<LineApiResult<T>> {
  const token = env("LINE_CHANNEL_ACCESS_TOKEN");
  if (!token) return { ok: false, status: 0, message: "LINE_CHANNEL_ACCESS_TOKEN が未設定です" };
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    if (res.ok) return { ok: true, status: res.status, message: "OK", data: data as T };
    const msg = data && typeof data === "object" && "message" in data ? String((data as { message: unknown }).message) : text.slice(0, 200);
    return { ok: false, status: res.status, message: `LINE API ${res.status}: ${msg || res.statusText}` };
  } catch (e) {
    return { ok: false, status: 0, message: `LINE API 接続エラー: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const textMessages = (texts: string[]) => texts.filter((t) => t.trim()).slice(0, 5).map((t) => ({ type: "text", text: t.slice(0, LINE_TEXT_MAX) }));

/**
 * userId へ push。retryKey（UUID）を付けると、同じキーの再送は LINE 側で重複配信されない（409 は送信済み扱い）。
 */
export async function linePush(to: string, text: string, retryKey?: string): Promise<LineApiResult> {
  const r = await call("POST", "/message/push", { to, messages: textMessages([text]) }, retryKey ? { "X-Line-Retry-Key": retryKey } : {});
  if (!r.ok && r.status === 409 && retryKey) return { ok: true, status: 409, message: "送信済み（再送キーが一致）" };
  return r;
}

export async function lineReply(replyToken: string, texts: string[]): Promise<LineApiResult> {
  return call("POST", "/message/reply", { replyToken, messages: textMessages(texts) });
}

export async function lineProfile(userId: string): Promise<LineApiResult<{ userId: string; displayName: string; pictureUrl?: string }>> {
  return call("GET", `/profile/${encodeURIComponent(userId)}`);
}

/** 接続テスト（Bot 情報の取得）。セットアップ画面用。メッセージは送らない。 */
export async function checkLineToken(): Promise<{ ok: boolean; message: string; bot?: { displayName: string; basicId: string; userId: string } }> {
  const r = await call<{ displayName?: string; basicId?: string; userId?: string }>("GET", "/info");
  if (!r.ok) return { ok: false, message: r.message };
  const bot = { displayName: s(r.data?.displayName), basicId: s(r.data?.basicId), userId: s(r.data?.userId) };
  return { ok: true, message: `接続OK: ${bot.displayName || "(名称不明)"}${bot.basicId ? `（${bot.basicId}）` : ""}`, bot };
}

/* ------------------------------ link codes ------------------------------ */

// 読み間違えやすい 0/O・1/I/L を除いた英数字
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN = 6;

/** リードの連携コード（6文字）。既にあれば同じものを返す。 */
export function lineLinkCode(leadId: string): string {
  const d = lineDb();
  const cur = d.prepare("SELECT code FROM line_link_codes WHERE lead_id=?").get(leadId) as Row | undefined;
  if (cur) return s(cur.code);
  if (!getLead(leadId)) throw new Error("リードが見つかりません");
  for (let i = 0; i < 20; i++) {
    let code = "";
    for (let j = 0; j < CODE_LEN; j++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    const r = d.prepare("INSERT OR IGNORE INTO line_link_codes (code, lead_id, created_at) VALUES (?,?,?)").run(code, leadId, new Date().toISOString());
    if (Number(r.changes) === 1) return code;
    const again = d.prepare("SELECT code FROM line_link_codes WHERE lead_id=?").get(leadId) as Row | undefined;
    if (again) return s(again.code); // 同時に作られた
  }
  throw new Error("連携コードを発行できませんでした");
}

/**
 * まだ LINE 未連携のリード向けの案内文（メール・フォーム・LINE 下書きに差し込む用）。
 * LINE_ADD_FRIEND_URL 未設定、または連携済みなら空文字。
 */
export function lineInviteText(leadId: string): string {
  const url = lineConfig().addFriendUrl;
  const lead = getLead(leadId);
  if (!url || !lead || isLineUserId(lead.lineId)) return "";
  return `LINEでもご案内しています。友だち追加はこちら: ${url}\n友だち追加後にコード ${lineLinkCode(leadId)} を送ってください。`;
}

/** 文中の連携コードを探す（全角・小文字も可）。見つかれば { code, leadId, usedBy } */
export function findLinkCode(text: string): { code: string; leadId: string; usedBy: string | null } | null {
  const t = text.normalize("NFKC").toUpperCase();
  for (const m of t.matchAll(/(?<![A-Z0-9])[A-Z0-9]{6}(?![A-Z0-9])/g)) {
    const r = lineDb().prepare("SELECT code, lead_id, used_by FROM line_link_codes WHERE code=?").get(m[0]) as Row | undefined;
    if (r) return { code: s(r.code), leadId: s(r.lead_id), usedBy: r.used_by ? s(r.used_by) : null };
  }
  return null;
}

/* ------------------------------ lead state ------------------------------ */

function writeLeadMeta(leadId: string, meta: Record<string, string | number>) {
  getDb().prepare("UPDATE leads SET meta=? WHERE id=?").run(JSON.stringify(meta), leadId);
}

/** userId と連携済みのリード（最新）。 */
export function leadForLineUser(userId: string): Lead | null {
  const u = lineDb().prepare("SELECT lead_id FROM line_users WHERE user_id=?").get(userId) as Row | undefined;
  if (u?.lead_id) {
    const l = getLead(s(u.lead_id));
    if (l && l.lineId === userId) return l;
  }
  const r = getDb().prepare("SELECT id FROM leads WHERE line_id=? ORDER BY created_at DESC LIMIT 1").get(userId) as Row | undefined;
  return r ? getLead(s(r.id)) : null;
}

/** リードと LINE userId を結び付ける（leads.line_id を更新・ブロック記録を解除）。 */
export function linkLeadToLineUser(leadId: string, userId: string, how: string): Lead | null {
  const lead = getLead(leadId);
  if (!lead || !isLineUserId(userId)) return null;
  const meta = { ...lead.meta };
  delete meta.lineBlocked;
  meta.lineLinkedAt = new Date().toISOString();
  getDb().prepare("UPDATE leads SET line_id=?, meta=? WHERE id=?").run(userId, JSON.stringify(meta), leadId);
  const now = new Date().toISOString();
  lineDb()
    .prepare(
      `INSERT INTO line_users (user_id, lead_id, status, followed_at, updated_at) VALUES (?,?, 'linked', ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET lead_id=excluded.lead_id, status='linked', updated_at=excluded.updated_at`,
    )
    .run(userId, leadId, now, now);
  logActivity(leadId, `LINE 友だち連携（${how}）`);
  return getLead(leadId);
}

/** ブロック（友だち解除）を記録・解除。meta.lineBlocked がある間は LINE を送らない。 */
export function setLineBlocked(leadId: string, blocked: boolean) {
  const lead = getLead(leadId);
  if (!lead) return;
  const meta = { ...lead.meta };
  if (blocked) meta.lineBlocked = new Date().toISOString();
  else delete meta.lineBlocked;
  writeLeadMeta(leadId, meta);
  logActivity(leadId, blocked ? "LINE でブロック（友だち解除）されました。以後 LINE は送りません" : "LINE の友だち追加が戻りました");
}

/* ------------------------- relative date helper ------------------------- */

const WD = "日月火水木金土";

/**
 * 「来週火曜14時」「明日の午後3時」など相対的な日時を、受信日基準の「12月22日（火）14:00」に読み替えた注記を作る。
 * 受付エージェントのキーワード判定は月日が必要なため、LINE の口語に合わせて本文末尾に添える。
 * 月日が既に書かれている・日時が読めない場合は空文字。
 */
export function relativeDateNote(text: string, now = new Date()): string {
  const t = text.normalize("NFKC");
  if (/\d{1,2}\s*[月/]\s*\d{1,2}/.test(t)) return "";
  const j = new Date(now.getTime() + 9 * 3_600_000);
  const today = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate());
  const DAY = 86_400_000;
  let date: number | null = null;
  const wdm = t.match(/(再来週|来週|今週)?\s*(?:の)?\s*([日月火水木金土])曜/);
  if (/明後日|あさって/.test(t)) date = today + 2 * DAY;
  else if (/明日|あした|あす/.test(t)) date = today + DAY;
  else if (/今日|本日/.test(t) && /\d{1,2}\s*(時|:)/.test(t)) date = today;
  else if (wdm) {
    const target = WD.indexOf(wdm[2]);
    const cur = j.getUTCDay();
    const monday = today - ((cur + 6) % 7) * DAY; // 週は月曜始まり
    const offset = (target + 6) % 7; // 月=0 … 日=6
    if (wdm[1] === "来週") date = monday + 7 * DAY + offset * DAY;
    else if (wdm[1] === "再来週") date = monday + 14 * DAY + offset * DAY;
    else if (wdm[1] === "今週") date = monday + offset * DAY;
    else date = today + (((target - cur + 7) % 7) || 7) * DAY; // 「火曜」だけ → 次に来る火曜
  }
  if (date == null || date < today) return "";
  const tm = t.match(/(午前|午後)?\s*(\d{1,2})\s*(?:時\s*(半|\d{1,2}\s*分?)?|:(\d{2}))/);
  let hh = 10,
    mm = 0;
  if (tm) {
    hh = Number(tm[2]);
    if (tm[1] === "午後" && hh < 12) hh += 12;
    if (tm[3] === "半") mm = 30;
    else if (tm[3]) mm = Number(tm[3].replace(/\D/g, "")) || 0;
    else if (tm[4]) mm = Number(tm[4]);
    if (hh > 23 || mm > 59) return "";
  }
  const d = new Date(date);
  const p = (n: number) => String(n).padStart(2, "0");
  return `（LINE受信日からの読み替え: ${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WD[d.getUTCDay()]}）${tm ? `${p(hh)}:${p(mm)}` : ""}）`;
}

/* ------------------------------- webhook ------------------------------- */

interface LineEvent {
  type?: string;
  webhookEventId?: string;
  timestamp?: number;
  replyToken?: string;
  deliveryContext?: { isRedelivery?: boolean };
  source?: { type?: string; userId?: string };
  message?: { type?: string; text?: string; id?: string };
}

/**
 * Webhook のボディを検証して保存する（処理はまだしない）。route.ts はこの後 processLineEvents を呼ぶ。
 * 同じ webhookEventId（再送）は保存しない。
 */
export function receiveLineWebhook(rawBody: string, signature: string | null): { status: number; stored: number; message: string } {
  if (!env("LINE_CHANNEL_SECRET")) return { status: 503, stored: 0, message: "LINE_CHANNEL_SECRET が未設定です" };
  if (!verifyLineSignature(rawBody, signature)) return { status: 401, stored: 0, message: "署名が一致しません" };
  let body: { events?: LineEvent[] };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { status: 400, stored: 0, message: "JSON ではありません" };
  }
  return { status: 200, stored: storeLineEvents(body.events ?? []), message: "OK" };
}

/** イベントを保存（重複は無視）。戻り値は新規保存した件数。 */
export function storeLineEvents(events: LineEvent[]): number {
  const d = lineDb();
  const now = new Date().toISOString();
  let n = 0;
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    const id = s(e.webhookEventId) || `${s(e.type)}-${s(e.source?.userId)}-${s(e.timestamp)}-${s(e.message?.id)}`;
    const r = d
      .prepare(
        `INSERT OR IGNORE INTO line_events (event_id, type, user_id, text, reply_token, event_at, redelivery, received_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        `${s(e.type)}${e.type === "message" ? `:${s(e.message?.type)}` : ""}`,
        e.source?.type === "user" || !e.source?.type ? s(e.source?.userId) : "",
        e.message?.type === "text" ? s(e.message.text).slice(0, 5000) : "",
        s(e.replyToken),
        e.timestamp ? new Date(Number(e.timestamp)).toISOString() : now,
        e.deliveryContext?.isRedelivery ? 1 : 0,
        now,
      );
    if (Number(r.changes) === 1) n++;
  }
  return n;
}

interface EventRow {
  event_id: string;
  type: string;
  user_id: string;
  text: string;
  reply_token: string;
  event_at: string;
}

const REPLY_TOKEN_MS = 50_000; // reply token の有効時間（約1分）より少し短め

/** 返答する。reply token が古ければ push に切り替え（dry は記録のみ）。 */
async function respond(ev: EventRow, texts: string[], leadId: string | null): Promise<string> {
  const cfg = lineConfig();
  const text = texts.join("\n\n");
  if (cfg.mode !== "live" || !cfg.configured) {
    recordLineMessage({ kind: "reply", userId: ev.user_id, leadId, mode: "dry", ok: true, text });
    return "返信（dry・未送信）";
  }
  const fresh = ev.reply_token && Date.now() - new Date(ev.event_at).getTime() < REPLY_TOKEN_MS;
  if (fresh) {
    const r = await lineReply(ev.reply_token, texts);
    recordLineMessage({ kind: "reply", userId: ev.user_id, leadId, mode: "live", ok: r.ok, status: r.status, text, error: r.ok ? "" : r.message });
    if (r.ok) return "返信済み";
  }
  if (!isLineUserId(ev.user_id)) return "返信できません（userId なし）";
  if (linePushedToday() >= cfg.dailyLimit) return "返信保留（本日の push 上限）";
  const p = await linePush(ev.user_id, text, randomUUID());
  recordLineMessage({ kind: "push", userId: ev.user_id, leadId, mode: "live", ok: p.ok, status: p.status, text, error: p.ok ? "" : p.message });
  return p.ok ? "返信済み（push）" : `返信失敗（${p.message}）`;
}

function upsertUser(userId: string, patch: { status?: string; followed?: boolean; unfollowed?: boolean; displayName?: string }) {
  const now = new Date().toISOString();
  const d = lineDb();
  d.prepare("INSERT OR IGNORE INTO line_users (user_id, status, updated_at) VALUES (?, 'pending', ?)").run(userId, now);
  if (patch.status) d.prepare("UPDATE line_users SET status=?, updated_at=? WHERE user_id=?").run(patch.status, now, userId);
  if (patch.followed) d.prepare("UPDATE line_users SET followed_at=?, unfollowed_at=NULL WHERE user_id=?").run(now, userId);
  if (patch.unfollowed) d.prepare("UPDATE line_users SET unfollowed_at=? WHERE user_id=?").run(now, userId);
  if (patch.displayName) d.prepare("UPDATE line_users SET display_name=? WHERE user_id=?").run(patch.displayName.slice(0, 100), userId);
}

const ASK_CODE =
  "友だち追加ありがとうございます。\nご案内に記載の6桁の「連携コード」（例: ABC123）をこのトークに送ってください。担当からのご連絡をLINEでお受け取りいただけます。";

async function handleEvent(ev: EventRow): Promise<{ result: string; leadId: string | null }> {
  const uid = ev.user_id;
  const kind = ev.type;
  if (!uid) return { result: "対象外（個人トーク以外）", leadId: null };

  if (kind === "follow") {
    const lead = leadForLineUser(uid);
    upsertUser(uid, { status: lead ? "linked" : "pending", followed: true });
    const cfg = lineConfig();
    if (cfg.mode === "live" && cfg.configured) {
      const p = await lineProfile(uid);
      if (p.ok && p.data?.displayName) upsertUser(uid, { displayName: p.data.displayName });
    }
    if (lead) {
      if (lead.meta.lineBlocked) setLineBlocked(lead.id, false);
      const r = await respond(ev, [`${lead.company} 様、再度の友だち追加ありがとうございます。引き続きLINEでご案内いたします。`], lead.id);
      return { result: `再フォロー（${lead.company}）・${r}`, leadId: lead.id };
    }
    lineDb().prepare("UPDATE line_users SET prompted_at=? WHERE user_id=?").run(new Date().toISOString(), uid);
    const r = await respond(ev, [ASK_CODE], null);
    return { result: `友だち追加（未連携）・${r}`, leadId: null };
  }

  if (kind === "unfollow") {
    upsertUser(uid, { status: "blocked", unfollowed: true });
    const ids = (getDb().prepare("SELECT id FROM leads WHERE line_id=?").all(uid) as Row[]).map((r) => s(r.id));
    for (const id of ids) setLineBlocked(id, true);
    return { result: ids.length ? `ブロック（リード${ids.length}件の LINE 送信を停止）` : "ブロック（未連携）", leadId: ids[0] ?? null };
  }

  if (kind === "message:text") {
    const text = ev.text.trim();
    const hit = findLinkCode(text);
    if (hit) {
      if (hit.usedBy && hit.usedBy !== uid) {
        const r = await respond(ev, ["このコードは別のアカウントで連携済みです。お手数ですが、ご案内をお送りした担当までご連絡ください。"], null);
        return { result: `コード ${hit.code} は使用済み（別ユーザー）・${r}`, leadId: null };
      }
      const lead = linkLeadToLineUser(hit.leadId, uid, `コード ${hit.code}`);
      if (!lead) return { result: `コード ${hit.code} のリードが見つかりません`, leadId: null };
      lineDb().prepare("UPDATE line_link_codes SET used_at=COALESCE(used_at, ?), used_by=? WHERE code=?").run(new Date().toISOString(), uid, hit.code);
      const texts = [`${lead.company}${lead.contactName ? ` ${lead.contactName}` : ""} 様、LINE連携ありがとうございます。今後のご案内はこちらのトークでお送りします。`];
      if (!lead.unsubscribed && lead.status !== "won" && lead.stage !== "done") {
        texts.push(`ご都合のよい日時は、こちらからそのままお選びいただけます。\n${bookingUrl(lead.id)}`);
      }
      const r = await respond(ev, texts, lead.id);
      return { result: `連携（${lead.company}・コード ${hit.code}）・${r}`, leadId: lead.id };
    }

    const lead = leadForLineUser(uid);
    const note = relativeDateNote(text);
    const inboundId = addManualInbound({
      leadId: lead?.id ?? null,
      fromAddr: `line:${uid}`,
      subject: "LINEメッセージ",
      body: note ? `${text}\n${note}` : text,
      channel: "line",
    });
    if (!lead) {
      upsertUser(uid, {});
      if (inboundId) await processOne(inboundId);
      // コードのお願いは1日1回まで（毎回返すとしつこい）
      const u = lineDb().prepare("SELECT prompted_at FROM line_users WHERE user_id=?").get(uid) as Row | undefined;
      const last = u?.prompted_at ? new Date(s(u.prompted_at)).getTime() : 0;
      if (Date.now() - last > 86_400_000) {
        lineDb().prepare("UPDATE line_users SET prompted_at=? WHERE user_id=?").run(new Date().toISOString(), uid);
        const r = await respond(ev, ["メッセージありがとうございます。担当にお繋ぎするため、ご案内に記載の6桁の連携コードを送ってください。"], null);
        return { result: `未連携ユーザーのメッセージ（受信箱へ）・${r}`, leadId: null };
      }
      return { result: "未連携ユーザーのメッセージ（受信箱へ）", leadId: null };
    }
    if (!inboundId) return { result: "受信の登録に失敗", leadId: lead.id };
    const p = await processOne(inboundId);
    let result = `受信 → ${p?.action ?? "未処理"}`;
    if (p?.intent === "unsubscribe") result += `・${await respond(ev, ["承知いたしました。今後のご案内は停止いたします。ご連絡ありがとうございました。"], lead.id)}`;
    return { result, leadId: lead.id };
  }

  if (kind.startsWith("message:")) return { result: "テキスト以外のメッセージ（対応なし）", leadId: leadForLineUser(uid)?.id ?? null };
  return { result: `対象外のイベント（${kind}）`, leadId: null };
}

/**
 * 保存済みで未処理のイベントを古い順に処理する（Webhook 直後と、オートパイロットの各サイクルで呼ぶ）。
 * 1件ずつ原子的に確保するので、同時に呼ばれても二重処理しない。処理中のまま10分経った物は再処理する。
 */
export async function processLineEvents(opts: { limit?: number } = {}): Promise<{ processed: number; results: { id: string; result: string }[] }> {
  const d = lineDb();
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  const rows = d
    .prepare("SELECT * FROM line_events WHERE status='pending' OR (status='processing' AND processed_at<?) ORDER BY event_at ASC LIMIT ?")
    .all(stale, limit) as unknown as EventRow[];
  const results: { id: string; result: string }[] = [];
  for (const ev of rows) {
    const claimed = Number(
      d.prepare("UPDATE line_events SET status='processing', processed_at=? WHERE event_id=? AND (status='pending' OR (status='processing' AND processed_at<?))")
        .run(new Date().toISOString(), ev.event_id, stale).changes,
    );
    if (claimed !== 1) continue;
    try {
      const r = await handleEvent(ev);
      d.prepare("UPDATE line_events SET status='done', result=?, lead_id=?, processed_at=? WHERE event_id=?").run(r.result, r.leadId, new Date().toISOString(), ev.event_id);
      results.push({ id: ev.event_id, result: r.result });
    } catch (e) {
      const msg = `エラー: ${e instanceof Error ? e.message : String(e)}`;
      d.prepare("UPDATE line_events SET status='error', result=?, processed_at=? WHERE event_id=?").run(msg, new Date().toISOString(), ev.event_id);
      results.push({ id: ev.event_id, result: msg });
    }
  }
  return { processed: results.length, results };
}

/* ------------------------------- screens ------------------------------- */

export interface LineLinkedLead {
  leadId: string;
  company: string;
  businessId: string;
  userId: string;
  displayName: string;
  blocked: boolean;
  unsubscribed: boolean;
  linkedAt: string;
}

export function listLinkedLeads(limit = 200): LineLinkedLead[] {
  lineDb();
  const rows = getDb()
    .prepare(
      `SELECT l.id, l.company, l.business_id, l.line_id, l.meta, l.unsubscribed, u.display_name
       FROM leads l LEFT JOIN line_users u ON u.user_id=l.line_id
       WHERE l.line_id GLOB 'U[0-9a-f]*' ORDER BY l.created_at DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows
    .filter((r) => isLineUserId(s(r.line_id)))
    .map((r) => {
      let meta: Record<string, unknown> = {};
      try {
        meta = JSON.parse(s(r.meta) || "{}");
      } catch {
        /* noop */
      }
      return {
        leadId: s(r.id),
        company: s(r.company),
        businessId: s(r.business_id),
        userId: s(r.line_id),
        displayName: s(r.display_name),
        blocked: Boolean(meta.lineBlocked),
        unsubscribed: Number(r.unsubscribed) === 1,
        linkedAt: s(meta.lineLinkedAt),
      };
    });
}

export interface LinePendingUser {
  userId: string;
  displayName: string;
  status: string;
  followedAt: string;
}

/** 友だち追加済みでリード未連携の人 */
export function listPendingFollows(limit = 100): LinePendingUser[] {
  return (
    lineDb().prepare("SELECT * FROM line_users WHERE status='pending' ORDER BY COALESCE(followed_at, updated_at) DESC LIMIT ?").all(limit) as Row[]
  ).map((r) => ({ userId: s(r.user_id), displayName: s(r.display_name), status: s(r.status), followedAt: s(r.followed_at || r.updated_at) }));
}

export interface LineEventView {
  eventId: string;
  type: string;
  userId: string;
  text: string;
  status: string;
  result: string;
  company: string;
  receivedAt: string;
  redelivery: boolean;
}

export function listLineEvents(limit = 50): LineEventView[] {
  return (
    lineDb()
      .prepare("SELECT e.*, l.company FROM line_events e LEFT JOIN leads l ON l.id=e.lead_id ORDER BY e.received_at DESC LIMIT ?")
      .all(limit) as Row[]
  ).map((r) => ({
    eventId: s(r.event_id),
    type: s(r.type),
    userId: s(r.user_id),
    text: s(r.text),
    status: s(r.status),
    result: s(r.result),
    company: s(r.company),
    receivedAt: s(r.received_at),
    redelivery: Number(r.redelivery) === 1,
  }));
}

export interface LineTodayStats {
  pushed: number; // 実送信 push（live）
  dry: number; // dry で記録だけした送信
  failed: number;
  replies: number;
  events: number;
  linkedToday: number;
  limit: number;
}

export function lineTodayStats(now = new Date()): LineTodayStats {
  const d = lineDb();
  const start = lineTodayStart(now);
  const n = (sql: string) => Number((d.prepare(sql).get(start) as Row).n) || 0;
  return {
    pushed: linePushedToday(now),
    dry: n("SELECT COUNT(*) AS n FROM line_messages WHERE mode='dry' AND kind='push' AND created_at>=?"),
    failed: n("SELECT COUNT(*) AS n FROM line_messages WHERE mode='live' AND ok=0 AND created_at>=?"),
    replies: n("SELECT COUNT(*) AS n FROM line_messages WHERE kind='reply' AND ok=1 AND created_at>=?"),
    events: n("SELECT COUNT(*) AS n FROM line_events WHERE received_at>=?"),
    linkedToday: n("SELECT COUNT(*) AS n FROM line_link_codes WHERE used_at>=?"),
    limit: lineConfig().dailyLimit,
  };
}

/** 画面用: リードの連携コード一覧（発行済み） */
export function listLinkCodes(limit = 100): { code: string; leadId: string; company: string; usedAt: string; createdAt: string }[] {
  return (
    lineDb()
      .prepare("SELECT c.*, l.company FROM line_link_codes c LEFT JOIN leads l ON l.id=c.lead_id ORDER BY c.created_at DESC LIMIT ?")
      .all(limit) as Row[]
  ).map((r) => ({ code: s(r.code), leadId: s(r.lead_id), company: s(r.company), usedAt: s(r.used_at), createdAt: s(r.created_at) }));
}
