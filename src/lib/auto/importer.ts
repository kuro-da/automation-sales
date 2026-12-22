/**
 * リスト一括取り込み（CSV / TSV / .xlsx）。
 *   1) parseFile        … 文字コード判定（UTF-8 / BOM / Shift_JIS）と表の読み取り
 *   2) stageUpload      … 読み取った表をサーバー側に一時保存（import_staging）。ブラウザには持たせない
 *   3) analyzeImport    … 列の割り当て → 正規化・検証 → 重複判定（ファイル内・既存リード）
 *   4) commitImport     … 1トランザクションで createLead、import_jobs に記録、meta.importJob で印付け
 *   5) undoImport       … 未接触（送信済み・アポ等なし）のリードだけ削除
 * meta.verified は "no"（調査AIが裏取りしてから送る）か "yes"（信頼できるリスト）。
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import { createLead, listLeads, runTick } from "../crm";
import { getBusiness } from "../businesses";
import { companyDomain, isAggregator, normalizeCompany, normalizeUrl } from "./web";

export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 20_000;
const STAGE_TTL_MS = 3 * 86_400_000;

/* ------------------------------- 列の種類 ------------------------------- */

export type FieldKey =
  | "company"
  | "contactName"
  | "department"
  | "title"
  | "email"
  | "phone"
  | "website"
  | "contactForm"
  | "address"
  | "prefecture"
  | "city"
  | "type"
  | "notes"
  | "lineId";

export const FIELDS: { key: FieldKey; label: string }[] = [
  { key: "company", label: "会社名" },
  { key: "contactName", label: "担当者名" },
  { key: "department", label: "部署" },
  { key: "title", label: "役職" },
  { key: "email", label: "メール" },
  { key: "phone", label: "電話" },
  { key: "website", label: "Webサイト" },
  { key: "contactForm", label: "問い合わせフォーム" },
  { key: "address", label: "住所" },
  { key: "prefecture", label: "都道府県" },
  { key: "city", label: "市区町村" },
  { key: "type", label: "業種" },
  { key: "notes", label: "備考" },
  { key: "lineId", label: "LINE" },
];

/** 見出しの同義語（NFKC・小文字・空白/記号除去後に比較）。先にあるものほど優先。 */
const SYNONYMS: [FieldKey, string[]][] = [
  ["contactForm", ["問い合わせフォーム", "問合せフォーム", "問合わせフォーム", "お問い合わせフォーム", "お問合せフォーム", "フォーム", "フォームurl", "問い合わせurl", "問合せurl", "contactform", "inquiryform", "form", "formurl"]],
  ["email", ["メール", "メールアドレス", "eメール", "email", "mail", "mailaddress", "emailaddress", "e-mail", "電子メール"]],
  ["phone", ["電話", "電話番号", "tel", "telephone", "phone", "phonenumber", "代表電話", "代表番号", "携帯", "携帯電話", "連絡先電話番号"]],
  ["website", ["url", "hp", "ホームページ", "webサイト", "ウェブサイト", "サイト", "サイトurl", "website", "web", "homepage", "公式サイト", "hpurl", "ホームページurl", "企業url", "会社url"]],
  ["company", ["会社名", "企業名", "法人名", "店舗名", "店名", "屋号", "社名", "事業者名", "施設名", "団体名", "company", "companyname", "corporation", "organization", "法人", "会社", "企業", "名称", "店舗"]],
  ["contactName", ["担当者", "担当者名", "氏名", "名前", "お名前", "代表者", "代表者名", "contact", "contactname", "name", "fullname", "担当"]],
  ["department", ["部署", "部署名", "部門", "所属", "department", "dept"]],
  ["title", ["役職", "役職名", "肩書", "肩書き", "title", "position", "jobtitle"]],
  ["prefecture", ["都道府県", "県", "都道府県名", "prefecture", "pref", "state"]],
  ["city", ["市区町村", "市町村", "市区郡", "city", "市区町村名"]],
  ["address", ["住所", "所在地", "本社所在地", "所在地住所", "address", "addr", "番地"]],
  ["type", ["業種", "業態", "業界", "業種名", "カテゴリ", "カテゴリー", "industry", "category", "type", "ジャンル"]],
  ["notes", ["備考", "メモ", "notes", "note", "memo", "remarks", "コメント", "特記事項"]],
  ["lineId", ["line", "lineid", "lineアカウント", "line公式", "lineuserid"]],
];

