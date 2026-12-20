/**
 * 営業スイート（自社の CRM/SFA。sales-completely/sales-suite）との連携。任意（SUITE_URL を入れたときだけ動く）。
 *
 * 送る（こちら → 営業スイート）
 * - アポのできごと（notify.ts の emitAppointmentEvent から enqueueSuiteAppointment）:
 *   created → 顧客（会社名で名寄せ）＋商談（ステージ「見込み」・次回予定＝アポの日）＋アポの日の ToDo（【アポ】10:00 会社名(訪問)）
 *   rescheduled / canceled / no_show / done → その商談と ToDo を更新（実施で「ヒアリング」へ）
 * - 注文（orders.ts の recordOrder から enqueueSuiteOrder）: 同じリードの商談を「受注」に。無ければ受注の商談を作る
 * - 窓口は営業スイートの /api/v1/autosales/*（合言葉 SS_AUTOSALES_TOKEN = こちらの SUITE_API_TOKEN。人のパスワードは使わない）
 * - 電話番号・メールは送らない（営業スイートは持たない決まり）。
 *
 * 受け取る（営業スイート → こちら）: 営業スイートは外へ Webhook を送らないので、こちらから読みに行く（pollSuiteOutcomes）。
 *   受注 → リードを won（全配信停止）/ 失注・見送り → lost（Stage C へ）/ アポの ToDo を人が済みにした → アポを「実施済み」
 *   どこまで読んだか（カーソル）を auto_settings に覚える。
 *
 * 安全装置
 * - SUITE_MODE=dry（既定）は「送るはずの内容」を記録するだけで送らない。live で実際に送る・読む。
 * - 呼び出し元に例外を投げない・待たせない（キューに積むだけ。送信は setImmediate とスケジューラの suiteTick）。
 * - 失敗は 1分→5分→30分→2時間 の間隔で最大5回まで再送（4xx は再送しない）。画面から「再送」。
 * - 同じできごと（種類＋アポ＋日時）は1回だけ積む。営業スイート側も同じ番号・同じできごとは1回しか反映しない。
 */
import { randomUUID } from "node:crypto";
import { getBusiness } from "../businesses";
import { getLead, logActivity, setStatus } from "../crm";
import { appUrl, getApptDetail, SOURCE_LABEL } from "./calendar";
import { autoDb, getAppointment, setAppointmentStatus } from "./store";

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS suite_links (
        local_type TEXT NOT NULL, local_id TEXT NOT NULL, lead_id TEXT,
        suite_customer_id TEXT NOT NULL DEFAULT '', suite_deal_id TEXT NOT NULL DEFAULT '', suite_task_id TEXT NOT NULL DEFAULT '',
        last_event TEXT NOT NULL DEFAULT '', suite_stage TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (local_type, local_id)
      );
      CREATE INDEX IF NOT EXISTS idx_suite_links_deal ON suite_links(suite_deal_id);
      CREATE TABLE IF NOT EXISTS suite_queue (
        id TEXT PRIMARY KEY, local_type TEXT NOT NULL, local_id TEXT NOT NULL, event TEXT NOT NULL,
        dedupe_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sent_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_suite_queue_status_next ON suite_queue(status, next_at);
      CREATE INDEX IF NOT EXISTS idx_suite_queue_created ON suite_queue(created_at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));
const env = (k: string) => process.env[k]?.trim() ?? "";

/* ------------------------------- 設定 ------------------------------- */

export type SuiteMode = "dry" | "live";
export type SuiteEvent = "created" | "rescheduled" | "canceled" | "no_show" | "done" | "order";
export type SuiteStatus = "pending" | "sending" | "sent" | "dry" | "failed";
export type LocalType = "appointment" | "order";

export const SUITE_EVENT_LABEL: Record<SuiteEvent, string> = {
  created: "アポ獲得",
  rescheduled: "日程変更",
  canceled: "キャンセル",
  no_show: "不在・すっぽかし",
  done: "実施済み",
  order: "注文",
};
export const SUITE_MAX_ATTEMPTS = 5;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];
const CURSOR_KEY = "suite_cursor";
const POLL_KEY = "suite_poll";
/** 読みに行く間隔の下限（スケジューラは10分ごと） */
const POLL_MIN_MS = 5 * 60_000;

