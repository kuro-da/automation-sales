/**
 * フォーム送信エージェント: 承認済み・合格レビュー済みの channel "form" アイテムを、相手企業の問い合わせフォームから送る。
 *
 * 安全策:
 *  - FORM_MODE=dry（既定）は入力・撮影のみ。live のときだけ送信ボタンを押す
 *  - 営業お断り文言・CAPTCHA・入力できない必須欄があるサイトには送らず、リードを架電に回す（meta.formBlocked）
 *  - 同じ事業から同じドメインへは2回送らない（送信ボタンを押した記録があれば結果不明でも再送しない）
 *  - 1日の上限 FORM_DAILY_LIMIT（既定30）・サイト間の間隔 FORM_GAP_SEC（既定5秒）・1回の実行時間上限 FORM_RUN_BUDGET_SEC（既定480秒）
 */
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { getDb } from "../db";
import { autoDb, getSettings, type AgentResult } from "./store";
import { getLead, getOutboxItem, listOutbox, logActivity, setOutboxStatus, type OutboxItem } from "../crm";
import { hasPassingReview } from "./reviewer";
import { hostOf } from "./web";
import { hasApiKey } from "../anthropic";
import { FormSession, SHOT_DIR, inspectWith, processSite, withSession } from "./form/engine";
import { findBrowser } from "./form/browser";
import { getSenderProfile } from "./form/profile";
import type { FormStatus, InspectResult } from "./form/types";

export type { FormStatus, InspectResult } from "./form/types";

export const FORM_STATUS_LABEL: Record<FormStatus, string> = {
  submitted: "送信済み",
  dry: "ドライラン",
  captcha: "CAPTCHA",
  refused: "営業お断り",
  unsupported: "対応不可",
  failed: "失敗",
};

/* ------------------------------ config ------------------------------ */

export interface FormConfig {
  mode: "dry" | "live";
  dailyLimit: number;
  gapSec: number;
  budgetSec: number;
  missing: string[]; // 共通プロフィールで未設定の必須環境変数
  browser: { channel: string; path: string } | null;
  ai: boolean;
}

export function formConfig(): FormConfig {
  const mode = (process.env.FORM_MODE ?? "").trim().toLowerCase() === "live" ? "live" : "dry";
  const num = (k: string, d: number) => {
    const n = Number(process.env[k]);
    return Number.isFinite(n) && n >= 0 ? n : d;
  };
  return {
    mode,
    dailyLimit: Math.floor(num("FORM_DAILY_LIMIT", 30)),
    gapSec: Math.max(3, num("FORM_GAP_SEC", 5)),
    budgetSec: Math.max(60, num("FORM_RUN_BUDGET_SEC", 480)),
    missing: getSenderProfile().missing,
    browser: findBrowser(),
    ai: hasApiKey(),
  };
}

/* ------------------------------ storage ------------------------------ */

let ready = false;
function fdb() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS form_submissions (
        id TEXT PRIMARY KEY, outbox_id TEXT, lead_id TEXT, business_id TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL, domain TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
        screenshot TEXT NOT NULL DEFAULT '', clicked INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'dry',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_form_sub_outbox ON form_submissions(outbox_id);
      CREATE INDEX IF NOT EXISTS idx_form_sub_domain ON form_submissions(business_id, domain);
      CREATE INDEX IF NOT EXISTS idx_form_sub_created ON form_submissions(created_at);
    `);
    ready = true;
  }
  return d;
}

export interface FormSubmission {
  id: string;
  outboxId: string;
  leadId: string;
  businessId: string;
  url: string;
  domain: string;
  status: FormStatus;
  detail: string;
  screenshots: string[];
  clicked: boolean;
  mode: string;
  createdAt: string;
  company?: string;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));
const toSub = (r: Row): FormSubmission => ({
  id: s(r.id),
  outboxId: s(r.outbox_id),
  leadId: s(r.lead_id),
  businessId: s(r.business_id),
  url: s(r.url),
  domain: s(r.domain),
  status: s(r.status) as FormStatus,
  detail: s(r.detail),
  screenshots: s(r.screenshot).split(",").filter(Boolean),
  clicked: Number(r.clicked) === 1,
  mode: s(r.mode),
  createdAt: s(r.created_at),
});

function record(x: Omit<FormSubmission, "id" | "createdAt" | "company">, id = randomUUID()): string {
  fdb()
    .prepare(
      `INSERT INTO form_submissions (id, outbox_id, lead_id, business_id, url, domain, status, detail, screenshot, clicked, mode, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, x.outboxId, x.leadId, x.businessId, x.url, x.domain, x.status, x.detail.slice(0, 2000), x.screenshots.join(","), x.clicked ? 1 : 0, x.mode, new Date().toISOString());
  return id;
}