const headKey = (h: string) =>
  h.normalize("NFKC").toLowerCase().replace(/[\s　_\-・:：()（）［］\[\]【】「」"'＊*※]/g, "");

/** 列番号 → 種類（割り当てなしは ""） */
export type Mapping = (FieldKey | "")[];

export function autoMap(headers: string[]): Mapping {
  const keys = headers.map(headKey);
  const out: Mapping = headers.map(() => "");
  const used = new Set<FieldKey>();
  // 1周目: 完全一致、2周目: 部分一致（「会社名（漢字）」「担当者メール」など）
  for (const exact of [true, false]) {
    for (const [field, syns] of SYNONYMS) {
      if (used.has(field)) continue;
      const idx = keys.findIndex(
        (k, i) =>
          !out[i] &&
          k &&
          syns.some((s) => {
            const sk = headKey(s);
            return exact ? k === sk : sk.length >= 2 && (k.includes(sk) || (k.length >= 3 && sk.includes(k)));
          }),
      );
      if (idx >= 0) {
        out[idx] = field;
        used.add(field);
      }
    }
  }
  return out;
}

/* ------------------------------- 読み取り ------------------------------- */

export interface ParsedTable {
  headers: string[];
  rows: string[][];
  encoding: string;
  format: "csv" | "tsv" | "xlsx";
}

export class ImportError extends Error {}

/** UTF-8（BOMあり/なし）→ 失敗したら Shift_JIS(CP932)。 */
export function decodeText(buf: Uint8Array): { text: string; encoding: string } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(buf.subarray(3)), encoding: "UTF-8 (BOM)" };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(buf.subarray(2)), encoding: "UTF-16LE" };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(buf.subarray(2)), encoding: "UTF-16BE" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("shift_jis").decode(buf), encoding: "Shift_JIS" };
  }
}

/** RFC 4180 準拠（ダブルクォート・"" エスケープ・セル内改行・CRLF）。 */
export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        q = false;
        i++;
        continue;
      }
      cell += c;
      i++;
      continue;
    }
    if (c === '"' && cell.trim() === "") {
      q = true;
      cell = "";
      i++;
    } else if (c === delim) {
      row.push(cell);
      cell = "";
      i++;
    } else if (c === "\r" || c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      if (rows.length > MAX_ROWS + 1) break;
    } else {
      cell += c;
      i++;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function detectDelimiter(text: string, filename: string): "," | "\t" | ";" {
  if (/\.tsv$/i.test(filename)) return "\t";
  const first = text.slice(0, 5000).split(/\r?\n/).find((l) => l.trim()) ?? "";
  const count = (ch: string) => first.split(ch).length - 1;
  const tabs = count("\t"),
    commas = count(","),
    semis = count(";");
  if (tabs > commas && tabs >= semis) return "\t";
  if (semis > commas && semis > tabs) return ";";
  return ",";
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
    if ("hyperlink" in o) {
      const t = cellText(o.text);
      return t || String(o.hyperlink ?? "").replace(/^mailto:/i, "");
    }
    if ("result" in o) return cellText(o.result);
    if ("text" in o) return cellText(o.text);
    if ("error" in o) return "";
    return "";
  }
  return String(v);
}

async function parseXlsx(buf: Uint8Array): Promise<string[][]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try {
    // exceljs の型は古い Buffer 前提
    await wb.xlsx.load(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) as unknown as ArrayBuffer);
  } catch {
    throw new ImportError("Excel ファイルを読み取れませんでした（.xlsx 形式で保存し直してください。古い .xls は非対応です）");
  }
  const ws = wb.worksheets.find((w) => w.state !== "hidden" && w.actualRowCount > 0) ?? wb.worksheets[0];
  if (!ws) return [];
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    if (rows.length > MAX_ROWS + 1) return;
    const vals = row.values as unknown[]; // 1 始まり
    const out: string[] = [];
    for (let c = 1; c < vals.length; c++) out.push(cellText(vals[c]));
    while (rows.length < rowNumber - 1) rows.push([]);
    rows.push(out);
  });
  return rows;
}

