/**
 * 送信メールボックスの束（プール）。1アカウント1日30通の壁を、複数の送信ボックス（できれば別の送信ドメイン）で越える。
 *
 * 設定（.env.local）:
 *   - SMTP_* / MAIL_FROM … これまで通りボックス #1（id "main"）
 *   - MAIL_ACCOUNTS … 追加ボックスの JSON 配列（1行）。例:
 *       MAIL_ACCOUNTS=[{"id":"b2","host":"smtp.b2.example","port":587,"user":"u","passEnv":"SMTP_B2_PASS","from":"sales@b2.example","fromName":"営業担当","dailyMax":50,"warmupStart":"2026-12-21"}]
 *     項目: id host port secure user pass|passEnv from fromName replyTo dailyMax(既定50) warmupStart("YYYY-MM-DD" / "off") dkimSelector
 *
 * MAIL_ACCOUNTS が無い（単一アカウント）なら従来と同じ: 上限は MAIL_DAILY_LIMIT（既定30）、慣らし・ドメイン間引き・自動停止なし（env で個別に有効化可）。
 * MAIL_ACCOUNTS があれば「プール」: 各ボックスの上限 = min(dailyMax, 慣らし段階)、合計が1日の送信枠。MAIL_DAILY_LIMIT は全体の天井（任意）。
 *
 * 慣らし運転（warm-up）: 開始日を1日目として RAMP の値（10,15,20,30,40,50,60,80,100,120,150）→ 以後 dailyMax。
 *   warmupStart 省略時は「そのボックスで最初に本番送信した日」から自動で慣らす。既に温まった箱は "off"。
 *   #1（main）はプールでも既定 "off"（SMTP_WARMUP_START で指定可）、上限は SMTP_DAILY_MAX（既定50）。
 * 自動停止: 当日（JST）の失敗が MAIL_FAIL_PAUSE_MIN 件以上 かつ 失敗率 MAIL_FAIL_PAUSE_RATE 以上なら、そのボックスはその日停止。
 * ドメイン間引き: 同じ宛先ドメインへは1日 MAIL_PER_DOMAIN_DAILY 通まで（プール既定3。フリーメールは対象外）。
 *
 * このファイルは mailer.ts から使われる（mailer を import しない＝循環させない）。
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { getDb } from "../db";
import { countSentToday } from "../crm";

export interface MailAccount {
  id: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  fromName: string;
  replyTo: string;
  dailyMax: number;
  /** "YYYY-MM-DD" / "off"（慣らし無し） / ""（初回送信日から自動） */
  warmupStart: string;
  dkimSelector: string;
  /** 設定の不備（空なら送信可能） */
  missing: string[];
}

export const RAMP = [10, 15, 20, 30, 40, 50, 60, 80, 100, 120, 150] as const;
const DEFAULT_DAILY_MAX = 50;
const DEFAULT_FROM_NAME = "メディアブレイン 営業担当";
/** ドメイン間引きの対象外（個人向けの大手メール。会社ドメインとは違い、別々の人に届く） */
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.co.jp", "ymail.ne.jp", "yahoo.com", "outlook.com", "outlook.jp", "hotmail.com", "hotmail.co.jp",
  "live.jp", "live.com", "icloud.com", "me.com", "mac.com", "docomo.ne.jp", "ezweb.ne.jp", "au.com", "softbank.ne.jp", "i.softbank.jp", "nifty.com", "biglobe.ne.jp",
]);

/* ------------------------------ 設定 ------------------------------ */

const env = () => process.env;
const numEnv = (k: string, fallback: number) => {
  const v = env()[k]?.trim();
  if (!v) return fallback;
  const x = Number(v);
  return Number.isFinite(x) ? x : fallback;
};

function rawAccounts(): Record<string, unknown>[] {
  const raw = env().MAIL_ACCOUNTS?.trim();
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : [];
  } catch {
    return [];
  }
}

