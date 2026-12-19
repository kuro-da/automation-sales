/**
 * ライター／レビュアー／送信 の共通ヘルパー（このファイルは writer・reviewer・sender 専用）。
 * - 文面ハッシュ（レビュー後に文面が変わったかの判定）
 * - ライター処理済みマーカー、レビュー時ハッシュの保存（wr_ で始まる自前テーブル）
 * - 決定論チェック（AIなしでも必ず動く安全確認）
 */
import { createHash } from "node:crypto";
import { autoDb } from "./store";
import { getBusiness, type Business } from "../businesses";
import type { Lead, OutboxItem } from "../crm";

/* ------------------------------- tables ------------------------------- */

let ready = false;
export function wrDb() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS wr_personalized (
        outbox_id TEXT PRIMARY KEY, mode TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wr_review_hash (
        outbox_id TEXT PRIMARY KEY, hash TEXT NOT NULL
      );
    `);
    ready = true;
  }
  return d;
}

/** ai=AIで清書済み / template=テンプレのまま確定 / error=AI失敗でテンプレのまま / skipped=対象外 */
export type PersonalizeMode = "ai" | "template" | "error" | "skipped";

export function getPersonalized(outboxId: string): { mode: PersonalizeMode; note: string; at: string } | null {
  const r = wrDb().prepare("SELECT mode, note, at FROM wr_personalized WHERE outbox_id=?").get(outboxId) as
    | { mode: string; note: string; at: string }
    | undefined;
  return r ? { mode: r.mode as PersonalizeMode, note: r.note, at: r.at } : null;
}

export function markPersonalized(outboxId: string, mode: PersonalizeMode, note = "") {
  wrDb()
    .prepare(
      "INSERT INTO wr_personalized (outbox_id, mode, note, at) VALUES (?,?,?,?) ON CONFLICT(outbox_id) DO UPDATE SET mode=excluded.mode, note=excluded.note, at=excluded.at",
    )
    .run(outboxId, mode, note.slice(0, 500), new Date().toISOString());
}

export function textHash(subject: string, body: string): string {
  return createHash("sha1").update(`${subject}\n\u0000\n${body}`).digest("hex");
}

export function saveReviewHash(outboxId: string, hash: string) {
  wrDb()
    .prepare("INSERT INTO wr_review_hash (outbox_id, hash) VALUES (?,?) ON CONFLICT(outbox_id) DO UPDATE SET hash=excluded.hash")
    .run(outboxId, hash);
}

export function getReviewHash(outboxId: string): string | null {
  const r = wrDb().prepare("SELECT hash FROM wr_review_hash WHERE outbox_id=?").get(outboxId) as { hash: string } | undefined;
  return r?.hash ?? null;
}

/** 文面を書き換えたら古いレビューは無効にする */
export function clearReview(outboxId: string) {
  const d = wrDb();
  d.prepare("DELETE FROM outbox_reviews WHERE outbox_id=?").run(outboxId);
  d.prepare("DELETE FROM wr_review_hash WHERE outbox_id=?").run(outboxId);
}

/* ------------------------------- context ------------------------------- */

export function offerOf(item: OutboxItem): Business | undefined {
  return item.offerBusinessId ? getBusiness(item.offerBusinessId) : undefined;
}

/** リード調査（別AIが付けた meta）のうち文面に使ってよい項目 */
export function leadResearch(lead: Lead): Record<string, string> {
  const pick = ["hook", "evidence", "type", "area", "city", "brand", "website", "contactRoute"];
  const out: Record<string, string> = {};
  for (const k of pick) {
    const v = lead.meta[k];
    if (v !== undefined && v !== null && String(v).trim()) out[k] = String(v).trim().slice(0, 600);
  }
  return out;
}

/** 「未確認」とされている営業元・商品の項目名（例: 最低ロット・卸価格） */
export function unverifiedLabels(...bs: (Business | undefined)[]): string[] {
  const labels: string[] = [];
  for (const b of bs) {
    if (!b?.info) continue;
    for (const [k, v] of [...b.info.company, ...b.info.product]) if (v.includes("未確認")) labels.push(k);
  }
  return [...new Set(labels)];
}

/** 文面に出てよい数字の出どころ（事業定義・リード情報） */
function sourceText(lead: Lead, ...bs: (Business | undefined)[]): string {
  const parts: string[] = [lead.company, lead.contactName, JSON.stringify(leadResearch(lead))];
  for (const b of bs) {
    if (!b) continue;
    parts.push(b.name, b.short, b.audience, b.offering, b.hook, b.hookPitch, b.cta, b.proof, b.sender, ...b.guardrails);
    if (b.info) for (const [k, v] of [...b.info.company, ...b.info.product]) if (!v.includes("未確認")) parts.push(k, v);
  }
  return parts.join("\n");
}

const toHalf = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
/** 日付・曜日・時刻の表現は候補日の提示なので数字チェックから外す */
const stripDates = (s: string) =>
  toHalf(s)
    .replace(/^[ \t　]*\d{1,2}[.．)）][ \t　]*/gm, "") // 番号付きの候補（1. 2. 3.）
    .replace(/\d{4}年/g, "")
    .replace(/\d{1,2}月\d{1,2}日/g, "")
    .replace(/\d{1,2}\/\d{1,2}/g, "")
    .replace(/\d{1,2}[:：]\d{2}/g, "")
    .replace(/\d{1,2}時(\d{1,2}分)?/g, "");

function numbers(s: string): string[] {
  return stripDates(s.replace(/https?:\/\/\S+/g, " ").replace(/コード\s*[A-Z0-9]{6}/g, " ")).replace(/(\d)[,，](?=\d{3})/g, "$1").match(/\d+/g) ?? [];
}

/* --------------------------- deterministic checks --------------------------- */

export const PLACEHOLDER_RE = /○○|〇〇|●●|××|ＸＸ|XXX|（未設定）|\(未設定\)|【要入力】|\{\{|\}\}|\[会社名\]|\[氏名\]|＜.*?入力.*?＞/;
const GUARANTEE_RE = /必ず|絶対|保証|確実に|間違いなく|100%|１００％|100％/;

export const LIMITS = {
  email: { subjectMax: 60, bodyMin: 80, bodyMax: 1500 },
  line: { bodyMin: 20, bodyMax: 400 },
};

export interface CheckResult {
  block: string[]; // 送ってはいけない（承認不可）
  fix: string[]; // 直せば送れる
}

/** guardrails が「保証・断定」を禁じているか */
export function forbidsGuarantee(...bs: (Business | undefined)[]): boolean {
  return bs.some((b) => b?.guardrails.some((g) => /保証|断定/.test(g)));
}

/** guardrails が「実在・連絡先の確認後に連絡」を求めているか */
function requiresVerified(b: Business): boolean {
  return b.guardrails.some((g) => /実在/.test(g));
}

/** リードと事業の状態だけで決まるチェック（文面を問わない） */
export function checkLead(item: OutboxItem, lead: Lead | null, business: Business | undefined): CheckResult {
  const block: string[] = [];
  const fix: string[] = [];
  if (!lead) return { block: ["リードが見つかりません"], fix };
  if (!business) block.push("事業定義が見つかりません");
  else if (business.draft) block.push("事業内容が未設定のワールドです（businesses.ts で商材・訴求を設定）");
  if (lead.unsubscribed) block.push("配信停止のリードです");
  if (lead.meta.verified === "invalid") block.push("リードが無効（実在しない・連絡先違い）と判定されています");
  if (item.channel === "email" && !lead.email.trim()) block.push("メールアドレスが未登録です");
  if (item.channel === "email" && lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email.trim())) block.push("メールアドレスの形式が不正です");
  if (item.channel === "form") {
    if (!String(lead.meta.contactForm ?? "").trim()) block.push("問い合わせフォームのURLが未登録です");
    if (lead.meta.formBlocked) block.push(`フォーム送信できません（${lead.meta.formBlocked}）`);
  }
  if (item.channel === "line" && !lead.lineId.trim()) fix.push("LINE ID が未登録です（手動送信先を確認）");
  // 調査（カテネコ）が済んでいない候補は、事業を問わず自動では通さない
  if (lead.meta.verified === "no") fix.push("公式確認前のリードです（調査完了後に再レビュー、または人が確認して承認）");
  if (item.offerBusinessId) {
    const offer = getBusiness(item.offerBusinessId);
    if (!offer) block.push("提案先の事業定義が見つかりません");
    else if (offer.draft) block.push("提案先の事業内容が未設定です");
  }
  return { block, fix };
}

/** 文面のチェック（ライターの出力検証にも使う） */
export function checkText(item: OutboxItem, subject: string, body: string, lead: Lead, business: Business, offer?: Business): string[] {
  const issues: string[] = [];
  const all = `${subject}\n${body}`;
  if (/未確認/.test(all)) issues.push("「未確認」の情報が文面に含まれています");
  const ph = all.match(PLACEHOLDER_RE);
  if (ph) issues.push(`未入力のプレースホルダが残っています（${ph[0]}）`);
  if (forbidsGuarantee(business, offer)) {
    const g = all.match(GUARANTEE_RE);
    if (g) issues.push(`保証・断定表現が含まれています（${g[0]}）`);
  }
  for (const label of unverifiedLabels(business, offer)) {
    if (all.includes(label)) issues.push(`未確認の項目「${label}」に触れています`);
  }
  const src = new Set(numbers(sourceText(lead, business, offer)));
  const unknown = [...new Set(numbers(all))].filter((n) => !src.has(n));
  if (unknown.length) issues.push(`根拠のない数字があります（${unknown.slice(0, 5).join(", ")}）`);

  if (item.channel === "email" || item.channel === "form") {
    const L = LIMITS.email;
    if (!subject.trim()) issues.push("件名がありません");
    else if (subject.length > L.subjectMax) issues.push(`件名が長すぎます（${subject.length}字 > ${L.subjectMax}字）`);
    if (body.length < L.bodyMin) issues.push(`本文が短すぎます（${body.length}字）`);
    if (body.length > L.bodyMax) issues.push(`本文が長すぎます（${body.length}字 > ${L.bodyMax}字）`);
    if (!body.includes(lead.company)) issues.push("本文に宛先の会社名がありません");
    if (/配信停止/.test(body)) issues.push("配信停止の案内は送信時に自動で付くため本文に書かないでください");
  } else if (item.channel === "line") {
    const L = LIMITS.line;
    if (body.length < L.bodyMin) issues.push(`本文が短すぎます（${body.length}字）`);
    if (body.length > L.bodyMax) issues.push(`LINEとして長すぎます（${body.length}字 > ${L.bodyMax}字）`);
  }
  return issues;
}

/* ------------------------------- misc ------------------------------- */

const WD = ["日", "月", "火", "水", "木", "金", "土"];

/** 2営業日後から土日を除いた候補日を n 件（JST、例: 12月22日（火）14:00〜） */
export function dateOptions(n = 3, now = new Date()): string[] {
  const slots = ["10:00〜", "14:00〜", "16:00〜"];
  const out: string[] = [];
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  let d = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()));
  let skipped = 0;
  while (out.length < n) {
    d = new Date(d.getTime() + 86_400_000);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    if (skipped < 1) {
      skipped++;
      continue; // 翌営業日は避けて、相手が返信しやすい余裕を持たせる
    }
    out.push(`${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WD[wd]}）${slots[out.length % slots.length]}`);
  }
  return out;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