export async function parseFile(input: Uint8Array, filename: string): Promise<ParsedTable> {
  if (input.byteLength > MAX_BYTES) throw new ImportError("ファイルが大きすぎます（上限 10MB）");
  if (input.byteLength === 0) throw new ImportError("ファイルが空です");
  const isZip = input[0] === 0x50 && input[1] === 0x4b; // "PK"
  let raw: string[][];
  let encoding = "";
  let format: ParsedTable["format"];
  if (/\.xlsx$/i.test(filename) || isZip) {
    if (!isZip) throw new ImportError("Excel ファイルを読み取れませんでした（.xlsx 形式で保存し直してください）");
    raw = await parseXlsx(input);
    format = "xlsx";
    encoding = "xlsx";
  } else if (/\.xls$/i.test(filename)) {
    throw new ImportError("古い Excel 形式（.xls）は読み取れません。Excel で「.xlsx」か「CSV」で保存し直してください");
  } else {
    const d = decodeText(input);
    encoding = d.encoding;
    const delim = detectDelimiter(d.text, filename);
    format = delim === "\t" ? "tsv" : "csv";
    raw = parseDelimited(d.text, delim);
  }
  const clean = raw.map((r) => r.map((c) => c.replace(/\u0000/g, "")));
  const nonEmpty = (r: string[]) => r.some((c) => c.trim() !== "");
  const hIdx = clean.findIndex(nonEmpty);
  if (hIdx < 0) throw new ImportError("データが見つかりません");
  let headers = clean[hIdx].map((h) => h.normalize("NFKC").replace(/\s+/g, " ").trim());
  const rows = clean.slice(hIdx + 1).filter(nonEmpty);
  if (rows.length > MAX_ROWS) throw new ImportError(`行数が多すぎます（上限 ${MAX_ROWS.toLocaleString()} 行）。ファイルを分けて取り込んでください`);
  const width = Math.max(headers.length, ...rows.map((r) => r.length));
  headers = Array.from({ length: width }, (_, i) => headers[i] || `列${i + 1}`);
  return { headers, rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? "")), encoding, format };
}

/* ------------------------------- 正規化 ------------------------------- */