export function suiteMode(): SuiteMode {
  return env("SUITE_MODE").toLowerCase() === "live" ? "live" : "dry";
}

/** SUITE_URL の正規化（末尾の / を取る。http/https 以外は無効） */
export function suiteUrl(): string {
  const u = env("SUITE_URL").replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(u) ? u : "";
}

export interface SuiteConfig {
  enabled: boolean;
  mode: SuiteMode;
  url: string;
  hasToken: boolean;
  tokenOk: boolean;
  owner: string;
  problems: string[];
}

export function suiteConfig(): SuiteConfig {
  const raw = env("SUITE_URL");
  const url = suiteUrl();
  const token = env("SUITE_API_TOKEN");
  const problems: string[] = [];
  if (raw && !url) problems.push("SUITE_URL の形式が正しくありません（例 http://192.168.12.212:8791）");
  if (url && !token) problems.push("SUITE_API_TOKEN が未設定です（営業スイートの SS_AUTOSALES_TOKEN と同じ値）");
  else if (token && token.length < 16) problems.push("SUITE_API_TOKEN は16文字以上にしてください");
  return { enabled: !!url, mode: suiteMode(), url, hasToken: !!token, tokenOk: token.length >= 16, owner: env("SUITE_OWNER"), problems };
}

/** 実際に送れる状態か（live・URL・合言葉がそろっている） */
const canSend = (c = suiteConfig()) => c.enabled && c.tokenOk && c.mode === "live";

/* ------------------------------- 中身（payload） ------------------------------- */

export interface SuiteApptPayload {
  ref: string;
  event: Exclude<SuiteEvent, "order">;
  company: string;
  contact: string;
  business: string;
  scheduledAt: string;
  method: string;
  source: string;
  notes: string;
  url: string;
  leadRef: string;
  owner: string;
}
export interface SuiteOrderPayload {
  ref: string;
  leadRef: string;
  company: string;
  contact: string;
  business: string;
  amount: number | null;
  at: string;
  notes: string;
  url: string;
  owner: string;
}

/** アポ → 営業スイートへ送る形（電話・メールは入れない） */
export function apptToSuite(id: string, event: Exclude<SuiteEvent, "order">): SuiteApptPayload | null {
  const a = getApptDetail(id);
  if (!a) return null;
  return {
    ref: a.id,
    event,
    company: a.company,
    contact: a.contactName,
    business: a.businessName,
    scheduledAt: a.scheduledAt ?? "",
    method: a.method,
    source: SOURCE_LABEL[a.source] ?? a.source,
    notes: a.notes.slice(0, 1000),
    url: a.leadUrl,
    leadRef: a.leadId,
    owner: env("SUITE_OWNER"),
  };
}

/** 注文 → 営業スイートへ送る形 */
export function orderToSuite(id: string): SuiteOrderPayload | null {
  const r = db().prepare("SELECT o.*, l.company, l.contact_name FROM orders o LEFT JOIN leads l ON l.id=o.lead_id WHERE o.id=?").get(id) as Row | undefined;
  if (!r) return null;
  const leadId = s(r.lead_id);
  const at = s(r.at);
  const atMs = Date.parse(at);
  return {
    ref: s(r.id),
    leadRef: leadId,
    company: s(r.company),
    contact: s(r.contact_name),
    business: getBusiness(s(r.business_id))?.name ?? s(r.business_id),
    amount: r.amount == null ? null : Number(r.amount),
    at: Number.isFinite(atMs) ? new Date(atMs + 9 * 3_600_000).toISOString().slice(0, 10) : "",
    notes: s(r.note).slice(0, 500),
    url: leadId ? `${appUrl()}/leads/${encodeURIComponent(leadId)}` : "",
    owner: env("SUITE_OWNER"),
  };
}

/* ------------------------------- 積む ------------------------------- */

