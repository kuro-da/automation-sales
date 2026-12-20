/**
 * セルフ予約（見込み客がメール・フォーム文面のリンクから日時を選ぶとアポが自動登録される）。
 * - bookingUrl(leadId) … 署名付きリンク（45日有効）。文面テンプレートに差し込む。
 * - 事業ごとの受付ルール（booking_rules）と日本の祝日・休業日から空き枠を作る。
 * - bookSlot() … 枠の再確認 → createAppointment(source:"booking") → 確認メール・社内通知。
 * アポの登録は store.createAppointment() 経由のみ（月次カウントの唯一の入口）。
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getBusiness, type Business } from "../businesses";
import { getLead, logActivity, type Lead } from "../crm";
import { sendMail } from "../mailer";
import { autoDb, createAppointment, getAppointment, listAppointments, setAppointmentStatus, type Appointment } from "./store";
import { emitAppointmentEvent } from "./notify";

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS booking_rules (
        business_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1,
        weekdays TEXT NOT NULL, start_hour INTEGER NOT NULL, end_hour INTEGER NOT NULL,
        slot_minutes INTEGER NOT NULL, buffer_minutes INTEGER NOT NULL, max_per_slot INTEGER NOT NULL,
        lead_hours INTEGER NOT NULL, horizon_days INTEGER NOT NULL,
        methods TEXT NOT NULL DEFAULT '', closed_dates TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS booking_events (
        id TEXT PRIMARY KEY, token_key TEXT NOT NULL, lead_id TEXT NOT NULL, kind TEXT NOT NULL,
        appointment_id TEXT, scheduled_at TEXT, method TEXT NOT NULL DEFAULT '',
        contact_name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_booking_events_token ON booking_events(token_key, created_at);
    `);
    ready = true;
  }
  return d;
}

/* ------------------------------- tokens ------------------------------- */

export const TOKEN_DAYS = 45;
const DAY = 86_400_000;

function secret(): string {
  const env = process.env.BOOKING_SECRET?.trim();
  if (env) return env;
  const d = db();
  d.prepare("INSERT OR IGNORE INTO auto_settings (key, value) VALUES ('booking_secret', ?)").run(randomBytes(32).toString("hex"));
  return String((d.prepare("SELECT value FROM auto_settings WHERE key='booking_secret'").get() as { value: string }).value);
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");
/** 予約リンクと同じ秘密鍵での HMAC 署名（注文リンク /go/ が使う。orders.ts） */
export const signPayload = (payload: string) => sign(payload);

/** 署名付きトークン（base64url(leadId.有効期限秒) + "." + HMAC-SHA256） */
export function makeToken(leadId: string, now = new Date()): string {
  const exp = Math.floor((now.getTime() + TOKEN_DAYS * DAY) / 1000);
  const payload = b64(`${leadId}.${exp}`);
  return `${payload}.${sign(payload)}`;
}

export type TokenCheck = { ok: true; leadId: string; expiresAt: Date } | { ok: false; reason: "invalid" | "expired" };

export function verifyToken(token: string, now = new Date()): TokenCheck {
  const [payload, sig, extra] = String(token ?? "").split(".");
  if (!payload || !sig || extra !== undefined) return { ok: false, reason: "invalid" };
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "invalid" };
  const raw = Buffer.from(payload, "base64url").toString("utf8");
  const dot = raw.lastIndexOf(".");
  const leadId = raw.slice(0, dot);
  const exp = Number(raw.slice(dot + 1));
  if (dot <= 0 || !Number.isFinite(exp)) return { ok: false, reason: "invalid" };
  if (exp * 1000 < now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, leadId, expiresAt: new Date(exp * 1000) };
}

export function appUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:4322").replace(/\/+$/, "");
}

/** 予約ページのURL。メール・フォーム文面に差し込む。 */
export function bookingUrl(leadId: string, now = new Date()): string {
  return `${appUrl()}/book/${makeToken(leadId, now)}`;
}

const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 32);

/* ------------------------------ holidays ------------------------------ */

