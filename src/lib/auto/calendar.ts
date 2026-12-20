/**
 * アポを他のアプリへ出す（読み取り専用の外部連携）。
 * - ICS 購読フィード（/api/calendar/<token>.ics）: Google カレンダー・Outlook・iPhone が定期的に読みに来る。
 *   トークン＝長い乱数（auto_settings に保存）。再発行すると古いURLは無効。
 * - Excel / CSV 書き出し（/api/appointments/export・ログイン必須）。
 * アポの行そのものは store.ts のまま。ここでは読むだけで、ICS の SEQUENCE / LAST-MODIFIED のために
 * 変更の痕跡（appointment_sync）だけを自前のテーブルに持つ。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getBusiness } from "../businesses";
import { autoDb, type AppointmentSource, type AppointmentStatus } from "./store";

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS appointment_sync (
        appointment_id TEXT PRIMARY KEY, sig TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, modified_at TEXT NOT NULL
      );
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

const JST = 9 * 3_600_000;
const DAY = 86_400_000;

export function appUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:4322").replace(/\/+$/, "");
}

/* ------------------------------- labels ------------------------------- */

export const SOURCE_LABEL: Record<AppointmentSource, string> = {
  email_reply: "メール返信",
  line: "LINE",
  call: "架電",
  form: "フォーム",
  booking: "予約ページ",
  manual: "手動",
};
export const STATUS_LABEL: Record<AppointmentStatus, string> = { scheduled: "予定", done: "実施済み", no_show: "不在・すっぽかし", canceled: "キャンセル" };

const WD = ["日", "月", "火", "水", "木", "金", "土"];
const pad = (n: number) => String(n).padStart(2, "0");

/* ------------------------------- 日時 ------------------------------- */

export type ApptTime = { kind: "time"; epoch: number } | { kind: "date"; date: string };

/**
 * scheduled_at を解釈する。"YYYY-MM-DDTHH:mm(:ss)" はJSTの壁時計、Z／オフセット付きはその時刻、
 * "YYYY-MM-DD" だけなら終日。読めなければ null。
 */
export function parseApptTime(raw: string | null | undefined): ApptTime | null {
  const v = s(raw).trim();
  if (!v) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return { kind: "date", date: v };
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, tz] = m;
  if (tz) {
    const t = Date.parse(v.replace(" ", "T"));
    return Number.isFinite(t) ? { kind: "time", epoch: t } : null;
  }
  const t = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(sec ?? 0)) - JST;
  return Number.isFinite(t) ? { kind: "time", epoch: t } : null;
}

/** epoch → JST の "YYYY-MM-DD HH:mm" */
export function jstText(epoch: number): string {
  const j = new Date(epoch + JST);
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}

/** 表示用: "12月22日(火) 10:00"（日付だけなら時刻なし。未定は「日時未定」） */
export function apptLabel(raw: string | null | undefined, withYear = false): string {
  const t = parseApptTime(raw);
  if (!t) return raw ? s(raw) : "日時未定";
  const j = t.kind === "time" ? new Date(t.epoch + JST) : new Date(Date.parse(`${t.date}T00:00:00Z`));
  const head = `${withYear ? `${j.getUTCFullYear()}年` : ""}${j.getUTCMonth() + 1}月${j.getUTCDate()}日(${WD[j.getUTCDay()]})`;
  return t.kind === "time" ? `${head} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}` : head;
}

/** 日時のまとまり（書き出し・一覧用）。日付だけ・未定もそのまま返す */
export function apptText(raw: string | null | undefined): string {
  const t = parseApptTime(raw);
  if (!t) return s(raw);
  return t.kind === "time" ? jstText(t.epoch) : t.date;
}

/** JST の "YYYY-MM-DD"（epoch から） */
export function jstDate(epoch: number): string {
  return jstText(epoch).slice(0, 10);
}

/** アポの長さ（分）。APPT_DURATION_MIN（既定60・15〜480） */
export function durationMin(): number {
  const n = Number(process.env.APPT_DURATION_MIN);
  return Number.isFinite(n) && n >= 15 && n <= 480 ? Math.round(n) : 60;
}