/** MAIL_ACCOUNTS が書かれているが JSON として読めない場合のエラー文（画面表示用） */
export function accountsConfigError(): string {
  const raw = env().MAIL_ACCOUNTS?.trim();
  if (!raw) return "";
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? "" : "MAIL_ACCOUNTS は JSON 配列で書いてください";
  } catch (e) {
    return `MAIL_ACCOUNTS の JSON が読めません: ${(e as Error).message}`;
  }
}

/** 追加ボックスがあるか（プール運用か）。無ければ従来の単一アカウントと全く同じ動き */
export function isPoolMode(): boolean {
  return rawAccounts().length > 0;
}

function missingOf(a: Pick<MailAccount, "host" | "user" | "pass" | "from">, legacyNames: boolean): string[] {
  const m: string[] = [];
  if (!a.host) m.push(legacyNames ? "SMTP_HOST" : "host");
  if (!a.user) m.push(legacyNames ? "SMTP_USER" : "user");
  if (!a.pass) m.push(legacyNames ? "SMTP_PASS" : "pass");
  if (!a.from) m.push(legacyNames ? "MAIL_FROM" : "from");
  return m;
}

/** 設定されている送信ボックス（#1 = SMTP_*、続いて MAIL_ACCOUNTS） */
export function getMailAccounts(): MailAccount[] {
  const e = env();
  const pool = isPoolMode();
  const out: MailAccount[] = [];
  const mainHost = e.SMTP_HOST?.trim() ?? "";
  // 単一運用では main は常に存在（未設定でも、従来どおり上限 MAIL_DAILY_LIMIT の枠として計画に使う）
  if (!pool || mainHost) {
    const a = {
      id: "main",
      host: mainHost,
      port: Number(e.SMTP_PORT) || 587,
      secure: e.SMTP_SECURE === "true",
      user: e.SMTP_USER?.trim() ?? "",
      pass: e.SMTP_PASS ?? "",
      from: e.MAIL_FROM?.trim() ?? "",
      fromName: e.MAIL_FROM_NAME?.trim() || DEFAULT_FROM_NAME,
      replyTo: e.MAIL_REPLY_TO?.trim() ?? "",
      dailyMax: pool ? Math.max(0, Math.floor(numEnv("SMTP_DAILY_MAX", DEFAULT_DAILY_MAX))) : Number(e.MAIL_DAILY_LIMIT) || 30,
      warmupStart: e.SMTP_WARMUP_START?.trim() || "off",
      dkimSelector: e.SMTP_DKIM_SELECTOR?.trim() ?? "",
      missing: [] as string[],
    };
    a.missing = missingOf(a, true);
    out.push(a);
  }
  const seen = new Set(out.map((a) => a.id));
  rawAccounts().forEach((r, i) => {
    const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : typeof r[k] === "number" ? String(r[k]) : "");
    let id = s("id").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || `box${i + 2}`;
    while (seen.has(id)) id = `${id}_${i + 2}`;
    seen.add(id);
    const passEnv = s("passEnv");
    const a = {
      id,
      host: s("host"),
      port: Number(r.port) || 587,
      secure: r.secure === true || r.secure === "true",
      user: s("user"),
      pass: (typeof r.pass === "string" ? r.pass : "") || (passEnv ? e[passEnv] ?? "" : ""),
      from: s("from"),
      fromName: s("fromName") || e.MAIL_FROM_NAME?.trim() || DEFAULT_FROM_NAME,
      replyTo: s("replyTo"),
      dailyMax: Math.max(0, Math.floor(Number(r.dailyMax) || DEFAULT_DAILY_MAX)),
      warmupStart: s("warmupStart"),
      dkimSelector: s("dkimSelector"),
      missing: [] as string[],
    };
    a.missing = missingOf(a, false);
    out.push(a);
  });
  return out;
}