/** 日本の国民の祝日（振替休日・国民の休日を含む）2026–2027 */
export const JP_HOLIDAYS: Record<string, string> = {
  "2026-01-01": "元日",
  "2026-01-12": "成人の日",
  "2026-02-11": "建国記念の日",
  "2026-02-23": "天皇誕生日",
  "2026-03-20": "春分の日",
  "2026-04-29": "昭和の日",
  "2026-05-03": "憲法記念日",
  "2026-05-04": "みどりの日",
  "2026-05-05": "こどもの日",
  "2026-05-06": "振替休日",
  "2026-07-20": "海の日",
  "2026-08-11": "山の日",
  "2026-09-21": "敬老の日",
  "2026-09-22": "国民の休日",
  "2026-09-23": "秋分の日",
  "2026-10-12": "スポーツの日",
  "2026-11-03": "文化の日",
  "2026-11-23": "勤労感謝の日",
  "2027-01-01": "元日",
  "2027-01-11": "成人の日",
  "2027-02-11": "建国記念の日",
  "2027-02-23": "天皇誕生日",
  "2027-03-21": "春分の日",
  "2027-03-22": "振替休日",
  "2027-04-29": "昭和の日",
  "2027-05-03": "憲法記念日",
  "2027-05-04": "みどりの日",
  "2027-05-05": "こどもの日",
  "2027-07-19": "海の日",
  "2027-08-11": "山の日",
  "2027-09-20": "敬老の日",
  "2027-09-23": "秋分の日",
  "2027-10-11": "スポーツの日",
  "2027-11-03": "文化の日",
  "2027-11-23": "勤労感謝の日",
};

export const isHoliday = (date: string) => date in JP_HOLIDAYS;

/* -------------------------------- rules -------------------------------- */

export type BookingMethod = "phone" | "online" | "visit";
export const METHOD_LABEL: Record<BookingMethod, string> = { phone: "電話", online: "オンライン", visit: "訪問" };
const ALL_METHODS: BookingMethod[] = ["phone", "online", "visit"];

export interface BookingRules {
  businessId: string;
  enabled: boolean;
  weekdays: number[]; // 0=日 … 6=土
  startHour: number;
  endHour: number;
  slotMinutes: number;
  bufferMinutes: number;
  maxPerSlot: number;
  leadHours: number; // 何時間後から受け付けるか（加えて「翌営業日以降」）
  horizonDays: number;
  methods: BookingMethod[];
  closedDates: string[]; // "YYYY-MM-DD" または毎年の "MM-DD"
}

const DEFAULT_METHODS: Record<string, BookingMethod[]> = {
  agency: ["online", "visit"],
  sports: ["visit"],
  oa: ["phone", "visit"],
  web: ["online"],
  food: ["visit"],
  meat: ["phone"],
};

export function defaultRules(businessId: string): BookingRules {
  return {
    businessId,
    enabled: true,
    weekdays: [1, 2, 3, 4, 5],
    startHour: 10,
    endHour: 17,
    slotMinutes: 30,
    bufferMinutes: 0,
    maxPerSlot: 1,
    leadHours: 24,
    horizonDays: 14,
    methods: DEFAULT_METHODS[businessId] ?? ["phone", "online"],
    closedDates: ["12-29", "12-30", "12-31", "01-02", "01-03"],
  };
}

const clamp = (v: number, lo: number, hi: number, fb: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fb);
const csv = (s: string) => s.split(/[,\s、]+/).map((x) => x.trim()).filter(Boolean);

export function normalizeRules(r: BookingRules): BookingRules {
  const d = defaultRules(r.businessId);
  const weekdays = [...new Set(r.weekdays.filter((w) => Number.isInteger(w) && w >= 0 && w <= 6))].sort();
  const startHour = clamp(r.startHour, 0, 23, d.startHour);
  const endHour = clamp(r.endHour, startHour + 1, 24, Math.max(startHour + 1, d.endHour));
  const methods = r.methods.filter((m) => ALL_METHODS.includes(m));
  return {
    businessId: r.businessId,
    enabled: !!r.enabled,
    weekdays,
    startHour,
    endHour,
    slotMinutes: clamp(r.slotMinutes, 10, 240, d.slotMinutes),
    bufferMinutes: clamp(r.bufferMinutes, 0, 240, 0),
    maxPerSlot: clamp(r.maxPerSlot, 1, 50, 1),
    leadHours: clamp(r.leadHours, 0, 24 * 14, d.leadHours),
    horizonDays: clamp(r.horizonDays, 1, 90, d.horizonDays),
    methods: methods.length ? methods : d.methods,
    closedDates: r.closedDates.filter((x) => /^(\d{4}-)?\d{2}-\d{2}$/.test(x)),
  };
}