function enqueue(localType: LocalType, localId: string, event: SuiteEvent, dedupeKey: string, payload: unknown, now: Date): boolean {
  const c = suiteConfig();
  if (!c.enabled) return false;
  const d = db();
  const at = now.toISOString();
  const status: SuiteStatus = canSend(c) ? "pending" : "dry";
  const note = status === "dry" ? (c.mode === "dry" ? "SUITE_MODE=dry のため記録のみ" : "SUITE_API_TOKEN が未設定のため記録のみ") : "";
  const r = d
    .prepare(
      "INSERT INTO suite_queue (id, local_type, local_id, event, dedupe_key, payload, status, attempts, next_at, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,?,0,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING",
    )
    .run(randomUUID(), localType, localId, event, dedupeKey, JSON.stringify(payload), status, at, note, at, at);
  if (Number(r.changes) === 1) return status === "pending";
  // dry で記録だけしてあったものは、live になってから積み直したら送る（まとめて送る・再送）
  if (status === "pending") {
    const up = d
      .prepare("UPDATE suite_queue SET status='pending', payload=?, attempts=0, next_at=?, last_error='', updated_at=? WHERE dedupe_key=? AND status='dry'")
      .run(JSON.stringify(payload), at, at, dedupeKey);
    return Number(up.changes) === 1;
  }
  return false;
}

function kick() {
  setImmediate(() => {
    processSuiteQueue().catch(() => {});
  });
}

/**
 * アポのできごとを営業スイート行きのキューに積む（hook）。例外は投げない・送信を待たない。
 * origin="suite" は営業スイートから来た変更（送り返さない）。
 */
export function enqueueSuiteAppointment(kind: Exclude<SuiteEvent, "order">, appointmentId: string | null | undefined, opts: { now?: Date; origin?: string } = {}): void {
  try {
    if (!appointmentId || opts.origin === "suite" || !suiteConfig().enabled) return;
    const now = opts.now ?? new Date();
    const p = apptToSuite(appointmentId, kind);
    if (!p) return;
    const key = kind === "created" ? `appt:${p.ref}:created` : `appt:${p.ref}:${kind}:${p.scheduledAt}`;
    if (enqueue("appointment", p.ref, kind, key, p, now)) kick();
  } catch (e) {
    try {
      console.error("[suite] 記録に失敗:", e instanceof Error ? e.message : e);
    } catch {}
  }
}

/** 注文を営業スイート行きのキューに積む（hook）。例外は投げない・待たせない。 */
export function enqueueSuiteOrder(orderId: string | null | undefined, opts: { now?: Date } = {}): void {
  try {
    if (!orderId || !suiteConfig().enabled) return;
    const p = orderToSuite(orderId);
    if (!p) return;
    if (enqueue("order", p.ref, "order", `order:${p.ref}`, p, opts.now ?? new Date())) kick();
  } catch (e) {
    try {
      console.error("[suite] 記録に失敗:", e instanceof Error ? e.message : e);
    } catch {}
  }
}

/* ------------------------------- 送る ------------------------------- */

export interface SuiteHttpResult {
  ok: boolean;
  status?: number;
  json?: Record<string, unknown>;
  error?: string;
  permanent?: boolean;
}

/** 営業スイートの /api/v1/autosales/* を呼ぶ（10秒で打ち切り・転送は追わない）。例外は投げない */
export async function suiteFetch(path: string, init: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {}): Promise<SuiteHttpResult> {
  const c = suiteConfig();
  if (!c.enabled) return { ok: false, error: "SUITE_URL が未設定です", permanent: true };
  if (!c.tokenOk) return { ok: false, error: "SUITE_API_TOKEN が未設定か短すぎます", permanent: true };
  try {
    const res = await fetch(`${c.url}/api/v1/autosales/${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${env("SUITE_API_TOKEN")}`,
        Accept: "application/json",
        "User-Agent": "automation-sales-suite/1",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
      redirect: "error",
    });
    const text = await res.text().catch(() => "");
    let json: Record<string, unknown> | undefined;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    } catch {}
    if (res.ok) return json ? { ok: true, status: res.status, json } : { ok: false, status: res.status, error: "営業スイートの返事が JSON ではありません" };
    const msg = typeof json?.error === "string" ? json.error : text.slice(0, 200);
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    return { ok: false, status: res.status, error: `HTTP ${res.status}${msg ? `: ${msg}` : ""}`, permanent };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function saveLink(localType: LocalType, localId: string, leadId: string, event: string, out: Record<string, unknown>, now: Date) {
  const at = now.toISOString();
  db()
    .prepare(
      `INSERT INTO suite_links (local_type, local_id, lead_id, suite_customer_id, suite_deal_id, suite_task_id, last_event, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(local_type, local_id) DO UPDATE SET suite_customer_id=excluded.suite_customer_id, suite_deal_id=excluded.suite_deal_id,
         suite_task_id=CASE WHEN excluded.suite_task_id!='' THEN excluded.suite_task_id ELSE suite_links.suite_task_id END, last_event=excluded.last_event, updated_at=excluded.updated_at`,
    )
    .run(localType, localId, leadId || null, s(out.customerId), s(out.dealId), s(out.taskId), event, at, at);
}