/** 安全装置の設定。単一運用では既定オフ（従来と同じ）、プールでは既定オン */
export function poolPolicy() {
  const pool = isPoolMode();
  return {
    pool,
    perDomainDaily: Math.max(0, Math.floor(numEnv("MAIL_PER_DOMAIN_DAILY", pool ? 3 : 0))),
    failPauseMin: Math.max(0, Math.floor(numEnv("MAIL_FAIL_PAUSE_MIN", pool ? 3 : 0))),
    failPauseRate: Math.min(1, Math.max(0, numEnv("MAIL_FAIL_PAUSE_RATE", 0.3))),
    /** 全体の天井（プールでは MAIL_DAILY_LIMIT を書いたときだけ） */
    ceiling: pool ? (env().MAIL_DAILY_LIMIT?.trim() ? Math.max(0, Math.floor(numEnv("MAIL_DAILY_LIMIT", 0))) : null) : null,
  };
}

/* ------------------------------ DB ------------------------------ */

let ready = false;
export function mailDb() {
  const d = getDb();
  if (!ready) {
    countSentToday("email"); // outbox 等を先に用意
    d.exec(`
      CREATE TABLE IF NOT EXISTS auto_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_sends (
        id INTEGER PRIMARY KEY AUTOINCREMENT, box_id TEXT NOT NULL, outbox_id TEXT, lead_id TEXT,
        to_addr TEXT NOT NULL DEFAULT '', to_domain TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL,
        ok INTEGER, error TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mail_sends_box_at ON mail_sends(box_id, at);
      CREATE INDEX IF NOT EXISTS idx_mail_sends_domain_at ON mail_sends(to_domain, at);
      CREATE INDEX IF NOT EXISTS idx_mail_sends_outbox ON mail_sends(outbox_id);
      CREATE TABLE IF NOT EXISTS mail_lead_box (lead_id TEXT PRIMARY KEY, box_id TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_box_state (
        box_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, first_sent_at TEXT,
        fail_reset_at TEXT, note TEXT NOT NULL DEFAULT ''
      );
    `);
    ready = true;
  }
  return d;
}