export function getRules(businessId: string): BookingRules {
  const r = db().prepare("SELECT * FROM booking_rules WHERE business_id=?").get(businessId) as Record<string, string | number> | undefined;
  if (!r) return defaultRules(businessId);
  return normalizeRules({
    businessId,
    enabled: Number(r.enabled) === 1,
    weekdays: csv(String(r.weekdays)).map(Number),
    startHour: Number(r.start_hour),
    endHour: Number(r.end_hour),
    slotMinutes: Number(r.slot_minutes),
    bufferMinutes: Number(r.buffer_minutes),
    maxPerSlot: Number(r.max_per_slot),
    leadHours: Number(r.lead_hours),
    horizonDays: Number(r.horizon_days),
    methods: csv(String(r.methods)) as BookingMethod[],
    closedDates: csv(String(r.closed_dates)),
  });
}

export function saveRules(input: BookingRules): BookingRules {
  const r = normalizeRules(input);
  db()
    .prepare(
      `INSERT INTO booking_rules (business_id, enabled, weekdays, start_hour, end_hour, slot_minutes, buffer_minutes, max_per_slot, lead_hours, horizon_days, methods, closed_dates, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(business_id) DO UPDATE SET enabled=excluded.enabled, weekdays=excluded.weekdays, start_hour=excluded.start_hour,
         end_hour=excluded.end_hour, slot_minutes=excluded.slot_minutes, buffer_minutes=excluded.buffer_minutes,
         max_per_slot=excluded.max_per_slot, lead_hours=excluded.lead_hours, horizon_days=excluded.horizon_days,
         methods=excluded.methods, closed_dates=excluded.closed_dates, updated_at=excluded.updated_at`,
    )
    .run(
      r.businessId,
      r.enabled ? 1 : 0,
      r.weekdays.join(","),
      r.startHour,
      r.endHour,
      r.slotMinutes,
      r.bufferMinutes,
      r.maxPerSlot,
      r.leadHours,
      r.horizonDays,
      r.methods.join(","),
      r.closedDates.join(","),
      new Date().toISOString(),
    );
  return r;
}

/* --------------------------------- slots -------------------------------- */

const JST = 9 * 3_600_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** JST の "YYYY-MM-DD"（UTC日付演算用） */
function jstDate(t: number): string {
  const j = new Date(t + JST);
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}`;
}
/** "YYYY-MM-DD" + 分 → epoch ms */
function jstEpoch(date: string, minutes: number): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d, 0, minutes) - JST;
}
const addDays = (date: string, n: number) => jstDate(jstEpoch(date, 0) + n * DAY);
const weekday = (date: string) => new Date(jstEpoch(date, 0) + JST).getUTCDay();

/** "YYYY-MM-DDTHH:mm"（JST）→ epoch ms。不正なら NaN */
export function parseJst(at: string): number {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(at ?? "");
  return m ? jstEpoch(m[1], Number(m[2]) * 60 + Number(m[3])) : NaN;
}
export function formatJst(t: number): string {
  const j = new Date(t + JST);
  return `${jstDate(t)}T${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}

/** その日に受け付けるか（曜日・祝日・休業日） */
export function isOpenDay(r: BookingRules, date: string): boolean {
  if (!r.weekdays.includes(weekday(date))) return false;
  if (isHoliday(date)) return false;
  return !r.closedDates.some((c) => c === date || c === date.slice(5));
}

export interface Slot {
  at: string; // "YYYY-MM-DDTHH:mm"（JST）
  date: string;
  time: string; // "HH:mm"
  remaining: number;
}

/** 予定中アポの開始時刻（epoch ms）。自分の予約（excludeLeadId）は除外できる。 */
function takenStarts(businessId: string, excludeLeadId?: string): number[] {
  return listAppointments({ businessId, limit: 1000 })
    .filter((a) => a.status === "scheduled" && a.scheduledAt && a.leadId !== excludeLeadId)
    .map((a) => parseJst(a.scheduledAt!.slice(0, 16)))
    .filter(Number.isFinite);
}