/* ------------------------------- 明細 ------------------------------- */

export interface ApptDetail {
  id: string;
  leadId: string;
  businessId: string;
  businessName: string;
  source: AppointmentSource;
  scheduledAt: string | null;
  status: AppointmentStatus;
  notes: string;
  createdAt: string;
  company: string;
  contactName: string;
  phone: string;
  email: string;
  /** 電話・オンライン・訪問（予約ページのメモから。分からなければ空） */
  method: string;
  /** 訪問のときの住所（リードの都道府県・市区町村・住所） */
  location: string;
  leadUrl: string;
}

function parseMeta(v: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(s(v) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

export function methodOf(notes: string, source: string): string {
  const m = /予約ページ[:：]\s*(電話|オンライン|訪問)/.exec(notes) ?? /(訪問|オンライン|Zoom|Teams|Meet)/i.exec(notes);
  if (m) return /zoom|teams|meet/i.test(m[1]) ? "オンライン" : m[1];
  return source === "call" ? "電話" : "";
}

const DETAIL_SELECT = `SELECT a.id, a.lead_id, a.business_id, a.source, a.scheduled_at, a.status, a.notes, a.created_at,
  l.company, l.contact_name, l.phone, l.email, l.meta
  FROM appointments a LEFT JOIN leads l ON l.id=a.lead_id`;

function toDetail(r: Row): ApptDetail {
  const meta = parseMeta(r.meta);
  const notes = s(r.notes);
  const method = methodOf(notes, s(r.source));
  const location = method === "訪問" ? [meta.area, meta.city, meta.address].map(s).filter(Boolean).join("") : "";
  const businessId = s(r.business_id);
  return {
    id: s(r.id),
    leadId: s(r.lead_id),
    businessId,
    businessName: getBusiness(businessId)?.name ?? businessId,
    source: s(r.source) as AppointmentSource,
    scheduledAt: r.scheduled_at ? s(r.scheduled_at) : null,
    status: s(r.status) as AppointmentStatus,
    notes,
    createdAt: s(r.created_at),
    company: s(r.company) || "（リード削除済み）",
    contactName: s(r.contact_name),
    phone: s(r.phone),
    email: s(r.email),
    method,
    location,
    leadUrl: `${appUrl()}/leads/${encodeURIComponent(s(r.lead_id))}`,
  };
}

export function getApptDetail(id: string): ApptDetail | null {
  const r = autoDb().prepare(`${DETAIL_SELECT} WHERE a.id=?`).get(id) as Row | undefined;
  return r ? toDetail(r) : null;
}

/** JST の壁時計で並べるための式（scheduled_at が無ければ登録日時） */
const WHEN_SQL = "COALESCE(NULLIF(a.scheduled_at,''), replace(substr(datetime(a.created_at,'+9 hours'),1,16),' ','T'))";

export interface ExportQuery {
  from?: string; // YYYY-MM-DD（JST・含む）
  to?: string; // YYYY-MM-DD（JST・含む）
  businessId?: string;
  limit?: number;
}

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`));

/** 書き出し用。日時（未定なら登録日時）で from〜to を絞り込み、古い順。SQL側で絞る（全件を読まない）。 */
export function listForExport(q: ExportQuery = {}): ApptDetail[] {
  const where: string[] = [];
  const args: string[] = [];
  if (isDate(q.from)) (where.push(`${WHEN_SQL}>=?`), args.push(q.from));
  if (isDate(q.to)) (where.push(`${WHEN_SQL}<?`), args.push(jstDate(Date.parse(`${q.to}T00:00:00Z`) - JST + DAY)));
  if (q.businessId) (where.push("a.business_id=?"), args.push(q.businessId));
  const limit = Math.max(1, Math.min(50_000, Math.floor(q.limit ?? 20_000)));
  const sql = `${DETAIL_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${WHEN_SQL} ASC, a.created_at ASC LIMIT ${limit}`;
  return (autoDb().prepare(sql).all(...args) as Row[]).map(toDetail);
}

/* ------------------------------- 書き出し ------------------------------- */

export const EXPORT_COLUMNS = ["日時", "事業", "会社名", "担当者", "電話", "メール", "方法", "経路", "状態", "メモ", "登録日時", "リードURL"] as const;

export function exportRow(a: ApptDetail): string[] {
  const created = Date.parse(a.createdAt);
  return [
    a.scheduledAt ? apptText(a.scheduledAt) : "未定",
    a.businessName,
    a.company,
    a.contactName,
    a.phone,
    a.email,
    a.method,
    SOURCE_LABEL[a.source] ?? a.source,
    STATUS_LABEL[a.status] ?? a.status,
    a.notes,
    Number.isFinite(created) ? jstText(created) : a.createdAt,
    a.leadUrl,
  ];
}

/** CSV の1セル。Excel の数式扱い（= + - @ で始まる）を防ぐ */
function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** BOM 付き UTF-8 の CSV（Excel でそのまま開ける・改行 CRLF） */
export function appointmentsCsv(rows: ApptDetail[]): string {
  const lines = [EXPORT_COLUMNS.map(csvCell).join(","), ...rows.map((a) => exportRow(a).map(csvCell).join(","))];
  return "﻿" + lines.join("\r\n") + "\r\n";
}

/** .xlsx（exceljs）。見出し太字・先頭行固定・オートフィルタ。 */
export async function appointmentsXlsx(rows: ApptDetail[]): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "営業オートパイロット";
  wb.created = new Date();
  const ws = wb.addWorksheet("アポ一覧", { views: [{ state: "frozen", ySplit: 1 }] });
  const widths = [18, 18, 28, 14, 16, 26, 10, 12, 14, 40, 18, 40];
  ws.columns = EXPORT_COLUMNS.map((h, i) => ({ header: h, key: `c${i}`, width: widths[i] }));
  ws.getRow(1).font = { bold: true };
  for (const a of rows) ws.addRow(exportRow(a));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: EXPORT_COLUMNS.length } };
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

/* ------------------------------- トークン ------------------------------- */

const TOKEN_KEY = "calendar_feed_token";

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 購読URLのトークン（無ければ作る） */
export function calendarToken(): string {
  const d = db();
  const r = d.prepare("SELECT value FROM auto_settings WHERE key=?").get(TOKEN_KEY) as Row | undefined;
  if (r && s(r.value).length >= 32) return s(r.value);
  const t = newToken();
  d.prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(TOKEN_KEY, t);
  return s((d.prepare("SELECT value FROM auto_settings WHERE key=?").get(TOKEN_KEY) as Row).value);
}

/** 再発行（古いURLは即無効） */
export function regenerateCalendarToken(): string {
  const t = newToken();
  db().prepare("INSERT INTO auto_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(TOKEN_KEY, t);
  return t;
}

/** URLのトークンが正しいか（".ics" 付きでも可・時間一定の比較） */
export function checkCalendarToken(raw: string | null | undefined): boolean {
  const given = s(raw).replace(/\.ics$/i, "");
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(given)) return false;
  const want = calendarToken();
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

/** 購読URL（https / webcal） */
export function feedUrls(businessId?: string): { https: string; webcal: string } {
  const q = businessId ? `?biz=${encodeURIComponent(businessId)}` : "";
  const https = `${appUrl()}/api/calendar/${calendarToken()}.ics${q}`;
  return { https, webcal: https.replace(/^https?:\/\//, "webcal://") };
}

/* ------------------------------- 変更の痕跡 ------------------------------- */

const sigOf = (a: ApptDetail) =>
  createHash("sha1")
    .update([a.status, a.scheduledAt ?? "", a.notes, a.company, a.contactName, a.phone, a.email, a.businessId].join("\u0001"))
    .digest("hex");

interface SyncInfo {
  seq: number;
  modifiedAt: string;
}

/**
 * 明細ごとに SEQUENCE / LAST-MODIFIED を決める。内容が前回と違えば seq+1・modified=now。
 * 初めて見るアポは seq=0・modified=登録日時（キャンセル済みなら now＝取消を見つけた時）。
 */
export function stampAppointments(rows: ApptDetail[], now = new Date()): Map<string, SyncInfo> {
  const out = new Map<string, SyncInfo>();
  if (!rows.length) return out;
  const d = db();
  const known = new Map<string, { sig: string; seq: number; modifiedAt: string }>();
  for (let i = 0; i < rows.length; i += 500) {
    const ids = rows.slice(i, i + 500).map((r) => r.id);
    const rs = d.prepare(`SELECT appointment_id, sig, seq, modified_at FROM appointment_sync WHERE appointment_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as Row[];
    for (const r of rs) known.set(s(r.appointment_id), { sig: s(r.sig), seq: Number(r.seq) || 0, modifiedAt: s(r.modified_at) });
  }
  const nowIso = now.toISOString();
  const upsert = d.prepare(
    "INSERT INTO appointment_sync (appointment_id, sig, seq, modified_at) VALUES (?,?,?,?) ON CONFLICT(appointment_id) DO UPDATE SET sig=excluded.sig, seq=excluded.seq, modified_at=excluded.modified_at",
  );
  let began = false;
  try {
    for (const a of rows) {
      const sig = sigOf(a);
      const k = known.get(a.id);
      if (k && k.sig === sig) {
        out.set(a.id, { seq: k.seq, modifiedAt: k.modifiedAt });
        continue;
      }
      const info: SyncInfo = k
        ? { seq: k.seq + 1, modifiedAt: nowIso }
        : { seq: 0, modifiedAt: a.status === "canceled" ? nowIso : Number.isFinite(Date.parse(a.createdAt)) ? a.createdAt : nowIso };
      if (!began && !d.isTransaction) {
        d.exec("BEGIN");
        began = true;
      }
      upsert.run(a.id, sig, info.seq, info.modifiedAt);
      out.set(a.id, info);
    }
    if (began) d.exec("COMMIT");
  } catch (e) {
    if (began)
      try {
        d.exec("ROLLBACK");
      } catch {}
    throw e;
  }
  return out;
}

/** 1件の変更を記録（通知の hook から呼ぶ。失敗しても投げない） */
export function touchAppointment(id: string, now = new Date()): void {
  try {
    const a = getApptDetail(id);
    if (a) stampAppointments([a], now);
  } catch {
    /* 痕跡は購読フィードの都合だけなので無視してよい */
  }
}

/* ------------------------------- ICS ------------------------------- */

/** RFC 5545 の TEXT 値のエスケープ（\ ; , 改行） */
export function icsEscape(v: string): string {
  return s(v)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/** 75オクテットで折り返す（UTF-8 の文字を途中で切らない。続きの行は空白1つで始まる） */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let cur = "";
  let curBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (curBytes + b > limit) {
      parts.push(cur);
      cur = "";
      curBytes = 0;
      limit = 74; // 先頭の空白1オクテットぶん
    }
    cur += ch;
    curBytes += b;
  }
  if (cur) parts.push(cur);
  return parts.join("\r\n ");
}