/** JST の今日0時（UTC ISO） */
export function jstDayStart(now = new Date()): string {
  const j = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - 9 * 3_600_000).toISOString();
}
function jstDate(iso: string | Date): string {
  const t = typeof iso === "string" ? new Date(iso) : iso;
  return new Date(t.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

interface BoxState {
  enabled: boolean;
  firstSentAt: string | null;
  failResetAt: string | null;
}
function stateOf(boxId: string): BoxState {
  const r = mailDb().prepare("SELECT enabled, first_sent_at, fail_reset_at FROM mail_box_state WHERE box_id=?").get(boxId) as
    | { enabled: number; first_sent_at: string | null; fail_reset_at: string | null }
    | undefined;
  return { enabled: r ? r.enabled === 1 : true, firstSentAt: r?.first_sent_at ?? null, failResetAt: r?.fail_reset_at ?? null };
}
function ensureState(boxId: string) {
  mailDb().prepare("INSERT OR IGNORE INTO mail_box_state (box_id) VALUES (?)").run(boxId);
}

export function setBoxEnabled(boxId: string, enabled: boolean) {
  ensureState(boxId);
  mailDb().prepare("UPDATE mail_box_state SET enabled=? WHERE box_id=?").run(enabled ? 1 : 0, boxId);
}

/** 自動停止の解除（今日のそれまでの失敗を数えない） */
export function resetBoxFailures(boxId: string, now = new Date()) {
  ensureState(boxId);
  mailDb().prepare("UPDATE mail_box_state SET fail_reset_at=? WHERE box_id=?").run(now.toISOString(), boxId);
}

/* ------------------------------ 上限・慣らし ------------------------------ */

/** 慣らし何日目か（1始まり）。慣らし無しなら null、開始前なら 0 */
export function warmupDay(a: MailAccount, st: BoxState, now = new Date()): number | null {
  const w = a.warmupStart.toLowerCase();
  if (w === "off" || w === "none" || w === "no") return null;
  let start: string | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) start = w;
  else if (st.firstSentAt) start = jstDate(st.firstSentAt);
  else return 1; // まだ1通も送っていない → 送れば今日が1日目
  const today = jstDate(now);
  const diff = Math.round((Date.parse(today) - Date.parse(start)) / 86_400_000);
  return diff < 0 ? 0 : diff + 1;
}

export function rampCap(day: number | null): number {
  if (day == null) return Infinity;
  if (day <= 0) return 0;
  return day <= RAMP.length ? RAMP[day - 1] : Infinity;
}

export interface BoxStatus {
  id: string;
  from: string;
  fromName: string;
  domain: string;
  host: string;
  dkimSelector: string;
  configured: boolean;
  missing: string[];
  enabled: boolean;
  autoPaused: boolean;
  pauseReason: string;
  warmupDay: number | null;
  rampCap: number | null; // 慣らし中の段階上限（慣らし無し/完了は null）
  dailyMax: number;
  cap: number; // 本日の上限（停止中・未設定は 0）
  used: number; // 本日の本番送信（送信中を含む）
  left: number;
  failsToday: number;
  attemptsToday: number;
  lastAt: string | null;
}

const domainOf = (addr: string) => (addr.split("@")[1] ?? "").trim().toLowerCase();

function boxCounts(boxId: string, since: string, resetAt: string | null) {
  const d = mailDb();
  const used = Number(
    (d.prepare("SELECT COUNT(*) AS c FROM mail_sends WHERE box_id=? AND mode='live' AND (ok IS NULL OR ok=1) AND at>=?").get(boxId, since) as { c: number }).c,
  );
  const failFrom = resetAt && resetAt > since ? resetAt : since;
  const f = d
    .prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) AS f FROM mail_sends WHERE box_id=? AND mode!='dry' AND ok IS NOT NULL AND at>=?")
    .get(boxId, failFrom) as { n: number; f: number | null };
  const last = d.prepare("SELECT MAX(at) AS at FROM mail_sends WHERE box_id=?").get(boxId) as { at: string | null };
  return { used, attempts: Number(f.n) || 0, fails: Number(f.f) || 0, lastAt: last.at };
}

export function boxStatuses(now = new Date()): BoxStatus[] {
  const policy = poolPolicy();
  const since = jstDayStart(now);
  return getMailAccounts().map((a) => {
    const st = stateOf(a.id);
    const c = boxCounts(a.id, since, st.failResetAt);
    // 単一運用では未設定でも枠として数える（dry の計画が従来と同じになるように）
    const configured = a.missing.length === 0;
    const autoPaused = policy.failPauseMin > 0 && c.fails >= policy.failPauseMin && c.fails / Math.max(1, c.attempts) >= policy.failPauseRate;
    const day = warmupDay(a, st, now);
    const rc = rampCap(day);
    const usable = st.enabled && !autoPaused && (configured || !policy.pool);
    const cap = usable ? Math.min(a.dailyMax, rc) : 0;
    return {
      id: a.id,
      from: a.from,
      fromName: a.fromName,
      domain: domainOf(a.from),
      host: a.host,
      dkimSelector: a.dkimSelector,
      configured,
      missing: a.missing,
      enabled: st.enabled,
      autoPaused,
      pauseReason: !st.enabled ? "手動で停止中" : autoPaused ? `本日の失敗 ${c.fails}/${c.attempts} 件のため本日は自動停止` : !configured && policy.pool ? `未設定: ${a.missing.join(", ")}` : "",
      warmupDay: day,
      rampCap: Number.isFinite(rc) && rc < a.dailyMax ? rc : null,
      dailyMax: a.dailyMax,
      cap,
      used: c.used,
      left: Math.max(0, cap - c.used),
      failsToday: c.fails,
      attemptsToday: c.attempts,
      lastAt: c.lastAt,
    };
  });
}