export interface SuiteQueueResult {
  sent: number;
  failed: number;
  retried: number;
}

type G = typeof globalThis & { __suiteRunning?: boolean; __suitePolling?: boolean };

/** 送信待ちを送る（積んだ直後とスケジューラの tick）。二重に走らない。例外は投げない。 */
export async function processSuiteQueue(now = new Date(), opts: { limit?: number } = {}): Promise<SuiteQueueResult> {
  const out: SuiteQueueResult = { sent: 0, failed: 0, retried: 0 };
  const g = globalThis as G;
  if (g.__suiteRunning) return out;
  g.__suiteRunning = true;
  try {
    if (!canSend()) return out;
    const d = db();
    const nowIso = now.toISOString();
    // 古い順（created のあとに rescheduled が届くように）
    const rows = d
      .prepare("SELECT * FROM suite_queue WHERE status IN ('pending','sending') AND next_at<=? ORDER BY created_at ASC LIMIT ?")
      .all(nowIso, Math.max(1, Math.min(200, opts.limit ?? 50))) as Row[];
    const blocked = new Set<string>(); // 同じアポの前のできごとが失敗したら、後ろは次回に回す（順番を守る）
    for (const r of rows) {
      const id = s(r.id);
      const local = `${s(r.local_type)}:${s(r.local_id)}`;
      if (blocked.has(local)) continue;
      const lease = new Date(now.getTime() + 5 * 60_000).toISOString();
      const claimed = Number(d.prepare("UPDATE suite_queue SET status='sending', next_at=?, updated_at=? WHERE id=? AND status IN ('pending','sending') AND next_at<=?").run(lease, nowIso, id, nowIso).changes) === 1;
      if (!claimed) continue;
      const attempts = (Number(r.attempts) || 0) + 1;
      let res: SuiteHttpResult;
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(s(r.payload));
        res = await suiteFetch(s(r.local_type) === "order" ? "orders" : "appointments", { method: "POST", body: payload });
      } catch (e) {
        res = { ok: false, error: e instanceof Error ? e.message : String(e), permanent: true };
      }
      const at = new Date().toISOString();
      if (res.ok && res.json) {
        try {
          saveLink(s(r.local_type) as LocalType, s(r.local_id), s(payload.leadRef), s(r.event), res.json, now);
        } catch {}
        d.prepare("UPDATE suite_queue SET status='sent', attempts=?, last_error='', sent_at=?, updated_at=? WHERE id=?").run(attempts, at, at, id);
        out.sent++;
      } else if (res.permanent || attempts >= SUITE_MAX_ATTEMPTS) {
        d.prepare("UPDATE suite_queue SET status='failed', attempts=?, last_error=?, updated_at=? WHERE id=?").run(attempts, s(res.error).slice(0, 500), at, id);
        out.failed++;
        blocked.add(local);
      } else {
        const next = new Date(now.getTime() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]).toISOString();
        d.prepare("UPDATE suite_queue SET status='pending', attempts=?, last_error=?, next_at=?, updated_at=? WHERE id=?").run(attempts, s(res.error).slice(0, 500), next, at, id);
        out.retried++;
        blocked.add(local);
      }
    }
  } catch (e) {
    try {
      console.error("[suite] 送信処理に失敗:", e instanceof Error ? e.message : e);
    } catch {}
  } finally {
    g.__suiteRunning = false;
  }
  return out;
}