const icsUtc = (epoch: number) => new Date(epoch).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsLocal = (epoch: number) => {
  const j = new Date(epoch + JST);
  return `${j.getUTCFullYear()}${pad(j.getUTCMonth() + 1)}${pad(j.getUTCDate())}T${pad(j.getUTCHours())}${pad(j.getUTCMinutes())}${pad(j.getUTCSeconds())}`;
};

const UID_DOMAIN = "automation-sales";

export interface FeedOptions {
  businessId?: string;
  now?: Date;
  pastDays?: number;
  futureDays?: number;
  canceledDays?: number;
}

/** 購読フィードに入れる明細（30日前〜90日後。キャンセルは取消から7日だけ STATUS:CANCELLED で残す） */
export function feedAppointments(opts: FeedOptions = {}): { rows: ApptDetail[]; sync: Map<string, SyncInfo> } {
  const now = opts.now ?? new Date();
  const from = jstDate(now.getTime() - (opts.pastDays ?? 30) * DAY);
  const to = jstDate(now.getTime() + ((opts.futureDays ?? 90) + 1) * DAY);
  const args: string[] = [from, to];
  let sql = `${DETAIL_SELECT} WHERE a.scheduled_at IS NOT NULL AND a.scheduled_at>=? AND a.scheduled_at<? AND a.status IN ('scheduled','done','no_show','canceled')`;
  if (opts.businessId) (sql += " AND a.business_id=?"), args.push(opts.businessId);
  sql += " ORDER BY a.scheduled_at ASC LIMIT 5000";
  const all = (autoDb().prepare(sql).all(...args) as Row[]).map(toDetail).filter((a) => parseApptTime(a.scheduledAt));
  const sync = stampAppointments(all, now);
  const cutoff = now.getTime() - (opts.canceledDays ?? 7) * DAY;
  const rows = all.filter((a) => a.status !== "canceled" || Date.parse(sync.get(a.id)?.modifiedAt ?? "") >= cutoff);
  return { rows, sync };
}