export interface MailCapacity {
  pool: boolean;
  total: number; // 本日の送信枠（全体の天井込み）
  boxTotal: number; // ボックス上限の合計
  ceiling: number | null;
  used: number; // 本日の送信済み（countSentToday("email")）
  left: number;
  active: number; // 送信できるボックス数
  warming: number; // 慣らし中のボックス数
  boxes: BoxStatus[];
}

/** 本日のメール送信枠。単一運用では total = MAIL_DAILY_LIMIT（既定30）で従来と同じ */
export function mailCapacityToday(now = new Date()): MailCapacity {
  const policy = poolPolicy();
  const boxes = boxStatuses(now);
  const boxTotal = boxes.reduce((s, b) => s + b.cap, 0);
  const total = policy.ceiling != null ? Math.min(boxTotal, policy.ceiling) : boxTotal;
  const used = countSentToday("email");
  return {
    pool: policy.pool,
    total,
    boxTotal,
    ceiling: policy.ceiling,
    used,
    left: Math.max(0, total - used),
    active: boxes.filter((b) => b.cap > 0).length,
    warming: boxes.filter((b) => b.cap > 0 && b.rampCap != null).length,
    boxes,
  };
}

/* ------------------------------ 送信ボックスの選択 ------------------------------ */

export type PickResult =
  | { ok: true; box: MailAccount; sticky: boolean }
  | { ok: false; reason: "cap" | "box" | "domain" | "none"; message: string };

/** そのリードの担当ボックス（返信のスレッドを保つため、一度送ったら同じ箱から） */
export function stickyBoxOf(leadId: string): string | null {
  const r = mailDb().prepare("SELECT box_id FROM mail_lead_box WHERE lead_id=?").get(leadId) as { box_id: string } | undefined;
  return r?.box_id ?? null;
}

function sentDomainToday(domain: string, since: string): number {
  return Number(
    (mailDb().prepare("SELECT COUNT(*) AS c FROM mail_sends WHERE to_domain=? AND mode='live' AND (ok IS NULL OR ok=1) AND at>=?").get(domain, since) as { c: number }).c,
  );
}

/**
 * 送信に使うボックスを選ぶ。live では上限・停止・ドメイン間引きを守る。
 * 担当ボックスが今日使えない（上限・自動停止）なら保留（reason "box"）にして、明日同じ箱から送る。
 * 担当ボックスが削除・手動停止されたときだけ別の箱へ付け替える。
 */