export function listFormSubmissions(limit = 100): FormSubmission[] {
  const rows = fdb()
    .prepare(
      `SELECT f.*, l.company AS company FROM form_submissions f LEFT JOIN leads l ON l.id = f.lead_id ORDER BY f.created_at DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows.map((r) => ({ ...toSub(r), company: s(r.company) }));
}

export function getFormSubmission(id: string): FormSubmission | null {
  const r = fdb().prepare("SELECT * FROM form_submissions WHERE id=?").get(id) as Row | undefined;
  return r ? toSub(r) : null;
}

/** 日本時間の今日0時（ISO） */
function jstDayStart(now = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  jst.setUTCHours(0, 0, 0, 0);
  return new Date(jst.getTime() - 9 * 3600_000).toISOString();
}

/** 今日（日本時間）実際に送信した件数 */
export function countFormsToday(): number {
  return Number((fdb().prepare("SELECT COUNT(*) AS c FROM form_submissions WHERE status='submitted' AND created_at >= ?").get(jstDayStart()) as { c: number }).c);
}

export function countFormsTodayByStatus(): Record<FormStatus, number> {
  const out: Record<FormStatus, number> = { submitted: 0, dry: 0, captcha: 0, refused: 0, unsupported: 0, failed: 0 };
  const rows = fdb().prepare("SELECT status, COUNT(*) AS c FROM form_submissions WHERE created_at >= ? GROUP BY status").all(jstDayStart()) as { status: FormStatus; c: number }[];
  for (const r of rows) if (r.status in out) out[r.status] = Number(r.c);
  return out;
}

function alreadyContacted(businessId: string, domain: string): boolean {
  if (!domain) return false;
  return !!fdb().prepare("SELECT 1 FROM form_submissions WHERE business_id=? AND domain=? AND (status='submitted' OR clicked=1) LIMIT 1").get(businessId, domain);
}

function attempts(outboxId: string): FormSubmission[] {
  return (fdb().prepare("SELECT * FROM form_submissions WHERE outbox_id=? ORDER BY created_at").all(outboxId) as Row[]).map(toSub);
}

/** 失敗（送信ボタン未押下）の記録を消して再試行できるようにする */
export function clearFailedAttempt(id: string): boolean {
  const r = getFormSubmission(id);
  if (!r || r.status !== "failed" || r.clicked) return false;
  fdb().prepare("DELETE FROM form_submissions WHERE id=?").run(id);
  for (const f of r.screenshots) {
    const p = path.join(SHOT_DIR, f);
    if (existsSync(p)) {
      try {
        unlinkSync(p);
      } catch {
        /* 無視 */
      }
    }
  }
  return true;
}

/** leads.meta に formBlocked を書く（既存の meta とマージ） */
function setFormBlocked(leadId: string, reason: string) {
  const lead = getLead(leadId);
  if (!lead) return;
  const meta = { ...lead.meta, formBlocked: reason };
  getDb().prepare("UPDATE leads SET meta=? WHERE id=?").run(JSON.stringify(meta), leadId);
}

/* ------------------------------ agent ------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BLOCK_REASON: Partial<Record<FormStatus, string>> = { captcha: "CAPTCHA", refused: "営業お断り", unsupported: "フォーム対応不可" };

function formUrlOf(item: OutboxItem): string {
  const lead = getLead(item.leadId);
  const u = String(lead?.meta?.contactForm ?? "").trim();
  return /^https?:\/\//i.test(u) ? u : "";
}

/**
 * 承認済みフォーム送信。force=true は画面のボタン（人の操作）からの実行で、自動送信オフでも動かす。
 * allowPrivate はテスト専用（localhost のフィクスチャ）。
 */
export async function sendForms(opts: { limit: number; force?: boolean; allowPrivate?: boolean; onlyOutboxIds?: string[] }): Promise<AgentResult> {
  if (!opts.force && !getSettings().autoSend) return { ok: true, count: 0, summary: "自動送信オフ（フォーム）" };
  const cfg = formConfig();
  const limit = Math.max(0, Math.floor(opts.limit || 0));
  if (!limit) return { ok: true, count: 0, summary: "フォーム送信 0件（上限0）" };

  const now = new Date().toISOString();
  let items = listOutbox({ status: "approved" })
    .filter((i) => (i.channel as string) === "form" && i.dueAt <= now)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  if (opts.onlyOutboxIds) items = items.filter((i) => opts.onlyOutboxIds!.includes(i.id));
  // 既に処理した物は除く（dry 済みは live になったら再処理する）
  items = items.filter((i) => {
    const a = attempts(i.id);
    if (!a.length) return true;
    return cfg.mode === "live" && a.every((x) => x.status === "dry");
  });
  if (!items.length) return { ok: true, count: 0, summary: "フォーム送信 対象なし" };
  if (!cfg.browser) return { ok: false, count: 0, summary: "フォーム送信: Edge / Chrome が見つかりません（FORM_BROWSER_PATH で指定できます）" };

  const counts: Record<FormStatus, number> = { submitted: 0, dry: 0, captcha: 0, refused: 0, unsupported: 0, failed: 0 };
  let held = 0,
    dup = 0,
    capped = false,
    outOfTime = false;
  const missingAll = new Set<string>();
  const detail: { id: string; company: string; result: string }[] = [];
  const started = Date.now();
  let processed = 0;

  await withSession(async (session: FormSession) => {
    for (const item of items) {
      if (processed >= limit) break;
      if (Date.now() - started > cfg.budgetSec * 1000) {
        outOfTime = true;
        break;
      }
      if (cfg.mode === "live" && countFormsToday() >= cfg.dailyLimit) {
        capped = true;
        break;
      }
      const fresh = getOutboxItem(item.id);
      const lead = getLead(item.leadId);
      if (!fresh || fresh.status !== "approved" || !lead) continue;
      const company = lead.company;
      if (lead.unsubscribed || lead.status === "lost" || lead.status === "won" || lead.meta.formBlocked) {
        held++;
        detail.push({ id: item.id, company, result: "保留: 配信停止・失注・成約・フォーム不可のリード" });
        continue;
      }
      if (!hasPassingReview(fresh)) {
        held++;
        detail.push({ id: item.id, company, result: "保留: 現在の文面に合格レビューがありません" });
        continue;
      }
      const url = formUrlOf(fresh);
      if (!url) {
        held++;
        detail.push({ id: item.id, company, result: "保留: meta.contactForm（フォームURL）がありません" });
        continue;
      }
      const { profile, missing } = getSenderProfile(lead.businessId);
      if (missing.length) {
        held++;
        missing.forEach((m) => missingAll.add(m));
        detail.push({ id: item.id, company, result: `保留: 送信者情報が未設定（${missing.join("、")}）` });
        continue;
      }
      const domain = hostOf(url);
      if (alreadyContacted(lead.businessId, domain)) {
        dup++;
        setOutboxStatus(item.id, "skipped");
        logActivity(lead.id, `${fresh.stepKey}: 同じサイト（${domain}）へはフォーム送信済みのため取り下げ`);
        detail.push({ id: item.id, company, result: `重複: ${domain} へ送信済み` });
        continue;
      }

      if (processed > 0) await sleep(cfg.gapSec * 1000);
      processed++;
      const id = randomUUID();
      const out = await processSite(session, {
        url,
        profile,
        message: { subject: fresh.subject, body: fresh.body },
        mode: cfg.mode,
        allowPrivate: opts.allowPrivate,
        useAi: cfg.ai,
        shotBase: id,
        siteTimeoutMs: Math.min(150_000, Math.max(30_000, cfg.budgetSec * 1000 - (Date.now() - started))),
      });
      counts[out.status]++;
      record({ outboxId: item.id, leadId: lead.id, businessId: lead.businessId, url: out.formUrl || url, domain, status: out.status, detail: out.detail, screenshots: out.shots, clicked: out.clicked, mode: cfg.mode }, id);
      detail.push({ id: item.id, company, result: `${FORM_STATUS_LABEL[out.status]}: ${out.detail}` });

      if (out.status === "submitted") {
        setOutboxStatus(item.id, "sent");
        logActivity(lead.id, `問い合わせフォームから送信しました（${out.formUrl}）`);
      } else if (out.status === "dry") {
        logActivity(lead.id, `フォーム送信のドライラン: ${out.detail}`);
      } else if (BLOCK_REASON[out.status]) {
        setOutboxStatus(item.id, "skipped");
        setFormBlocked(lead.id, `${BLOCK_REASON[out.status]}: ${out.detail}`.slice(0, 300));
        logActivity(lead.id, `フォーム送信を見送り（${BLOCK_REASON[out.status]}）→ 電話でのアプローチへ。${out.detail}`.slice(0, 500));
      } else {
        // failed: 送信ボタンを押していれば再送しない（重複防止のため domain 記録が効く）
        if (out.clicked) {
          setOutboxStatus(item.id, "skipped");
          logActivity(lead.id, `フォーム送信の結果が確認できません（要確認・再送はしません）: ${out.detail}`.slice(0, 500));
        } else {
          logActivity(lead.id, `フォーム送信に失敗: ${out.detail}`.slice(0, 500));
        }
      }
    }
  });

  const parts: string[] = [];
  if (cfg.mode === "live") parts.push(`フォーム送信 ${counts.submitted}件`);
  else parts.push(`フォーム dry ${counts.dry}件（FORM_MODE=dry のため未送信）`);
  if (cfg.mode === "live" && counts.dry) parts.push(`dry ${counts.dry}件`);
  if (counts.captcha) parts.push(`CAPTCHA ${counts.captcha}件`);
  if (counts.refused) parts.push(`営業お断り ${counts.refused}件`);
  if (counts.unsupported) parts.push(`対応不可 ${counts.unsupported}件`);
  if (counts.failed) parts.push(`失敗 ${counts.failed}件`);
  if (dup) parts.push(`重複取り下げ ${dup}件`);
  if (held) parts.push(`保留 ${held}件`);
  if (capped) parts.push(`1日の上限（${cfg.dailyLimit}件）に到達`);
  if (outOfTime) parts.push("時間上限で中断（残りは次回）");
  if (missingAll.size) parts.push(`未設定: ${[...missingAll].join("、")}`);
  const nothingDone = processed === 0 && missingAll.size > 0;
  return {
    ok: !nothingDone,
    count: counts.submitted + counts.dry,
    summary: nothingDone ? `フォーム送信できません。送信者情報の環境変数が未設定です: ${[...missingAll].join("、")}` : parts.join("・"),
    detail,
  };
}

/** /forms「フォームを試す」: 送信せずに検出・割り当て結果を返す */
export async function inspectFormUrl(url: string, businessId?: string): Promise<InspectResult> {
  const { profile } = getSenderProfile(businessId);
  // 未設定でも割り当ての確認ができるよう、空欄は見本値で埋める
  const sample = {
    ...profile,
    company: profile.company || "（会社名）",
    lastName: profile.lastName || "（姓）",
    firstName: profile.firstName || "（名）",
    lastNameKana: profile.lastNameKana || "セイ",
    firstNameKana: profile.firstNameKana || "メイ",
    email: profile.email || "sample@example.com",
    phone: profile.phone || "03-0000-0000",
    zip: profile.zip || "100-0001",
    pref: profile.pref || "東京都",
    address: profile.address || "千代田区千代田1-1",
  };
  return withSession((s) =>
    inspectWith(s, url, sample, { subject: "ご提案のご連絡", body: "突然のご連絡失礼いたします。（ここに承認済みの本文が入ります）" }, { useAi: hasApiKey() }),
  );
}

export { inspectWith, processSite, withSession } from "./form/engine";
export { getSenderProfile } from "./form/profile";