export function eventSummary(a: Pick<ApptDetail, "company" | "businessName">): string {
  return `【アポ】${a.company}（${a.businessName}）`;
}

export function eventDescription(a: ApptDetail): string {
  return [
    `状態: ${STATUS_LABEL[a.status] ?? a.status}`,
    a.contactName && `担当者: ${a.contactName}`,
    a.phone && `電話: ${a.phone}`,
    a.email && `メール: ${a.email}`,
    a.method && `方法: ${a.method}`,
    `経路: ${SOURCE_LABEL[a.source] ?? a.source}`,
    a.notes && `メモ: ${a.notes}`,
    `リード: ${a.leadUrl}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** ICS（text/calendar）を作る。改行は CRLF。 */
export function buildIcs(rows: ApptDetail[], sync: Map<string, SyncInfo>, opts: { name?: string; now?: Date } = {}): string {
  const now = opts.now ?? new Date();
  const stamp = icsUtc(now.getTime());
  const dur = durationMin() * 60_000;
  const L: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//automation-sales//appointments//JA",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(opts.name ?? "営業アポ")}`,
    "X-WR-TIMEZONE:Asia/Tokyo",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    "BEGIN:VTIMEZONE",
    "TZID:Asia/Tokyo",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0900",
    "TZOFFSETTO:+0900",
    "TZNAME:JST",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  for (const a of rows) {
    const t = parseApptTime(a.scheduledAt);
    if (!t) continue;
    const info = sync.get(a.id) ?? { seq: 0, modifiedAt: a.createdAt };
    const mod = Date.parse(info.modifiedAt);
    L.push("BEGIN:VEVENT", `UID:appt-${a.id}@${UID_DOMAIN}`, `DTSTAMP:${stamp}`);
    if (t.kind === "time") {
      L.push(`DTSTART;TZID=Asia/Tokyo:${icsLocal(t.epoch)}`, `DTEND;TZID=Asia/Tokyo:${icsLocal(t.epoch + dur)}`);
    } else {
      const next = new Date(Date.parse(`${t.date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
      L.push(`DTSTART;VALUE=DATE:${t.date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${next.replace(/-/g, "")}`);
    }
    L.push(`SUMMARY:${icsEscape(eventSummary(a))}`, `DESCRIPTION:${icsEscape(eventDescription(a))}`);
    if (a.location) L.push(`LOCATION:${icsEscape(a.location)}`);
    L.push(`URL:${a.leadUrl}`);
    L.push(`STATUS:${a.status === "canceled" ? "CANCELLED" : "CONFIRMED"}`);
    L.push(`SEQUENCE:${info.seq}`);
    if (Number.isFinite(mod)) L.push(`LAST-MODIFIED:${icsUtc(mod)}`);
    const created = Date.parse(a.createdAt);
    if (Number.isFinite(created)) L.push(`CREATED:${icsUtc(created)}`);
    L.push(`CATEGORIES:${icsEscape(a.businessName)}`, "TRANSP:OPAQUE", "END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(foldLine).join("\r\n") + "\r\n";
}

/** フィード全体（route から呼ぶ） */
export function calendarFeed(opts: FeedOptions = {}): string {
  const now = opts.now ?? new Date();
  const { rows, sync } = feedAppointments({ ...opts, now });
  const biz = opts.businessId ? getBusiness(opts.businessId) : null;
  return buildIcs(rows, sync, { now, name: biz ? `営業アポ（${biz.name}）` : "営業アポ" });
}