export function pickBox(input: { to: string; leadId?: string; outboxId?: string; live: boolean }, now = new Date()): PickResult {
  const policy = poolPolicy();
  const accounts = getMailAccounts().filter((a) => a.missing.length === 0);
  if (!accounts.length) return { ok: false, reason: "none", message: "送信できるメールボックスがありません" };
  const statuses = new Map(boxStatuses(now).map((s) => [s.id, s]));
  const since = jstDayStart(now);

  if (input.live && policy.perDomainDaily > 0) {
    const dom = domainOf(input.to);
    if (dom && !FREEMAIL.has(dom) && sentDomainToday(dom, since) >= policy.perDomainDaily)
      return { ok: false, reason: "domain", message: `同じドメイン（${dom}）へは1日${policy.perDomainDaily}通までのため明日に回します` };
  }

  // 担当ボックス（記録が無くても、過去に送信済みのリードは従来の main から送っていたとみなす）
  let stickyId = input.leadId ? stickyBoxOf(input.leadId) : null;
  if (!stickyId && input.leadId && policy.pool && accounts.some((a) => a.id === "main")) {
    const prior = mailDb()
      .prepare("SELECT COUNT(*) AS c FROM outbox WHERE lead_id=? AND channel='email' AND status='sent' AND id!=? AND sent_at IS NOT NULL")
      .get(input.leadId, input.outboxId ?? "") as { c: number };
    if (Number(prior.c) > 0 && !(mailDb().prepare("SELECT 1 FROM mail_sends WHERE lead_id=? LIMIT 1").get(input.leadId))) stickyId = "main";
  }
  if (stickyId) {
    const box = accounts.find((a) => a.id === stickyId);
    const st = statuses.get(stickyId);
    if (box && st && st.enabled) {
      if (!input.live) return { ok: true, box, sticky: true };
      if (st.autoPaused) return { ok: false, reason: "box", message: `担当ボックス（${box.from}）が本日自動停止中のため保留` };
      if (st.left > 0 || !policy.pool) return { ok: true, box, sticky: true };
      return { ok: false, reason: "box", message: `担当ボックス（${box.from}）が本日の上限（${st.cap}通）のため保留` };
    }
    // 削除・手動停止された → 付け替え
  }

  const candidates = accounts
    .map((a) => ({ a, s: statuses.get(a.id)! }))
    .filter(({ s }) => s && s.enabled && !s.autoPaused && (!input.live || !policy.pool || s.left > 0));
  if (!candidates.length) return { ok: false, reason: "cap", message: "本日の全メールボックスの上限に達しました" };
  // 使用率の低い順 → 最後に使ったのが古い順（＝ローテーション）
  candidates.sort((x, y) => {
    const rx = x.s.cap > 0 ? x.s.used / x.s.cap : 1;
    const ry = y.s.cap > 0 ? y.s.used / y.s.cap : 1;
    if (input.live && rx !== ry) return rx - ry;
    return (x.s.lastAt ?? "").localeCompare(y.s.lastAt ?? "");
  });
  return { ok: true, box: candidates[0].a, sticky: false };
}

/** 送信直前に記録（送信中も上限に数える）。戻り値の id で結果を確定する */
export function recordAttempt(input: { boxId: string; to: string; leadId?: string; outboxId?: string; mode: string; messageId: string }, now = new Date()): number {
  const r = mailDb()
    .prepare("INSERT INTO mail_sends (box_id, outbox_id, lead_id, to_addr, to_domain, mode, ok, message_id, at) VALUES (?,?,?,?,?,?,NULL,?,?)")
    .run(input.boxId, input.outboxId ?? null, input.leadId ?? null, input.to, domainOf(input.to), input.mode, input.messageId, now.toISOString());
  return Number(r.lastInsertRowid);
}

export function recordResult(sendId: number, ok: boolean, error = "", ctx?: { boxId: string; leadId?: string; live: boolean }, now = new Date()) {
  const d = mailDb();
  d.prepare("UPDATE mail_sends SET ok=?, error=? WHERE id=?").run(ok ? 1 : 0, error.slice(0, 500), sendId);
  if (ok && ctx?.live) {
    ensureState(ctx.boxId);
    d.prepare("UPDATE mail_box_state SET first_sent_at=? WHERE box_id=? AND first_sent_at IS NULL").run(now.toISOString(), ctx.boxId);
    if (ctx.leadId) // 最後に実際に送った箱を担当にする（手動停止で付け替えた場合も以後はその箱）
      d.prepare("INSERT INTO mail_lead_box (lead_id, box_id, at) VALUES (?,?,?) ON CONFLICT(lead_id) DO UPDATE SET box_id=excluded.box_id, at=excluded.at WHERE box_id!=excluded.box_id").run(ctx.leadId, ctx.boxId, now.toISOString());
  }
}