/** 受付可能な枠。now から leadHours 以降かつ翌営業日以降、horizonDays 以内。 */
export function availableSlots(businessId: string, opts: { now?: Date; excludeLeadId?: string; rules?: BookingRules } = {}): Slot[] {
  const r = opts.rules ?? getRules(businessId);
  if (!r.enabled) return [];
  const now = (opts.now ?? new Date()).getTime();
  const today = jstDate(now);
  // 翌営業日（受付曜日・祝日・休業日を考慮）
  let firstDay = addDays(today, 1);
  for (let i = 0; i < 60 && !isOpenDay(r, firstDay); i++) firstDay = addDays(firstDay, 1);
  const earliest = Math.max(now + r.leadHours * 3_600_000, jstEpoch(firstDay, 0));
  const last = addDays(today, r.horizonDays);
  const taken = takenStarts(businessId, opts.excludeLeadId);
  const slotMs = r.slotMinutes * 60_000;
  const out: Slot[] = [];
  for (let date = firstDay; date <= last; date = addDays(date, 1)) {
    if (!isOpenDay(r, date)) continue;
    for (let m = r.startHour * 60; m + r.slotMinutes <= r.endHour * 60; m += r.slotMinutes + r.bufferMinutes) {
      const t = jstEpoch(date, m);
      if (t < earliest) continue;
      // 枠と重なる予定中アポ（枠の前後 slotMinutes 未満で始まるもの）を数える
      const used = taken.filter((x) => Math.abs(x - t) < slotMs).length;
      const remaining = r.maxPerSlot - used;
      if (remaining <= 0) continue;
      out.push({ at: `${date}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, date, time: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, remaining });
    }
  }
  return out;
}

/** 週ごと（月曜始まり）にまとめる */
export function groupByWeek(slots: Slot[]): { weekStart: string; days: { date: string; slots: Slot[] }[] }[] {
  const weeks = new Map<string, Map<string, Slot[]>>();
  for (const s of slots) {
    const wd = weekday(s.date);
    const ws = addDays(s.date, -((wd + 6) % 7));
    const w = weeks.get(ws) ?? new Map<string, Slot[]>();
    w.set(s.date, [...(w.get(s.date) ?? []), s]);
    weeks.set(ws, w);
  }
  return [...weeks.entries()].map(([weekStart, days]) => ({ weekStart, days: [...days.entries()].map(([date, slots]) => ({ date, slots })) }));
}

const WD = ["日", "月", "火", "水", "木", "金", "土"];
/** "2026-12-22T10:00" → "12月22日(火) 10:00" */
export function labelJst(at: string, withYear = false): string {
  const date = at.slice(0, 10);
  const [y, m, d] = date.split("-").map(Number);
  return `${withYear ? `${y}年` : ""}${m}月${d}日(${WD[weekday(date)]})${at.length > 10 ? ` ${at.slice(11, 16)}` : ""}`;
}

/* ------------------------------- booking ------------------------------- */

export const RATE_LIMIT_PER_DAY = 5;

export interface BookingContext {
  lead: Lead;
  business: Business;
  rules: BookingRules;
  current: Appointment | null; // 予定中のアポ（あれば）
  expiresAt: Date;
}

export type ContextResult = { ok: true; ctx: BookingContext } | { ok: false; reason: "invalid" | "expired" | "not_found" };

export function loadContext(token: string, now = new Date()): ContextResult {
  const v = verifyToken(token, now);
  if (!v.ok) return v;
  const lead = getLead(v.leadId);
  const business = lead ? getBusiness(lead.businessId) : undefined;
  if (!lead || !business) return { ok: false, reason: "not_found" };
  return { ok: true, ctx: { lead, business, rules: getRules(business.id), current: currentAppointment(lead.id), expiresAt: v.expiresAt } };
}

export function currentAppointment(leadId: string): Appointment | null {
  const d = db();
  const r = d
    .prepare("SELECT id FROM appointments WHERE lead_id=? AND status='scheduled' ORDER BY created_at DESC")
    .get(leadId) as { id?: string } | undefined;
  return r?.id ? getAppointment(r.id) : null;
}

function countRecent(key: string, now: Date): number {
  const r = db()
    .prepare("SELECT COUNT(*) AS n FROM booking_events WHERE token_key=? AND kind IN ('book','change','cancel') AND created_at>=?")
    .get(key, new Date(now.getTime() - DAY).toISOString()) as { n: number };
  return Number(r.n) || 0;
}

export interface BookInput {
  token: string;
  at: string; // "YYYY-MM-DDTHH:mm" JST
  method?: string;
  contactName?: string;
  phone?: string;
  note?: string;
  now?: Date;
}

export type BookResult =
  | { ok: true; appointment: Appointment; changed: boolean; at: string; mail: { lead: string; notify: string } }
  | { ok: false; code: "invalid" | "expired" | "not_found" | "rate_limited" | "slot_taken" | "bad_slot" | "duplicate" | "closed"; message: string };

const MSG = {
  invalid: "リンクが正しくありません。お手数ですが、メールに記載のリンクから開き直してください。",
  expired: "リンクの有効期限が切れています。お手数ですが、メールにご返信いただければ日程をご案内します。",
  not_found: "ご予約情報が見つかりませんでした。メールにご返信いただければ担当者よりご連絡します。",
  rate_limited: "本日の変更回数の上限に達しました。お手数ですが、メールにご返信いただくか、明日以降に再度お試しください。",
  slot_taken: "申し訳ありません。その時間はたった今埋まりました。別の時間をお選びください。",
  bad_slot: "選択された時間はご予約いただけません。一覧から時間をお選びください。",
  duplicate: "すでにご登録いただいている日程があります。担当者よりご連絡します。",
  closed: "現在、オンラインでのご予約を受け付けていません。メールにご返信ください。",
} as const;

const clean = (s: string | undefined, max: number) => String(s ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

/** 日時を確定する（新規・変更）。枠の確認〜登録は同期で行い、BEGIN IMMEDIATE で他プロセスとも競合しない。 */
export async function bookSlot(input: BookInput): Promise<BookResult> {
  const now = input.now ?? new Date();
  const c = loadContext(input.token, now);
  if (!c.ok) return { ok: false, code: c.reason, message: MSG[c.reason] };
  const { lead, business, rules } = c.ctx;
  if (!rules.enabled) return { ok: false, code: "closed", message: MSG.closed };
  const key = tokenKey(input.token);
  if (countRecent(key, now) >= RATE_LIMIT_PER_DAY) return { ok: false, code: "rate_limited", message: MSG.rate_limited };

  const method = (rules.methods.includes(input.method as BookingMethod) ? input.method : rules.methods[0]) as BookingMethod;
  const contactName = clean(input.contactName, 60);
  const phone = clean(input.phone, 30);
  const note = clean(input.note, 500);

  const d = db();
  let appointment: Appointment | null = null;
  let previous: Appointment | null = null;
  d.exec("BEGIN IMMEDIATE");
  try {
    const slot = availableSlots(business.id, { now, excludeLeadId: lead.id, rules }).find((s) => s.at === input.at);
    if (!slot) {
      d.exec("ROLLBACK");
      // 枠の形として正しいのに無い＝埋まった、それ以外は不正
      const shapeOk = Number.isFinite(parseJst(input.at));
      const takenNow = shapeOk && availableSlots(business.id, { now, excludeLeadId: lead.id, rules: { ...rules, maxPerSlot: 1000 } }).some((s) => s.at === input.at);
      return takenNow ? { ok: false, code: "slot_taken", message: MSG.slot_taken } : { ok: false, code: "bad_slot", message: MSG.bad_slot };
    }
    previous = currentAppointment(lead.id);
    if (previous) setAppointmentStatus(previous.id, "canceled");
    const notes = [
      `予約ページ: ${METHOD_LABEL[method]}`,
      contactName && `ご担当: ${contactName}`,
      phone && `TEL: ${phone}`,
      note && `メモ: ${note}`,
      previous?.notes && previous.source !== "booking" ? `（変更前のメモ）${previous.notes}` : "",
    ]
      .filter(Boolean)
      .join(" / ");
    appointment = createAppointment({ leadId: lead.id, source: "booking", scheduledAt: input.at, notes, at: now.toISOString() });
    if (!appointment || appointment.status !== "scheduled" || appointment.scheduledAt !== input.at) {
      d.exec("ROLLBACK");
      return { ok: false, code: "duplicate", message: MSG.duplicate };
    }
    d.prepare(
      "INSERT INTO booking_events (id, token_key, lead_id, kind, appointment_id, scheduled_at, method, contact_name, phone, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run(randomUUID(), key, lead.id, previous ? "change" : "book", appointment.id, input.at, method, contactName, phone, note, now.toISOString());
    d.exec("COMMIT");
  } catch (e) {
    try {
      d.exec("ROLLBACK");
    } catch {}
    throw e;
  }

  const changed = !!previous;
  emitAppointmentEvent(changed ? "rescheduled" : "created", appointment.id, { previousAt: previous?.scheduledAt ?? null, previousId: previous?.id ?? null });
  logActivity(
    lead.id,
    changed
      ? `予約ページで日程変更: ${previous?.scheduledAt ? labelJst(previous.scheduledAt) : "未定"} → ${labelJst(input.at)}（${METHOD_LABEL[method]}）`
      : `予約ページで日程確定: ${labelJst(input.at)}（${METHOD_LABEL[method]}）`,
    now.toISOString(),
  );
  const mail = await sendBookingMails({ lead, business, rules, at: input.at, method, contactName, phone, note, changed, token: input.token });
  return { ok: true, appointment, changed, at: input.at, mail };
}

/** 予約の取り消し（見込み客側から） */
export async function cancelBooking(token: string, now = new Date()): Promise<{ ok: boolean; message: string }> {
  const c = loadContext(token, now);
  if (!c.ok) return { ok: false, message: MSG[c.reason] };
  const key = tokenKey(token);
  if (countRecent(key, now) >= RATE_LIMIT_PER_DAY) return { ok: false, message: MSG.rate_limited };
  const cur = c.ctx.current;
  if (!cur) return { ok: false, message: "取り消す予約がありません。" };
  setAppointmentStatus(cur.id, "canceled");
  emitAppointmentEvent("canceled", cur.id);
  db()
    .prepare("INSERT INTO booking_events (id, token_key, lead_id, kind, appointment_id, scheduled_at, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(randomUUID(), key, c.ctx.lead.id, "cancel", cur.id, cur.scheduledAt, now.toISOString());
  logActivity(c.ctx.lead.id, `予約ページで取り消し: ${cur.scheduledAt ? labelJst(cur.scheduledAt) : "日時未定"}`, now.toISOString());
  const to = process.env.BOOKING_NOTIFY_TO?.trim();
  if (to)
    await sendMail({
      to,
      subject: `【予約取消】${c.ctx.lead.company}（${c.ctx.business.name}）`,
      body: `${c.ctx.lead.company} が予約を取り消しました。\n日時: ${cur.scheduledAt ? labelJst(cur.scheduledAt, true) : "未定"}\n`,
    }).catch(() => null);
  return { ok: true, message: "ご予約を取り消しました。" };
}

/* -------------------------------- mails -------------------------------- */

const utcStamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function googleCalendarUrl(opts: { title: string; at: string; minutes: number; details: string }): string {
  const t = parseJst(opts.at);
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: opts.title,
    dates: `${utcStamp(t)}/${utcStamp(t + opts.minutes * 60_000)}`,
    details: opts.details,
    ctz: "Asia/Tokyo",
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/** iCalendar（.ics）本文。/api/book/[token]/ics から配信する。 */
export function buildIcs(opts: { uid: string; title: string; at: string; minutes: number; description: string }): string {
  const t = parseJst(opts.at);
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MediaBrain//Booking//JA",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${opts.uid}@booking`,
    `DTSTAMP:${utcStamp(Date.now())}`,
    `DTSTART:${utcStamp(t)}`,
    `DTEND:${utcStamp(t + opts.minutes * 60_000)}`,
    `SUMMARY:${esc(opts.title)}`,
    `DESCRIPTION:${esc(opts.description)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

async function sendBookingMails(o: {
  lead: Lead;
  business: Business;
  rules: BookingRules;
  at: string;
  method: BookingMethod;
  contactName: string;
  phone: string;
  note: string;
  changed: boolean;
  token: string;
}): Promise<{ lead: string; notify: string }> {
  const when = `${labelJst(o.at, true)}〜（${o.rules.slotMinutes}分程度）`;
  const title = `${o.business.cta}｜${o.business.sender}`;
  const link = `${appUrl()}/book/${o.token}`;
  const gcal = googleCalendarUrl({ title, at: o.at, minutes: o.rules.slotMinutes, details: `${o.business.cta}\n方法: ${METHOD_LABEL[o.method]}\n変更: ${link}` });
  const out = { lead: "メールアドレスなし（送信せず）", notify: "BOOKING_NOTIFY_TO 未設定" };

  if (o.lead.email) {
    const body = [
      `${o.lead.company}`,
      `${o.contactName || o.lead.contactName || "ご担当者"} 様`,
      "",
      `${o.changed ? "日程の変更" : "ご予約"}ありがとうございます。以下の内容で承りました。`,
      "",
      `■ 内容: ${o.business.cta}`,
      `■ 日時: ${when}`,
      `■ 方法: ${METHOD_LABEL[o.method]}`,
      o.method === "online" ? "  ※オンライン会議のURLは前日までに担当者よりお送りします。" : "",
      o.method === "phone" ? `  ※当日、担当者よりお電話します${o.phone ? `（${o.phone}）` : ""}。` : "",
      o.method === "visit" ? "  ※ご訪問先・詳細は担当者より事前にご連絡します。" : "",
      "",
      "▼ カレンダーに追加（Googleカレンダー）",
      gcal,
      "▼ カレンダーに追加（.ics ファイル: Outlook・iPhone など）",
      `${appUrl()}/api/book/${o.token}/ics`,
      "",
      "▼ 日程の変更・取り消しはこちら",
      link,
      "",
      o.business.sender,
    ]
      .filter((l, i, a) => l !== "" || a[i - 1] !== "")
      .join("\n");
    const r = await sendMail({ to: o.lead.email, subject: `【${o.changed ? "日程変更" : "ご予約確定"}】${labelJst(o.at)}｜${o.business.cta}`, body }).catch((e) => ({
      ok: false,
      message: String(e),
    }));
    out.lead = r.message;
  }

  const notifyTo = process.env.BOOKING_NOTIFY_TO?.trim();
  if (notifyTo) {
    const body = [
      `予約ページから${o.changed ? "日程変更" : "新しい予約"}が入りました。`,
      "",
      `事業: ${o.business.name}`,
      `会社: ${o.lead.company}`,
      `日時: ${when}`,
      `方法: ${METHOD_LABEL[o.method]}`,
      `ご担当: ${o.contactName || o.lead.contactName || "—"}`,
      `TEL: ${o.phone || o.lead.phone || "—"}`,
      `メール: ${o.lead.email || "—"}`,
      `メモ: ${o.note || "—"}`,
      "",
      `リード: ${appUrl()}/leads/${o.lead.id}`,
    ].join("\n");
    const r = await sendMail({ to: notifyTo, subject: `【予約${o.changed ? "変更" : ""}】${labelJst(o.at)} ${o.lead.company}（${o.business.name}）`, body }).catch((e) => ({
      ok: false,
      message: String(e),
    }));
    out.notify = r.message;
  }
  return out;
}

/* -------------------------------- admin -------------------------------- */

export interface BookingRow extends Appointment {
  method: string;
  contactName: string;
}

/** 予約ページ経由のアポ一覧（新しい順） */
export function listBookings(opts: { businessId?: string; limit?: number } = {}): BookingRow[] {
  const ev = new Map<string, { method: string; contact_name: string }>();
  for (const r of db().prepare("SELECT appointment_id, method, contact_name FROM booking_events WHERE appointment_id IS NOT NULL").all() as {
    appointment_id: string;
    method: string;
    contact_name: string;
  }[])
    ev.set(r.appointment_id, r);
  return listAppointments({ businessId: opts.businessId, limit: opts.limit ?? 200 })
    .filter((a) => a.source === "booking")
    .map((a) => {
      const e = ev.get(a.id);
      return { ...a, method: e?.method ? METHOD_LABEL[e.method as BookingMethod] ?? e.method : "", contactName: e?.contact_name ?? "" };
    });
}