/** 失敗した1件をもう一度送る（画面のボタン） */
export function retrySuiteItem(id: string, now = new Date()): boolean {
  try {
    const ok = Number(db().prepare("UPDATE suite_queue SET status='pending', attempts=0, next_at=?, updated_at=? WHERE id=? AND status='failed'").run(now.toISOString(), now.toISOString(), id).changes) === 1;
    if (ok && canSend()) kick();
    return ok;
  } catch {
    return false;
  }
}

/* ------------------------------- 受け取る（結果の読み込み） ------------------------------- */

export interface SuiteOutcome {
  ref: string;
  kind: LocalType;
  leadRef: string;
  dealId: string;
  stage: string;
  won: boolean;
  lost: boolean;
  reason: string;
  metDone: boolean;
  changedAt: string;
}

export interface SuitePollState {
  at: string;
  ok: boolean;
  error: string;
  read: number;
  applied: number;
  cursor: string;
}

function getKv(key: string): string {
  const r = db().prepare("SELECT value FROM auto_settings WHERE key=?").get(key) as Row | undefined;
  return s(r?.value);
}
function setKv(key: string, value: string) {
  db().prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export function getSuitePollState(): SuitePollState | null {
  try {
    const v = getKv(POLL_KEY);
    return v ? (JSON.parse(v) as SuitePollState) : null;
  } catch {
    return null;
  }
}

/**
 * 営業スイートの結果を1件ずつこちらへ反映する。何をしたかを返す（空ならすること無し）。
 * - 受注 → リードを成約（全配信停止）。失注・見送り → 失注（Stage C）。
 * - アポの ToDo を人が済みにした・受注/失注になった → 予定中のアポを「実施済み」に。
 */
export async function applySuiteOutcome(o: SuiteOutcome, now = new Date()): Promise<string[]> {
  const did: string[] = [];
  const d = db();
  // 自分が送ったものだけ（リードは送った記録から引く。届いた leadRef は信用しない）
  const link = d.prepare("SELECT * FROM suite_links WHERE local_type=? AND local_id=?").get(o.kind === "order" ? "order" : "appointment", s(o.ref)) as Row | undefined;
  if (!link) return did;
  d.prepare("UPDATE suite_links SET suite_stage=?, updated_at=? WHERE local_type=? AND local_id=?").run(s(o.stage).slice(0, 20), now.toISOString(), s(link.local_type), s(link.local_id));
  const leadId = s(link.lead_id);
  const lead = leadId ? getLead(leadId) : null;
  if (o.kind === "appointment") {
    const a = getAppointment(s(o.ref));
    if (a && a.status === "scheduled" && (o.metDone || o.won || o.lost)) {
      setAppointmentStatus(a.id, "done");
      did.push("アポを実施済みに");
      try {
        // 他の通知（Slack など）には知らせる。営業スイートへは送り返さない
        const { emitAppointmentEvent } = await import("./notify");
        emitAppointmentEvent("done", a.id, { now, origin: "suite" });
      } catch {}
    }
  }
  if (lead) {
    if (o.won && lead.status !== "won") {
      setStatus(lead.id, "won");
      did.push("リードを成約に");
    } else if (o.lost && lead.status !== "won" && lead.status !== "lost") {
      setStatus(lead.id, "lost", { lostReason: `営業スイートで${o.stage || "失注"}${o.reason ? `（${o.reason}）` : ""}`.slice(0, 200) });
      did.push("リードを失注に");
    }
    if (did.length) logActivity(lead.id, `営業スイートの結果を反映: ${did.join("・")}（ステージ ${o.stage}）`, now.toISOString());
  }
  return did;
}

/**
 * 営業スイートの結果を読みに行く（スケジューラの tick。5分より短い間隔では読まない）。例外は投げない。
 * dry では読まない（記録だけのモードで状態を変えないため）。
 */
export async function pollSuiteOutcomes(now = new Date(), opts: { force?: boolean } = {}): Promise<SuitePollState | null> {
  const g = globalThis as G;
  if (!canSend() || g.__suitePolling) return null;
  const prev = getSuitePollState();
  if (!opts.force && prev && now.getTime() - Date.parse(prev.at) < POLL_MIN_MS) return null;
  g.__suitePolling = true;
  const state: SuitePollState = { at: now.toISOString(), ok: false, error: "", read: 0, applied: 0, cursor: getKv(CURSOR_KEY) };
  try {
    for (let page = 0; page < 10; page++) {
      const res = await suiteFetch(`outcomes?since=${encodeURIComponent(state.cursor)}&limit=500`);
      if (!res.ok || !res.json) throw new Error(res.error || "営業スイートの返事が読めません");
      const items = Array.isArray(res.json.items) ? (res.json.items as SuiteOutcome[]) : [];
      for (const it of items) {
        state.read++;
        try {
          if ((await applySuiteOutcome(it, now)).length) state.applied++;
        } catch (e) {
          console.error("[suite] 結果の反映に失敗:", e instanceof Error ? e.message : e);
        }
      }
      const cursor = s(res.json.cursor);
      if (cursor && cursor !== state.cursor) {
        state.cursor = cursor;
        setKv(CURSOR_KEY, cursor);
      }
      if (!res.json.more) break;
    }
    state.ok = true;
  } catch (e) {
    state.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  } finally {
    g.__suitePolling = false;
    try {
      setKv(POLL_KEY, JSON.stringify(state));
    } catch {}
  }
  return state;
}

/**
 * スケジューラの10分ごとの tick から呼ぶ（送信待ちの再送＋結果の読み込み）。例外は投げない。
 *   scheduler.ts:  try { await (await import("./suite")).suiteTick(new Date()); } catch (e) { console.error("[suite] 失敗:", e instanceof Error ? e.message : e); }
 */
export async function suiteTick(now = new Date()): Promise<{ queue: SuiteQueueResult; poll: SuitePollState | null }> {
  const queue = await processSuiteQueue(now);
  let poll: SuitePollState | null = null;
  try {
    poll = await pollSuiteOutcomes(now);
  } catch {}
  return { queue, poll };
}

/* ------------------------------- 接続テスト・まとめて送る ------------------------------- */

/** 接続テスト（読むだけ・dry でも実際に1回つなぐ） */
export async function testSuiteConnection(): Promise<{ ok: boolean; message: string; users?: string[] }> {
  const c = suiteConfig();
  if (!c.enabled) return { ok: false, message: "SUITE_URL が未設定です（.env.local に営業スイートのアドレスを入れてください）" };
  if (c.problems.length) return { ok: false, message: c.problems.join(" / ") };
  const r = await suiteFetch("ping");
  if (!r.ok || !r.json) {
    const hint =
      r.status === 404 ? "（営業スイートの SS_AUTOSALES_TOKEN が未設定か、古い営業スイートです）" : r.status === 401 ? "（合言葉が営業スイートの SS_AUTOSALES_TOKEN と違います）" : r.status === 403 ? "（営業スイートが受け付けないアドレスです。LAN公開(--lan)とアドレスを確認）" : "";
    return { ok: false, message: `営業スイートにつながりません: ${r.error}${hint}` };
  }
  const users = Array.isArray(r.json.users) ? (r.json.users as unknown[]).map(String) : [];
  const owner = env("SUITE_OWNER");
  const ownerNote = owner && !users.includes(owner) ? `。SUITE_OWNER「${owner}」は営業スイートの担当者にいないので、担当未定で登録します` : "";
  return { ok: true, message: `営業スイートにつながりました（担当者 ${users.length}人${ownerNote}）`, users };
}

/**
 * 過去のアポ（と注文）をまとめて積む。dry なら記録だけ。送り済みのものは二重に送らない。
 * アポは今の状態で送る（予定→created、実施→done、不在→no_show、キャンセル→canceled。営業スイート側は初めての番号なら作ってから反映）。
 */
export function backfillSuite(opts: { days?: number; now?: Date; includeOrders?: boolean } = {}): { appointments: number; orders: number; queued: number; mode: SuiteMode; enabled: boolean } {
  const out = { appointments: 0, orders: 0, queued: 0, mode: suiteMode(), enabled: suiteConfig().enabled };
  if (!out.enabled) return out;
  const now = opts.now ?? new Date();
  const days = Math.max(1, Math.min(365, Math.floor(opts.days ?? 90)));
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const d = db();
  const appts = d.prepare("SELECT id, status FROM appointments WHERE created_at>=? ORDER BY created_at ASC LIMIT 5000").all(since) as Row[];
  for (const a of appts) {
    const st = s(a.status);
    const kind = st === "done" ? "done" : st === "no_show" ? "no_show" : st === "canceled" ? "canceled" : "created";
    const p = apptToSuite(s(a.id), kind);
    if (!p) continue;
    out.appointments++;
    const key = kind === "created" ? `appt:${p.ref}:created` : `appt:${p.ref}:${kind}:${p.scheduledAt}`;
    if (enqueue("appointment", p.ref, kind, key, p, now)) out.queued++;
  }
  if (opts.includeOrders !== false) {
    let orders: Row[] = [];
    try {
      orders = d.prepare("SELECT id FROM orders WHERE at>=? ORDER BY at ASC LIMIT 5000").all(since) as Row[];
    } catch {}
    for (const o of orders) {
      const p = orderToSuite(s(o.id));
      if (!p) continue;
      out.orders++;
      if (enqueue("order", p.ref, "order", `order:${p.ref}`, p, now)) out.queued++;
    }
  }
  if (out.queued) kick();
  return out;
}

/* ------------------------------- 画面用 ------------------------------- */

export interface SuiteQueueRecord {
  id: string;
  localType: LocalType;
  localId: string;
  event: SuiteEvent;
  status: SuiteStatus;
  attempts: number;
  nextAt: string;
  lastError: string;
  createdAt: string;
  sentAt: string | null;
  company: string;
  scheduledAt: string;
}

export function listSuiteQueue(opts: { limit?: number; status?: SuiteStatus } = {}): SuiteQueueRecord[] {
  const args: (string | number)[] = [];
  let sql = "SELECT * FROM suite_queue";
  if (opts.status) (sql += " WHERE status=?"), args.push(opts.status);
  sql += " ORDER BY created_at DESC LIMIT ?";
  args.push(Math.max(1, Math.min(500, opts.limit ?? 50)));
  return (db().prepare(sql).all(...args) as Row[]).map((r) => {
    let p: Record<string, unknown> = {};
    try {
      p = JSON.parse(s(r.payload));
    } catch {}
    return {
      id: s(r.id),
      localType: s(r.local_type) as LocalType,
      localId: s(r.local_id),
      event: s(r.event) as SuiteEvent,
      status: s(r.status) as SuiteStatus,
      attempts: Number(r.attempts) || 0,
      nextAt: s(r.next_at),
      lastError: s(r.last_error),
      createdAt: s(r.created_at),
      sentAt: r.sent_at ? s(r.sent_at) : null,
      company: s(p.company),
      scheduledAt: s(p.scheduledAt),
    };
  });
}

export function countSuiteQueue(): Record<string, number> {
  const rows = db().prepare("SELECT status, COUNT(*) AS n FROM suite_queue GROUP BY status").all() as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.status), Number(r.n) || 0]));
}

export function countSuiteLinks(): { appointments: number; orders: number; won: number; lost: number } {
  const rows = db().prepare("SELECT local_type AS t, suite_stage AS st, COUNT(*) AS n FROM suite_links GROUP BY local_type, suite_stage").all() as Row[];
  const out = { appointments: 0, orders: 0, won: 0, lost: 0 };
  for (const r of rows) {
    const n = Number(r.n) || 0;
    if (s(r.t) === "order") out.orders += n;
    else out.appointments += n;
    if (s(r.st) === "受注") out.won += n;
    if (s(r.st) === "失注" || s(r.st) === "見送り") out.lost += n;
  }
  return out;
}

export function getSuiteLink(localType: LocalType, localId: string): { suiteDealId: string; suiteCustomerId: string; suiteTaskId: string; lastEvent: string; suiteStage: string } | null {
  const r = db().prepare("SELECT * FROM suite_links WHERE local_type=? AND local_id=?").get(localType, localId) as Row | undefined;
  return r ? { suiteDealId: s(r.suite_deal_id), suiteCustomerId: s(r.suite_customer_id), suiteTaskId: s(r.suite_task_id), lastEvent: s(r.last_event), suiteStage: s(r.suite_stage) } : null;
}