/** 不達（バウンス）を記録する。受信側で不達通知を見つけたら宛先アドレスで呼ぶ → そのボックスの失敗に数える */
export function recordBounce(toAddr: string, detail = "bounce", now = new Date()): string | null {
  const r = mailDb()
    .prepare("SELECT box_id, lead_id, outbox_id FROM mail_sends WHERE to_addr=? AND ok=1 ORDER BY at DESC LIMIT 1")
    .get(toAddr.trim()) as { box_id: string; lead_id: string | null; outbox_id: string | null } | undefined;
  if (!r) return null;
  mailDb()
    .prepare("INSERT INTO mail_sends (box_id, outbox_id, lead_id, to_addr, to_domain, mode, ok, error, at) VALUES (?,?,?,?,?,'bounce',0,?,?)")
    .run(r.box_id, r.outbox_id, r.lead_id, toAddr.trim(), domainOf(toAddr), detail.slice(0, 500), now.toISOString());
  return r.box_id;
}

/** 送信済みアウトボックスがどのボックスから出たか */
export function boxForOutbox(outboxId: string): string | null {
  const r = mailDb().prepare("SELECT box_id FROM mail_sends WHERE outbox_id=? AND ok=1 ORDER BY at DESC LIMIT 1").get(outboxId) as { box_id: string } | undefined;
  return r?.box_id ?? null;
}

/* ------------------------------ 配信停止トークン ------------------------------ */

function unsubSecret(): string {
  const fromEnv = env().UNSUB_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const d = mailDb();
  const row = d.prepare("SELECT value FROM auto_settings WHERE key='unsub_secret'").get() as { value?: string } | undefined;
  if (row?.value) return row.value;
  const s = randomBytes(32).toString("hex");
  d.prepare("INSERT OR IGNORE INTO auto_settings (key, value) VALUES ('unsub_secret', ?)").run(s);
  return (d.prepare("SELECT value FROM auto_settings WHERE key='unsub_secret'").get() as { value: string }).value;
}

const sign = (id: string) => createHmac("sha256", unsubSecret()).update(`unsub:${id}`).digest("base64url").slice(0, 32);

export function unsubToken(leadId: string): string {
  return `${Buffer.from(leadId).toString("base64url")}.${sign(leadId)}`;
}

export function verifyUnsubToken(token: string): string | null {
  const [a, sig] = String(token).split(".");
  if (!a || !sig) return null;
  let id = "";
  try {
    id = Buffer.from(a, "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!id) return null;
  const want = Buffer.from(sign(id));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

/** APP_URL があれば配信停止ページの URL（無ければ空） */
export function unsubUrl(leadId: string): string {
  const base = env().APP_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/api/unsubscribe/${unsubToken(leadId)}` : "";
}

/* ------------------------------ 送信ドメインの DNS 確認 ------------------------------ */

export interface DnsCheck {
  domain: string;
  spf: string | null; // 見つかったレコード（無ければ null）
  dmarc: string | null;
  dkim: string | null; // selector 指定時のみ
  dkimSelector: string;
  error: string;
}

const dnsCache = new Map<string, { at: number; v: DnsCheck }>();

async function txt(name: string, ms = 3000): Promise<string[]> {
  try {
    const r = await Promise.race([resolveTxt(name), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
    return r.map((parts) => parts.join(""));
  } catch {
    return [];
  }
}

export async function checkDomainDns(domain: string, dkimSelector = ""): Promise<DnsCheck> {
  const key = `${domain}|${dkimSelector}`;
  const hit = dnsCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
  const v: DnsCheck = { domain, spf: null, dmarc: null, dkim: null, dkimSelector, error: "" };
  if (!domain) v.error = "送信元アドレスが未設定";
  else {
    const [root, dm, dk] = await Promise.all([txt(domain), txt(`_dmarc.${domain}`), dkimSelector ? txt(`${dkimSelector}._domainkey.${domain}`) : Promise.resolve([])]);
    v.spf = root.find((t) => /^v=spf1/i.test(t)) ?? null;
    v.dmarc = dm.find((t) => /^v=DMARC1/i.test(t)) ?? null;
    v.dkim = dk.find((t) => /p=/i.test(t)) ?? null;
  }
  dnsCache.set(key, { at: Date.now(), v });
  return v;
}