const clean = (s: string) =>
  (s ?? "")
    .normalize("NFKC")
    .replace(/[​-‍﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** 電話: 数字とハイフンだけ残す。+81 は 0 に。日本の番号として 10〜11 桁でなければ無効。 */
export function normalizePhone(raw: string): { value: string; valid: boolean } {
  let t = clean(raw)
    .replace(/[‐‑‒–—―ー−－~〜]/g, "-")
    .replace(/(内線|ext\.?|x)\s*\d+$/i, "")
    .replace(/^tel[:：]?\s*/i, "");
  if (!t) return { value: "", valid: true };
  t = t.replace(/^\+?\s*81[\s-]*\(?0?\)?/, "0");
  t = t.replace(/[()]/g, "-").replace(/\s+/g, "-").replace(/[^\d-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
  const d = t.replace(/\D/g, "");
  const valid = /^0\d{9,10}$/.test(d) && !/^0+$/.test(d.slice(1));
  return { value: t, valid };
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

/** メール: 複数書かれていたら最初の有効なもの。全角や mailto: を除去。 */
export function normalizeEmail(raw: string): { value: string; valid: boolean } {
  const t = clean(raw).replace(/^mailto:/i, "").replace(/[（(].*?[)）]/g, "");
  if (!t) return { value: "", valid: true };
  const parts = t.split(/[\s,;、／/]+/).filter(Boolean);
  for (const p of parts) {
    const e = p.replace(/^[<"']+|[>"'.]+$/g, "").toLowerCase();
    if (EMAIL_RE.test(e) && !e.includes("..")) return { value: e, valid: true };
  }
  return { value: t, valid: false };
}

/** URL: https:// を補い、ホスト名にドットがなければ無効。 */
export function normalizeWebUrl(raw: string): { value: string; valid: boolean } {
  const t = clean(raw).replace(/\s/g, "");
  if (!t) return { value: "", valid: true };
  const u = normalizeUrl(t);
  if (!u) return { value: t, valid: false };
  try {
    const h = new URL(u).hostname;
    if (!h.includes(".") || /^[.-]|[.-]$/.test(h)) return { value: t, valid: false };
  } catch {
    return { value: t, valid: false };
  }
  return { value: u, valid: true };
}

export const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

/** 住所から都道府県と市区町村を取り出す（〒・郵便番号は除去）。 */
export function splitAddress(raw: string): { prefecture: string; city: string; address: string } {
  const address = clean(raw).replace(/^〒?\s*\d{3}-?\d{4}\s*/, "");
  let rest = address;
  let prefecture = PREFECTURES.find((p) => rest.startsWith(p)) ?? "";
  if (prefecture) rest = rest.slice(prefecture.length);
  else {
    // 「東京」「大阪」など接尾辞なし
    const p = PREFECTURES.find((x) => x !== "北海道" && rest.startsWith(x.slice(0, -1)) && !/^[市区町村郡]/.test(rest.slice(x.length - 1)));
    if (p) {
      prefecture = p;
      rest = rest.slice(p.length - 1);
    }
  }
  const m =
    rest.match(/^(.{1,6}?市.{1,5}?区)/) || // 政令市の区
    rest.match(/^(.{1,6}?郡.{1,5}?[町村])/) ||
    rest.match(/^(.{1,7}?[市区町村])/);
  return { prefecture, city: m ? m[1] : "", address };
}

export function normalizePrefecture(raw: string): string {
  const t = clean(raw);
  if (!t) return "";
  return PREFECTURES.find((p) => p === t || p.slice(0, -1) === t || (p === "北海道" && t === "北海道")) ?? splitAddress(t).prefecture;
}

/* ------------------------------- 一時保存 ------------------------------- */

let ready = false;
function idb() {
  const d = getDb();
  if (!ready) {
    listLeads({ businessId: "__init__" }); // leads/outbox/activities を先に用意
    d.exec(`
      CREATE TABLE IF NOT EXISTS import_staging (
        id TEXT PRIMARY KEY, filename TEXT NOT NULL, encoding TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '',
        headers TEXT NOT NULL, rows TEXT NOT NULL, row_count INTEGER NOT NULL DEFAULT 0,
        job_id TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS import_jobs (
        id TEXT PRIMARY KEY, business_id TEXT NOT NULL, filename TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
        counts TEXT NOT NULL DEFAULT '{}', mapping TEXT NOT NULL DEFAULT '{}', options TEXT NOT NULL DEFAULT '{}',
        rejected TEXT NOT NULL DEFAULT '[]', undone_at TEXT, undo_result TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_import_jobs_created ON import_jobs(created_at);
    `);
    ready = true;
  }
  return d;
}

export interface Staged {
  id: string;
  filename: string;
  encoding: string;
  format: string;
  headers: string[];
  rows: string[][];
  jobId: string | null;
  createdAt: string;
}

export function stageUpload(table: ParsedTable, filename: string): string {
  const d = idb();
  const cutoff = new Date(Date.now() - STAGE_TTL_MS).toISOString();
  d.prepare("DELETE FROM import_staging WHERE created_at < ?").run(cutoff);
  const id = randomUUID();
  d.prepare(
    "INSERT INTO import_staging (id, filename, encoding, format, headers, rows, row_count, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(id, filename.slice(0, 200), table.encoding, table.format, JSON.stringify(table.headers), JSON.stringify(table.rows), table.rows.length, new Date().toISOString());
  return id;
}

export function getStaged(id: string): Staged | null {
  const r = idb().prepare("SELECT * FROM import_staging WHERE id=?").get(id) as Record<string, string | null> | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    filename: String(r.filename),
    encoding: String(r.encoding ?? ""),
    format: String(r.format ?? ""),
    headers: JSON.parse(String(r.headers)),
    rows: JSON.parse(String(r.rows)),
    jobId: r.job_id ? String(r.job_id) : null,
    createdAt: String(r.created_at),
  };
}

/* ------------------------------- 検証・重複 ------------------------------- */

export interface ImportOptions {
  businessId: string;
  mapping: Mapping;
  source?: string;
  /** "yes"=信頼できるリスト（調査を省略） / "no"=調査AIが裏取りしてから送信 */
  verified?: "yes" | "no";
  /** 電話・メール・URL・フォームのどれも無い行を取り込まない */
  skipNoContact?: boolean;
  /** 取り込み後すぐにシーケンス（下書き作成）を進める */
  autoStart?: boolean;
  /** autoStart の runTick をここでは実行しない（呼び出し側が startSequenceForJob を後で呼ぶ） */
  deferStart?: boolean;
}

export type RowStatus = "new" | "dup_existing" | "dup_file" | "invalid" | "no_contact";

export const STATUS_LABEL: Record<RowStatus, string> = {
  new: "新規",
  dup_existing: "重複（既存）",
  dup_file: "重複（ファイル内）",
  invalid: "不備",
  no_contact: "連絡先なし",
};

export interface RowResult {
  line: number; // 元ファイルの行番号（見出しの次 = 2）
  status: RowStatus;
  reasons: string[];
  warnings: string[];
  raw: string[];
  lead: {
    company: string;
    contactName: string;
    email: string;
    phone: string;
    lineId: string;
    notes: string;
    meta: Record<string, string>;
  };
}

export interface ImportCounts {
  total: number;
  new: number;
  dup_existing: number;
  dup_file: number;
  invalid: number;
  no_contact: number;
  warnings: number;
}

export interface Analysis {
  rows: RowResult[];
  counts: ImportCounts;
}

function pick(row: string[], mapping: Mapping, key: FieldKey): string {
  const vals: string[] = [];
  mapping.forEach((m, i) => {
    if (m === key && row[i] != null && clean(row[i])) vals.push(row[i]);
  });
  return key === "notes" ? vals.map(clean).join(" / ") : vals[0] ?? "";
}

function buildRow(raw: string[], mapping: Mapping, line: number): RowResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const meta: Record<string, string> = {};

  let company = clean(pick(raw, mapping, "company"));
  const contactName = clean(pick(raw, mapping, "contactName"));
  if (!company && contactName) company = contactName; // 個人・屋号なし

  const emailIn = pick(raw, mapping, "email");
  const phoneIn = pick(raw, mapping, "phone");
  const webIn = pick(raw, mapping, "website");
  const formIn = pick(raw, mapping, "contactForm");

  const email = normalizeEmail(emailIn);
  const phone = normalizePhone(phoneIn);
  const web = normalizeWebUrl(webIn);
  const form = normalizeWebUrl(formIn);

  let badContacts = 0;
  if (!email.valid) (badContacts++, warnings.push(`メール形式が不正: ${clean(emailIn)}`));
  if (!phone.valid) (badContacts++, warnings.push(`電話番号が不正: ${clean(phoneIn)}`));
  if (!web.valid) (badContacts++, warnings.push(`URLが不正: ${clean(webIn)}`));
  if (!form.valid) (badContacts++, warnings.push(`フォームURLが不正: ${clean(formIn)}`));

  const okEmail = email.valid ? email.value : "";
  const okPhone = phone.valid ? phone.value : "";
  const okWeb = web.valid ? web.value : "";
  const okForm = form.valid ? form.value : "";

  // 住所・都道府県・市区町村
  const addr = splitAddress(pick(raw, mapping, "address"));
  const pref = normalizePrefecture(pick(raw, mapping, "prefecture")) || addr.prefecture;
  const city = clean(pick(raw, mapping, "city")) || addr.city;
  if (addr.address) meta.address = addr.address;
  if (pref) meta.area = pref;
  if (city) meta.city = city;
  if (okWeb) meta.website = okWeb;
  if (okForm) meta.contactForm = okForm;
  const type = clean(pick(raw, mapping, "type"));
  if (type) meta.type = type;
  const dept = clean(pick(raw, mapping, "department"));
  if (dept) meta.department = dept;
  const title = clean(pick(raw, mapping, "title"));
  if (title) meta.title = title;

  const lineId = clean(pick(raw, mapping, "lineId"));
  const notes = clean(pick(raw, mapping, "notes"));

  let status: RowStatus = "new";
  const hasContact = !!(okEmail || okPhone || okWeb || okForm || lineId);
  if (!company) {
    status = "invalid";
    reasons.push("会社名（名前）が空");
  } else if (normalizeCompany(company).length === 0) {
    status = "invalid";
    reasons.push("会社名が法人格だけ");
  } else if (!hasContact && badContacts > 0) {
    status = "invalid";
    reasons.push("連絡先がすべて不正");
  }

  return {
    line,
    status,
    reasons,
    warnings,
    raw,
    lead: { company: company.slice(0, 200), contactName, email: okEmail, phone: okPhone, lineId, notes, meta },
  };
}

interface DupKeys {
  company: string;
  email: string;
  phone: string;
  domain: string;
}

function keysOf(company: string, email: string, phone: string, website: string): DupKeys {
  const digits = phone.replace(/\D/g, "");
  return {
    company: normalizeCompany(company),
    email: email.toLowerCase().trim(),
    phone: digits.length >= 10 ? digits : "",
    domain: website && !isAggregator(website) ? companyDomain(website) : "",
  };
}

const KEY_LABEL: Record<keyof DupKeys, string> = { company: "会社名", email: "メール", phone: "電話番号", domain: "サイトのドメイン" };

/** 割り当て→正規化→検証→重複判定。DBは読むだけ。 */
export function analyzeRows(rows: string[][], opts: Pick<ImportOptions, "businessId" | "mapping" | "skipNoContact">): Analysis {
  const existing = {
    company: new Map<string, string>(),
    email: new Map<string, string>(),
    phone: new Map<string, string>(),
    domain: new Map<string, string>(),
  };
  for (const l of listLeads({ businessId: opts.businessId })) {
    const k = keysOf(l.company, l.email, l.phone, String(l.meta.website ?? ""));
    for (const f of Object.keys(existing) as (keyof DupKeys)[]) if (k[f] && !existing[f].has(k[f])) existing[f].set(k[f], l.company);
  }
  const inFile = {
    company: new Map<string, number>(),
    email: new Map<string, number>(),
    phone: new Map<string, number>(),
    domain: new Map<string, number>(),
  };

  const out: RowResult[] = [];
  const counts: ImportCounts = { total: rows.length, new: 0, dup_existing: 0, dup_file: 0, invalid: 0, no_contact: 0, warnings: 0 };
  rows.forEach((raw, i) => {
    const r = buildRow(raw, opts.mapping, i + 2);
    if (r.status === "new") {
      const k = keysOf(r.lead.company, r.lead.email, r.lead.phone, r.lead.meta.website ?? "");
      const fields = Object.keys(existing) as (keyof DupKeys)[];
      const ex = fields.find((f) => k[f] && existing[f].has(k[f]));
      const fi = ex ? undefined : fields.find((f) => k[f] && inFile[f].has(k[f]));
      if (ex) {
        r.status = "dup_existing";
        r.reasons.push(`既存リード「${existing[ex].get(k[ex])}」と${KEY_LABEL[ex]}が一致`);
      } else if (fi) {
        r.status = "dup_file";
        r.reasons.push(`${inFile[fi].get(k[fi])}行目と${KEY_LABEL[fi]}が一致`);
      } else if (opts.skipNoContact && !(r.lead.email || r.lead.phone || r.lead.meta.website || r.lead.meta.contactForm)) {
        r.status = "no_contact";
        r.reasons.push("電話・メール・URL・フォームがどれも無い");
      } else {
        for (const f of fields) if (k[f] && !inFile[f].has(k[f])) inFile[f].set(k[f], r.line);
      }
    }
    counts[r.status]++;
    if (r.warnings.length) counts.warnings++;
    out.push(r);
  });
  return { rows: out, counts };
}

export function analyzeImport(stageId: string, opts: Pick<ImportOptions, "businessId" | "mapping" | "skipNoContact">): Analysis & { staged: Staged } {
  const staged = getStaged(stageId);
  if (!staged) throw new ImportError("アップロードしたファイルが見つかりません（期限切れの可能性）。もう一度アップロードしてください");
  if (!getBusiness(opts.businessId)) throw new ImportError("事業を選んでください");
  return { ...analyzeRows(staged.rows, opts), staged };
}

/* ------------------------------- CSV 出力 ------------------------------- */

const csvCell = (v: string) => (/[",\r\n]/.test(v) || /^[=+\-@]/.test(v) ? `"${(/^[=+\-@]/.test(v) ? "'" : "") + v.replace(/"/g, '""')}"` : v);

/** 取り込まなかった行と理由（Excel で開けるよう BOM 付き UTF-8・CRLF） */
export function rejectedCsv(headers: string[], rows: { line: number; status: RowStatus; reasons: string[]; warnings?: string[]; raw: string[] }[]): string {
  const head = ["行", "判定", "理由", ...headers];
  const body = rows.map((r) => [String(r.line), STATUS_LABEL[r.status], [...r.reasons, ...(r.warnings ?? [])].join(" / "), ...r.raw]);
  return "﻿" + [head, ...body].map((r) => r.map((c) => csvCell(c ?? "")).join(",")).join("\r\n") + "\r\n";
}

/* ------------------------------- 取り込み ------------------------------- */

export interface ImportJob {
  id: string;
  businessId: string;
  filename: string;
  source: string;
  counts: ImportCounts & { imported: number; drafts?: number };
  mapping: Record<string, string>;
  options: { verified: string; skipNoContact: boolean; autoStart: boolean };
  undoneAt: string | null;
  undoResult: { deleted: number; kept: number; keptReasons: string[] } | null;
  createdAt: string;
}

function toJob(r: Record<string, unknown>): ImportJob {
  const j = <T>(v: unknown, d: T): T => {
    try {
      return v ? (JSON.parse(String(v)) as T) : d;
    } catch {
      return d;
    }
  };
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    filename: String(r.filename),
    source: String(r.source ?? ""),
    counts: j(r.counts, { total: 0, new: 0, dup_existing: 0, dup_file: 0, invalid: 0, no_contact: 0, warnings: 0, imported: 0 }),
    mapping: j(r.mapping, {}),
    options: j(r.options, { verified: "no", skipNoContact: false, autoStart: false }),
    undoneAt: r.undone_at ? String(r.undone_at) : null,
    undoResult: j(r.undo_result, null),
    createdAt: String(r.created_at),
  };
}

export function getImportJob(id: string): ImportJob | null {
  const r = idb().prepare("SELECT * FROM import_jobs WHERE id=?").get(id) as Record<string, unknown> | undefined;
  return r ? toJob(r) : null;
}

export function listImportJobs(limit = 30): ImportJob[] {
  return (idb().prepare("SELECT * FROM import_jobs ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(toJob);
}

export function jobRejectedCsv(id: string): { filename: string; csv: string } | null {
  const r = idb().prepare("SELECT filename, rejected FROM import_jobs WHERE id=?").get(id) as { filename: string; rejected: string } | undefined;
  if (!r) return null;
  const data = JSON.parse(r.rejected || "{}") as { headers?: string[]; rows?: RowResult[] };
  return { filename: r.filename, csv: rejectedCsv(data.headers ?? [], data.rows ?? []) };
}

export function mappingRecord(headers: string[], mapping: Mapping): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((h, i) => {
    if (mapping[i]) out[h] = mapping[i] as string;
  });
  return out;
}

/**
 * 新規行だけを1トランザクションで登録する。同じアップロードを2回確定しても二重登録しない。
 */
export function commitImport(stageId: string, opts: ImportOptions): ImportJob {
  const d = idb();
  const staged0 = getStaged(stageId);
  if (staged0?.jobId) {
    const prev = getImportJob(staged0.jobId);
    if (prev) return prev;
  }
  if (!opts.mapping.includes("company") && !opts.mapping.includes("contactName")) throw new ImportError("「会社名」の列を割り当ててください");
  const verified = opts.verified === "yes" ? "yes" : "no";
  const jobId = randomUUID();
  const now = new Date().toISOString();

  let analysis: Analysis & { staged: Staged };
  let imported = 0;
  d.exec("BEGIN IMMEDIATE");
  try {
    analysis = analyzeImport(stageId, opts); // トランザクション内で再判定（同時取り込みの重複を防ぐ）
    const source = (opts.source ?? "").trim().slice(0, 100) || `一括取り込み（${analysis.staged.filename}）`;
    for (const r of analysis.rows) {
      if (r.status !== "new") continue;
      createLead({
        businessId: opts.businessId,
        company: r.lead.company,
        contactName: r.lead.contactName,
        email: r.lead.email,
        phone: r.lead.phone,
        lineId: r.lead.lineId,
        source,
        notes: r.lead.notes,
        meta: { ...r.lead.meta, verified, importJob: jobId, importRow: r.line },
        at: now,
      });
      imported++;
    }
    const rejected = analysis.rows.filter((r) => r.status !== "new" || r.warnings.length);
    d.prepare(
      `INSERT INTO import_jobs (id, business_id, filename, source, counts, mapping, options, rejected, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      jobId,
      opts.businessId,
      analysis.staged.filename,
      source,
      JSON.stringify({ ...analysis.counts, imported }),
      JSON.stringify(mappingRecord(analysis.staged.headers, opts.mapping)),
      JSON.stringify({ verified, skipNoContact: !!opts.skipNoContact, autoStart: !!opts.autoStart }),
      JSON.stringify({ headers: analysis.staged.headers, rows: rejected.map(({ line, status, reasons, warnings, raw }) => ({ line, status, reasons, warnings, raw })) }),
      now,
    );
    d.prepare("UPDATE import_staging SET job_id=?, rows='[]' WHERE id=?").run(jobId, stageId);
    d.exec("COMMIT");
  } catch (e) {
    try {
      d.exec("ROLLBACK");
    } catch {}
    throw e;
  }

  if (opts.autoStart && imported > 0 && !opts.deferStart) startSequenceForJob(jobId);
  return getImportJob(jobId)!;
}

/** シーケンスを進めて（runTick）作成した下書き数を記録する。大量取り込みでは画面の応答後に呼ぶ。 */
export function startSequenceForJob(jobId: string): number {
  const job = getImportJob(jobId);
  if (!job || job.undoneAt) return 0;
  const t = runTick(new Date(), { importJob: jobId });
  idb().prepare("UPDATE import_jobs SET counts=? WHERE id=?").run(JSON.stringify({ ...job.counts, drafts: t.created }), jobId);
  return t.created;
}

/* ------------------------------- 取り消し ------------------------------- */

/** テーブルが無ければ空（そのテーブルを使う機能がまだ一度も動いていない） */
function tryAll(sql: string): Record<string, unknown>[] {
  try {
    return getDb().prepare(sql).all() as Record<string, unknown>[];
  } catch {
    return [];
  }
}

function tryExec(sql: string) {
  try {
    getDb().exec(sql);
  } catch {}
}

/**
 * 送信済み・アポ・架電記録・返信・フォーム送信・LINE連携のあるリードは残し、それ以外を削除する。
 * 数千件でも速いよう、一時テーブルに対象を入れて集合で判定・削除する（行ごとの全表走査をしない）。
 */
export function undoImport(jobId: string): { deleted: number; kept: number; keptReasons: string[] } {
  const d = idb();
  const job = getImportJob(jobId);
  if (!job) throw new ImportError("取り込み記録が見つかりません");
  if (job.undoneAt && job.undoResult) return job.undoResult;
  d.exec("BEGIN IMMEDIATE");
  try {
    d.exec("DROP TABLE IF EXISTS temp.import_undo; CREATE TEMP TABLE import_undo (id TEXT PRIMARY KEY, company TEXT, why TEXT NOT NULL DEFAULT '')");
    d.prepare("INSERT INTO temp.import_undo (id, company) SELECT id, company FROM leads WHERE json_extract(meta, '$.importJob') = ?").run(jobId);
    const checks: [string, string, string][] = [
      ["送信済み", "outbox", "status='sent'"],
      ["アポあり", "appointments", "1=1"],
      ["架電記録あり", "call_logs", "1=1"],
      ["返信あり", "inbound_messages", "1=1"],
      ["フォーム送信済み", "form_submissions", "clicked=1"],
      ["LINE連携済み", "line_users", "1=1"],
    ];
    const addWhy = d.prepare("UPDATE temp.import_undo SET why = CASE WHEN why='' THEN ? ELSE why || '・' || ? END WHERE id=?");
    for (const [label, table, cond] of checks) {
      for (const r of tryAll(`SELECT DISTINCT lead_id AS id FROM ${table} WHERE ${cond} AND lead_id IN (SELECT id FROM temp.import_undo)`)) {
        addWhy.run(label, label, String(r.id));
      }
    }
    const kept = d.prepare("SELECT company, why FROM temp.import_undo WHERE why!='' ORDER BY company").all() as { company: string; why: string }[];
    const del = "(SELECT id FROM temp.import_undo WHERE why='')";
    const delOutbox = `(SELECT id FROM outbox WHERE lead_id IN ${del})`;
    for (const t of ["outbox_reviews", "wr_personalized", "wr_review_hash", "sender_dryrun"]) tryExec(`DELETE FROM ${t} WHERE outbox_id IN ${delOutbox}`);
    for (const t of ["outbox", "activities", "call_scripts", "line_link_codes", "mail_lead_box", "form_submissions"]) tryExec(`DELETE FROM ${t} WHERE lead_id IN ${del}`);
    const deleted = Number(d.prepare(`DELETE FROM leads WHERE id IN ${del}`).run().changes);
    d.exec("DROP TABLE IF EXISTS temp.import_undo");
    const result = { deleted, kept: kept.length, keptReasons: kept.map((k) => `${k.company}（${k.why}）`) };
    d.prepare("UPDATE import_jobs SET undone_at=?, undo_result=? WHERE id=?").run(new Date().toISOString(), JSON.stringify(result), jobId);
    d.exec("COMMIT");
    return result;
  } catch (e) {
    try {
      d.exec("ROLLBACK");
    } catch {}
    throw e;
  }
}
