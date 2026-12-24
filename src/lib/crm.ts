import { agriOffer } from "./agri";
import { installGear } from "./gearSchema";
import { bonusXp } from "./rewardStore";
import { directOffer } from "./directSales";
import { randomUUID } from "node:crypto";
import { isLineUserId, lineInviteText } from "./auto/line";
import { goalLinks } from "./auto/orders";
import { getSettings } from "./auto/store";
import { getDb } from "./db";
import { crossSellTargets, getBusiness, mustBusiness } from "./businesses";
import { buildDraft, stepsFor, type Stage } from "./sequences";
import type { Channel } from "./businesses";

export type LeadStatus = "new" | "appointed" | "negotiating" | "won" | "lost";
export type OutboxStatus = "draft" | "approved" | "sent" | "skipped";

export interface Lead {
  id: string;
  businessId: string;
  company: string;
  contactName: string;
  email: string;
  phone: string;
  lineId: string;
  source: string;
  status: LeadStatus;
  stage: Stage | "done";
  stageEnteredAt: string;
  notes: string;
  lostReason: string;
  unsubscribed: boolean;
  meta: Record<string, string | number>;
  createdAt: string;
}

export interface OutboxItem {
  id: string;
  leadId: string;
  stepKey: string;
  stage: Stage;
  channel: Channel;
  offerBusinessId: string | null;
  subject: string;
  body: string;
  status: OutboxStatus;
  dueAt: string;
  createdAt: string;
  sentAt: string | null;
}

export interface Activity {
  id: string;
  leadId: string;
  text: string;
  createdAt: string;
}

let ready = false;
function db() {
  const d = getDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS leads (
        id TEXT PRIMARY KEY, business_id TEXT NOT NULL, company TEXT NOT NULL,
        contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '', line_id TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, stage TEXT NOT NULL,
        stage_entered_at TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
        lost_reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, step_key TEXT NOT NULL, stage TEXT NOT NULL,
        channel TEXT NOT NULL, offer_business_id TEXT, subject TEXT NOT NULL, body TEXT NOT NULL,
        status TEXT NOT NULL, due_at TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT,
        UNIQUE(lead_id, step_key)
      );
      CREATE TABLE IF NOT EXISTS characters (
        id TEXT PRIMARY KEY, business_id TEXT NOT NULL, replaces TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', tagline TEXT NOT NULL DEFAULT '',
        rarity TEXT NOT NULL DEFAULT 'SR', move TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '',
        task TEXT NOT NULL DEFAULT '', skills TEXT NOT NULL DEFAULT '[]',
        image BLOB, image_mime TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
    try { d.exec("ALTER TABLE leads ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'"); } catch {}
    try { d.exec("ALTER TABLE leads ADD COLUMN unsubscribed INTEGER NOT NULL DEFAULT 0"); } catch {}
    // 性能: 一覧・集計・ページ送りで使う索引（何度実行しても同じ）。
    // leads は meta・notes、outbox は本文で1行が大きいので、集計・結合は「索引だけで済む」（covering）形にしてある:
    //  - leads(id, business_id): 配信・受信・架電から事業で絞る結合
    //  - outbox(lead_id, status, channel, sent_at): リード→配信の件数・送信日
    //  - outbox(status, channel, sent_at, lead_id, step_key, id): 状態・チャネル別の件数、今日の送信数（countSentToday）、
    //    接触済みリード、分析の接触履歴（analytics.ts）
    d.exec(`
      CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at);
      CREATE INDEX IF NOT EXISTS idx_leads_biz_created ON leads(business_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage, unsubscribed);
      CREATE INDEX IF NOT EXISTS idx_leads_id_biz ON leads(id, business_id);
      CREATE INDEX IF NOT EXISTS idx_outbox_status_due ON outbox(status, due_at);
      CREATE INDEX IF NOT EXISTS idx_outbox_lead_status ON outbox(lead_id, status, channel, sent_at);
      CREATE INDEX IF NOT EXISTS idx_outbox_sent_cover ON outbox(status, channel, sent_at, lead_id, step_key, id);
      CREATE INDEX IF NOT EXISTS idx_activities_lead_created ON activities(lead_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_activities_created ON activities(created_at);
    `);
    installGear(d);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

function parseMeta(v: unknown): Record<string, string | number> {
  try {
    return JSON.parse(s(v) || "{}");
  } catch {
    return {};
  }
}

const toLead = (r: Row): Lead => ({
  id: s(r.id),
  businessId: s(r.business_id),
  company: s(r.company),
  contactName: s(r.contact_name),
  email: s(r.email),
  phone: s(r.phone),
  lineId: s(r.line_id),
  source: s(r.source),
  status: s(r.status) as LeadStatus,
  stage: s(r.stage) as Lead["stage"],
  stageEnteredAt: s(r.stage_entered_at),
  notes: s(r.notes),
  lostReason: s(r.lost_reason),
  unsubscribed: Number(r.unsubscribed) === 1,
  meta: parseMeta(r.meta),
  createdAt: s(r.created_at),
});

const toItem = (r: Row): OutboxItem => ({
  id: s(r.id),
  leadId: s(r.lead_id),
  stepKey: s(r.step_key),
  stage: s(r.stage) as Stage,
  channel: s(r.channel) as Channel,
  offerBusinessId: r.offer_business_id ? s(r.offer_business_id) : null,
  subject: s(r.subject),
  body: s(r.body),
  status: s(r.status) as OutboxStatus,
  dueAt: s(r.due_at),
  createdAt: s(r.created_at),
  sentAt: r.sent_at ? s(r.sent_at) : null,
});

/* ------------------------------- leads ------------------------------- */

/**
 * リードの絞り込み条件（すべて省略可。省略時は従来どおり全件）。
 * 一覧画面は limit/offset でページ送りし、件数は countLeads() で数える（全件を JS に読み込まない）。
 */
export interface LeadQuery {
  businessId?: string;
  stage?: Lead["stage"];
  status?: LeadStatus;
  /** 会社名・担当・メール・電話・メモ・業態/ブランド/エリア（meta）の部分一致 */
  q?: string;
  /** meta の値の完全一致（例: { area: "甲府市", rank: "A" }） */
  meta?: Record<string, string>;
  /** true: Stage done（成約・完了）を除く */
  excludeDone?: boolean;
  /** stage_entered_at がこの値より前（ISO。停滞の判定用） */
  stageEnteredBefore?: string;
  /** true: メール・電話・LINE のどれも未登録 */
  noContact?: boolean;
  /** true: LINE 連携済み（line_id が userId） / false: 未連携 */
  lineLinked?: boolean;
  limit?: number;
  offset?: number;
}

type SqlArg = string | number | null;
const META_KEY = /^[A-Za-z0-9_]+$/;
const likeArg = (q: string) => `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

function leadWhere(o: LeadQuery, a = ""): { sql: string; args: SqlArg[] } {
  const p = a ? `${a}.` : "";
  const where: string[] = [];
  const args: SqlArg[] = [];
  if (o.businessId) (where.push(`${p}business_id = ?`), args.push(o.businessId));
  if (o.stage) (where.push(`${p}stage = ?`), args.push(o.stage));
  if (o.status) (where.push(`${p}status = ?`), args.push(o.status));
  if (o.excludeDone) where.push(`${p}stage != 'done'`);
  if (o.stageEnteredBefore) (where.push(`${p}stage_entered_at < ?`), args.push(o.stageEnteredBefore));
  if (o.noContact) where.push(`${p}email = '' AND ${p}phone = '' AND ${p}line_id = ''`);
  if (o.lineLinked !== undefined) where.push(`${o.lineLinked ? "" : "NOT "}(${p}line_id GLOB 'U[0-9a-f]*')`);
  for (const [k, v] of Object.entries(o.meta ?? {})) {
    if (!META_KEY.test(k) || v === undefined || v === "") continue;
    where.push(`CAST(json_extract(${p}meta, '$.${k}') AS TEXT) = ?`);
    args.push(v);
  }
  const q = o.q?.trim();
  if (q) {
    const cols = ["company", "contact_name", "email", "phone", "notes"].map((c) => `${p}${c} LIKE ? ESCAPE '\\'`);
    const metaCols = ["type", "brand", "area", "city"].map((k) => `json_extract(${p}meta, '$.${k}') LIKE ? ESCAPE '\\'`);
    where.push(`(${[...cols, ...metaCols].join(" OR ")})`);
    for (let i = 0; i < cols.length + metaCols.length; i++) args.push(likeArg(q));
  }
  return { sql: where.length ? "WHERE " + where.join(" AND ") : "", args };
}

const pageSql = (limit?: number, offset?: number) =>
  limit != null ? ` LIMIT ${Math.max(0, Math.floor(limit))} OFFSET ${Math.max(0, Math.floor(offset ?? 0))}` : "";

export function listLeads(opts: LeadQuery = {}): Lead[] {
  const w = leadWhere(opts);
  const rows = db().prepare(`SELECT * FROM leads ${w.sql} ORDER BY created_at DESC${pageSql(opts.limit, opts.offset)}`).all(...w.args);
  return (rows as Row[]).map(toLead);
}

/** listLeads と同じ条件での件数（ページ送り用）。 */
export function countLeads(opts: LeadQuery = {}): number {
  const w = leadWhere(opts);
  return Number((db().prepare(`SELECT COUNT(*) AS n FROM leads ${w.sql}`).get(...w.args) as Row).n) || 0;
}

/** 件数の内訳（全体・ステージ別・成約・公式確認前・公式確認済み）を1回のクエリで数える。 */
export function leadBreakdown(opts: LeadQuery = {}): {
  total: number;
  A: number;
  B: number;
  C: number;
  done: number;
  won: number;
  unverified: number;
  verified: number;
  /** Stage B（フォロー中）または成約 */
  deals: number;
  /** meta.rank が A */
  rankA: number;
} {
  const w = leadWhere(opts);
  const r = db()
    .prepare(
      `SELECT COUNT(*) AS total, SUM(stage='A') AS A, SUM(stage='B') AS B, SUM(stage='C') AS C, SUM(stage='done') AS done,
         SUM(status='won') AS won,
         SUM(CAST(json_extract(meta,'$.verified') AS TEXT)='no') AS unverified,
         SUM(CAST(json_extract(meta,'$.verified') AS TEXT)='yes') AS verified,
         SUM(stage='B' OR status='won') AS deals,
         SUM(CAST(json_extract(meta,'$.rank') AS TEXT)='A') AS rankA
       FROM leads ${w.sql}`,
    )
    .get(...w.args) as Row;
  const n = (k: string) => Number(r[k]) || 0;
  return {
    total: n("total"),
    A: n("A"),
    B: n("B"),
    C: n("C"),
    done: n("done"),
    won: n("won"),
    unverified: n("unverified"),
    verified: n("verified"),
    deals: n("deals"),
    rankA: n("rankA"),
  };
}

/** 進行中の案件（Stage B か、配信アイテムがあるリード）を新しい順に。ワールドの「進行中の案件」用。 */
export function listActiveDeals(businessId: string, limit = 6): Lead[] {
  const rows = db()
    .prepare(
      `SELECT * FROM leads l WHERE l.business_id = ? AND (l.stage = 'B' OR EXISTS (SELECT 1 FROM outbox o WHERE o.lead_id = l.id))
       ORDER BY l.created_at DESC LIMIT ?`,
    )
    .all(businessId, Math.max(1, Math.floor(limit))) as Row[];
  return rows.map(toLead);
}

/** meta のある項目の値の一覧（絞り込みの選択肢用。出現順は会社の新しい順）。 */
export function distinctLeadMeta(key: string, opts: LeadQuery = {}): string[] {
  if (!META_KEY.test(key)) return [];
  const w = leadWhere(opts);
  const rows = db()
    .prepare(
      `SELECT v FROM (SELECT CAST(json_extract(meta, '$.${key}') AS TEXT) AS v, MAX(created_at) AS t FROM leads ${w.sql} GROUP BY v)
       WHERE v IS NOT NULL AND v != '' ORDER BY t DESC`,
    )
    .all(...w.args) as Row[];
  return rows.map((r) => s(r.v));
}

export function getLead(id: string): Lead | null {
  const r = db().prepare("SELECT * FROM leads WHERE id = ?").get(id) as Row | undefined;
  return r ? toLead(r) : null;
}

/** 複数のリードをまとめて読む（1件ずつ getLead する N+1 を避ける）。見つからない ID は含まれない。 */
export function getLeadsByIds(ids: Iterable<string>): Map<string, Lead> {
  const out = new Map<string, Lead>();
  const uniq = [...new Set(ids)].filter(Boolean);
  for (let i = 0; i < uniq.length; i += 500) {
    const chunk = uniq.slice(i, i + 500);
    const rows = db().prepare(`SELECT * FROM leads WHERE id IN (${chunk.map(() => "?").join(",")})`).all(...chunk) as Row[];
    for (const r of rows) out.set(s(r.id), toLead(r));
  }
  return out;
}

/** リード選択用の軽い検索（会社名・担当・メール・電話）。 */
export function searchLeadOptions(
  q: string,
  opts: { limit?: number; excludeDone?: boolean; businessId?: string; lineLinked?: boolean } = {},
): { id: string; label: string; businessId: string }[] {
  const rows = listLeads({
    q: q.trim() || undefined,
    excludeDone: opts.excludeDone ?? true,
    businessId: opts.businessId,
    lineLinked: opts.lineLinked,
    limit: Math.max(1, Math.min(100, opts.limit ?? 20)),
  });
  return rows.map((l) => ({ id: l.id, label: leadLabel(l), businessId: l.businessId }));
}

export function leadLabel(l: Pick<Lead, "company" | "contactName" | "email">): string {
  return `${l.company}${l.contactName ? ` ${l.contactName}` : ""}${l.email ? ` <${l.email}>` : ""}`;
}

export function logActivity(leadId: string, text: string, at = new Date().toISOString()) {
  db().prepare("INSERT INTO activities (id, lead_id, text, created_at) VALUES (?,?,?,?)").run(randomUUID(), leadId, text, at);
}

export function listActivities(leadId: string): Activity[] {
  return (db().prepare("SELECT * FROM activities WHERE lead_id = ? ORDER BY created_at DESC").all(leadId) as Row[]).map(
    (r) => ({ id: s(r.id), leadId: s(r.lead_id), text: s(r.text), createdAt: s(r.created_at) }),
  );
}

export function createLead(input: {
  businessId: string;
  company: string;
  contactName?: string;
  email?: string;
  phone?: string;
  lineId?: string;
  source?: string;
  notes?: string;
  meta?: Record<string, string | number>;
  at?: string;
}): Lead {
  mustBusiness(input.businessId);
  const id = randomUUID();
  const now = input.at ?? new Date().toISOString();
  db()
    .prepare(
      `INSERT INTO leads (id, business_id, company, contact_name, email, phone, line_id, source, status, stage, stage_entered_at, notes, meta, created_at)
       VALUES (?,?,?,?,?,?,?,?, 'new', 'A', ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.businessId,
      input.company.trim(),
      input.contactName?.trim() ?? "",
      input.email?.trim() ?? "",
      input.phone?.trim() ?? "",
      input.lineId?.trim() ?? "",
      input.source?.trim() ?? "",
      now,
      input.notes?.trim() ?? "",
      JSON.stringify(input.meta ?? {}),
      now,
    );
  logActivity(id, "リードを登録（Stage A 開始）", now);
  return getLead(id)!;
}

/** リードの meta に値を足す（既存のキーは上書き、他は保持）。 */
export function setLeadMeta(leadId: string, patch: Record<string, string | number>) {
  const lead = getLead(leadId);
  if (!lead) return;
  db().prepare("UPDATE leads SET meta=? WHERE id=?").run(JSON.stringify({ ...lead.meta, ...patch }), leadId);
}

/** そのステージの未送信ドラフト（draft/approved）を取り下げる。 */
export function skipPendingStage(leadId: string, stage: Stage) {
  skipPending(leadId, stage);
}

function skipPending(leadId: string, stage: Stage) {
  db().prepare("UPDATE outbox SET status='skipped' WHERE lead_id=? AND stage=? AND status IN ('draft','approved')").run(leadId, stage);
}

/** ステータス遷移。ステージ移行と未送信ドラフトの取り下げを一括で行う。 */
export function setStatus(leadId: string, status: LeadStatus, opts: { lostReason?: string } = {}) {
  const lead = getLead(leadId);
  if (!lead) return;
  const now = new Date().toISOString();
  const d = db();

  if (status === "appointed" || status === "negotiating") {
    if (lead.stage === "A") skipPending(leadId, "A");
    const enter = lead.stage === "B" ? lead.stageEnteredAt : now;
    d.prepare("UPDATE leads SET status=?, stage='B', stage_entered_at=? WHERE id=?").run(status, enter, leadId);
    logActivity(leadId, status === "appointed" ? "アポ獲得 → Stage B（定期フォロー）へ" : "商談中に更新");
  } else if (status === "won") {
    for (const st of ["A", "B", "C"] as Stage[]) skipPending(leadId, st);
    d.prepare("UPDATE leads SET status='won', stage='done', stage_entered_at=? WHERE id=?").run(now, leadId);
    logActivity(leadId, "成約。自動配信を停止");
  } else if (status === "lost") {
    for (const st of ["A", "B"] as Stage[]) skipPending(leadId, st);
    d.prepare("UPDATE leads SET status='lost', stage='C', stage_entered_at=?, lost_reason=? WHERE id=?").run(
      now,
      opts.lostReason ?? "",
      leadId,
    );
    logActivity(leadId, `失注${opts.lostReason ? `（${opts.lostReason}）` : ""} → Stage C（別商材アプローチ）へ`);
  } else {
    d.prepare("UPDATE leads SET status=? WHERE id=?").run(status, leadId);
  }
}

export function setUnsubscribed(leadId: string, v: boolean) {
  db().prepare("UPDATE leads SET unsubscribed=? WHERE id=?").run(v ? 1 : 0, leadId);
  if (v) {
    for (const st of ["A", "B", "C"] as Stage[]) skipPending(leadId, st);
    logActivity(leadId, "配信停止を記録（以後の配信なし）");
  } else logActivity(leadId, "配信停止を解除");
}

export function countSentToday(channel: Channel): number {
  // 日の区切りは JST 0時（UTCで比較すると 9時にリセットされてしまう）
  const jst = new Date(Date.now() + 9 * 3_600_000);
  const start = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - 9 * 3_600_000).toISOString();
  return Number((db().prepare("SELECT COUNT(*) AS c FROM outbox WHERE channel=? AND status='sent' AND sent_at>=?").get(channel, start) as { c: number }).c);
}

export function updateNotes(leadId: string, notes: string) {
  db().prepare("UPDATE leads SET notes=? WHERE id=?").run(notes, leadId);
}

/* ------------------------------- outbox ------------------------------- */

/**
 * 配信キューの絞り込み条件（すべて省略可。省略時は従来どおり全件・期日の新しい順）。
 * businessId / q / lead* の条件はリードと結合して絞る。
 */
export interface OutboxQuery {
  status?: OutboxStatus;
  statuses?: OutboxStatus[];
  leadId?: string;
  channel?: Channel;
  businessId?: string;
  /** 会社名・件名・本文の部分一致 */
  q?: string;
  /** due_at がこの値より前（ISO） */
  dueBefore?: string;
  /** 架電キュー等: 配信対象のリードだけ（配信停止・成約・Stage done を除く） */
  activeLeadsOnly?: boolean;
  order?: "due_desc" | "due_asc";
  limit?: number;
  offset?: number;
}

function outboxWhere(o: OutboxQuery): { sql: string; args: SqlArg[]; join: boolean } {
  const where: string[] = [];
  const args: SqlArg[] = [];
  let join = false;
  if (o.status) (where.push("o.status = ?"), args.push(o.status));
  if (o.statuses?.length) (where.push(`o.status IN (${o.statuses.map(() => "?").join(",")})`), args.push(...o.statuses));
  if (o.leadId) (where.push("o.lead_id = ?"), args.push(o.leadId));
  if (o.channel) (where.push("o.channel = ?"), args.push(o.channel));
  if (o.dueBefore) (where.push("o.due_at < ?"), args.push(o.dueBefore));
  if (o.businessId) (where.push("l.business_id = ?"), args.push(o.businessId), (join = true));
  if (o.activeLeadsOnly) (where.push("l.unsubscribed = 0 AND l.stage != 'done' AND l.status != 'won'"), (join = true));
  const q = o.q?.trim();
  if (q) {
    where.push("(l.company LIKE ? ESCAPE '\\' OR o.subject LIKE ? ESCAPE '\\' OR o.body LIKE ? ESCAPE '\\')");
    args.push(likeArg(q), likeArg(q), likeArg(q));
    join = true;
  }
  return { sql: where.length ? "WHERE " + where.join(" AND ") : "", args, join };
}

export function listOutbox(opts: OutboxQuery = {}): OutboxItem[] {
  const w = outboxWhere(opts);
  const sql = `SELECT o.* FROM outbox o ${w.join ? "JOIN leads l ON l.id = o.lead_id" : ""} ${w.sql} ORDER BY o.due_at ${
    opts.order === "due_asc" ? "ASC" : "DESC"
  }${pageSql(opts.limit, opts.offset)}`;
  return (db().prepare(sql).all(...w.args) as Row[]).map(toItem);
}

/** listOutbox と同じ条件での件数（ページ送り・バッジ用）。 */
export function countOutbox(opts: OutboxQuery = {}): number {
  const w = outboxWhere(opts);
  const sql = `SELECT COUNT(*) AS n FROM outbox o ${w.join ? "JOIN leads l ON l.id = o.lead_id" : ""} ${w.sql}`;
  return Number((db().prepare(sql).get(...w.args) as Row).n) || 0;
}

/** 状態ごとの件数（タブのバッジ用）。 */
export function countOutboxByStatus(opts: Omit<OutboxQuery, "status" | "statuses"> = {}): Record<OutboxStatus, number> {
  const w = outboxWhere(opts);
  const rows = db()
    .prepare(`SELECT o.status AS k, COUNT(*) AS n FROM outbox o ${w.join ? "JOIN leads l ON l.id = o.lead_id" : ""} ${w.sql} GROUP BY o.status`)
    .all(...w.args) as Row[];
  const out: Record<OutboxStatus, number> = { draft: 0, approved: 0, sent: 0, skipped: 0 };
  for (const r of rows) out[s(r.k) as OutboxStatus] = Number(r.n) || 0;
  return out;
}

const LEAD_COLS = ["id", "business_id", "company", "contact_name", "email", "phone", "line_id", "source", "status", "stage", "stage_entered_at", "notes", "lost_reason", "unsubscribed", "meta", "created_at"];
const LEAD_SELECT = LEAD_COLS.map((c) => `l.${c} AS l__${c}`).join(", ");

/**
 * 配信アイテムとそのリードを1回のクエリで読む（アイテムごとに getLead する N+1 を避ける）。
 * リードが削除済みのアイテムは含まれない。
 */
export function listOutboxWithLeads(opts: OutboxQuery = {}): { item: OutboxItem; lead: Lead }[] {
  const w = outboxWhere(opts);
  const sql = `SELECT o.*, ${LEAD_SELECT} FROM outbox o JOIN leads l ON l.id = o.lead_id ${w.sql} ORDER BY o.due_at ${
    opts.order === "due_asc" ? "ASC" : "DESC"
  }${pageSql(opts.limit, opts.offset)}`;
  return (db().prepare(sql).all(...w.args) as Row[]).map((r) => {
    const lr: Row = {};
    for (const c of LEAD_COLS) lr[c] = r[`l__${c}`];
    return { item: toItem(r), lead: toLead(lr) };
  });
}

export function getOutboxItem(id: string): OutboxItem | null {
  const r = db().prepare("SELECT * FROM outbox WHERE id=?").get(id) as Row | undefined;
  return r ? toItem(r) : null;
}

export function setOutboxStatus(id: string, status: OutboxStatus) {
  const item = getOutboxItem(id);
  if (!item) return;
  const sentAt = status === "sent" ? new Date().toISOString() : null;
  db().prepare("UPDATE outbox SET status=?, sent_at=COALESCE(?, sent_at) WHERE id=?").run(status, sentAt, id);
  if (status === "sent") {
    logActivity(item.leadId, `${item.stepKey} を送信／実施済みに記録（${item.channel}）`);
  }
}

export function updateOutboxText(id: string, subject: string, body: string) {
  db().prepare("UPDATE outbox SET subject=?, body=? WHERE id=?").run(subject, body, id);
}

/* --------------------------- automation tick --------------------------- */

const DAY = 86_400_000;

/**
 * 期日が来たステップのドラフトを生成する（リードごとに1回1件まで）。
 * asOf を未来にずらすと、時間経過のシミュレーションができる。
 */
export function runTick(asOf: Date = new Date(), scope?: { importJob?: string; firstEmails?: ReadonlySet<string> }): { created: number; leads: number } {
  const d = db();
  const active = (d.prepare("SELECT * FROM leads WHERE stage IN ('A','B','C') AND unsubscribed=0").all() as Row[]).map(toLead)
    .filter(l => (!scope?.importJob || l.meta.importJob === scope.importJob)
      && (!scope?.firstEmails || (scope.firstEmails.has(l.id) && l.stage === "A" && l.status === "new" && l.email.trim())));
  // 性能: 対象リードの既存ステップは1回のクエリでまとめて読み、INSERT は使い回しの文で1つのトランザクションにまとめる
  // （リードごとの SELECT と1件ずつのコミットで、2万件に1分以上かかっていた）。1回の tick で1リード1件までなので、先読みしても結果は同じ。
  const existingByLead = new Map<string, Set<string>>();
  const existingRows = d
    .prepare("SELECT o.lead_id, o.step_key FROM outbox o JOIN leads l ON l.id = o.lead_id WHERE l.stage IN ('A','B','C') AND l.unsubscribed=0")
    .all() as Row[];
  for (const r of existingRows) {
    const id = s(r.lead_id);
    let set = existingByLead.get(id);
    if (!set) existingByLead.set(id, (set = new Set()));
    set.add(s(r.step_key));
  }
  const insertOutbox = d.prepare(
    `INSERT INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
     VALUES (?,?,?,?,?,?,?,?, ?, ?, ?)`,
  );
  const insertActivity = d.prepare("INSERT INTO activities (id, lead_id, text, created_at) VALUES (?,?,?,?)");
  const ownTx = !d.isTransaction; // 呼び出し側が既にトランザクション中ならそのまま乗る
  if (ownTx) d.exec("BEGIN");
  let created = 0;
  const settings = getSettings(); // 事業ごとのゴール（注文リンク・予約リンクの出し分け）。1回だけ読む
  try {
    for (const lead of active) {
      const biz = getBusiness(lead.businessId);
      if (!biz || lead.stage === "done") continue;
      // 注文済みの相手には Stage A（アポ獲得・注文の売り込み）を続けない
      if (lead.stage === "A" && lead.meta.firstOrderAt) continue;
      const steps = stepsFor(lead.stage);
      const existing = existingByLead.get(lead.id);
      const base = new Date(lead.stageEnteredAt).getTime();
      const next = steps.find((st) => !existing?.has(st.key) && base + st.dayOffset * DAY <= asOf.getTime());
      if (!next) continue;

      const channel: Channel = next.channel === "call" ? "call" : pickChannel(biz.primaryChannel, lead);
      if (channel === "email" && !lead.email.trim() && lead.meta.permitNo) continue;
      if (scope?.firstEmails && (next.purpose !== "first_contact" || channel !== "email")) continue;
      // フォームは初回ご案内の1回だけ（同じ会社のフォームへ繰り返し送らない）。それ以外の配信ステップは飛ばし、架電につなぐ。
      const unreachable = channel === "form" && next.purpose !== "first_contact";
      // Stage C は他事業のフック商材をローテーション（C1,C2,C3 で別商材）
      let offer = undefined;
      if (next.stage === "C") {
        const targets = crossSellTargets(biz.id);
        const idx = steps.findIndex((x) => x.key === next.key);
        offer = targets[(idx + hash(lead.id)) % targets.length];
      }
      // 予約リンク（アポ・予約）と注文／価格表の計測リンク（注文がゴールの事業）。Stage C は他事業の提案なので入れない
      const links = next.stage !== "C" ? goalLinks(lead.id, biz.id, asOf, settings) : undefined;
      const invite = biz.primaryChannel === "line" && (channel === "email" || channel === "form") && next.stage !== "C" ? lineInviteText(lead.id) : "";
      const draft = buildDraft({
        business: agriOffer(directOffer(biz, lead.meta.product), lead.meta.type, lead.company),
        offer,
        company: lead.company,
        contactName: lead.contactName,
        step: next,
        channel,
        bookingLink: links?.bookingLink,
        invite,
        goal: links?.goal,
        orderLink: links?.orderLink,
        priceLink: links?.priceLink,
        conversionLabel: links?.label,
      });
      const dueAt = new Date(base + next.dayOffset * DAY).toISOString();
      insertOutbox.run(randomUUID(), lead.id, next.key, next.stage, channel, offer?.id ?? null, draft.subject, draft.body, unreachable ? "skipped" : "draft", dueAt, asOf.toISOString());
      insertActivity.run(
        randomUUID(),
        lead.id,
        unreachable ? `${next.key}「${next.label}」はメール未取得のためスキップ（フォーム送信は初回のみ）` : `${next.key}「${next.label}」のドラフトを生成`,
        asOf.toISOString(),
      );
      created++;
    }
  } finally {
    // 途中で例外が出ても、それまでに作った分は残す（1件ずつコミットしていた従来と同じ）。例外はそのまま呼び出し側へ。
    if (ownTx && d.isTransaction) d.exec("COMMIT");
  }
  return { created, leads: active.length };
}

/**
 * 配信チャネルの決定。メール主体の事業でメールが無く、問い合わせフォームが分かっていればフォーム。
 * フォームが使えない（CAPTCHA・営業お断り等）と判定済みならメールのまま（レビューで止まり、架電で補う）。
 */
function pickChannel(primary: Channel, lead: Lead): Channel {
  if (primary === "line") {
    // LINE は友だち連携済み（userId あり）の人にだけ自動で送れる。未連携ならメール→フォームで接触し、LINE友だち追加を案内
    if (isLineUserId(lead.lineId) && !lead.meta.lineBlocked) return "line";
    if (lead.email.trim()) return "email";
    const f = String(lead.meta.contactForm ?? "").trim();
    if (f && !lead.meta.formBlocked) return "form";
    return "line";
  }
  if (primary !== "email" || lead.email.trim()) return primary;
  const form = String(lead.meta.contactForm ?? "").trim();
  if (form && !lead.meta.formBlocked) return "form";
  return primary;
}

function hash(str: string): number {
  let h = 0;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

/* ------------------------------- 集計 ------------------------------- */

export interface BusinessStat {
  businessId: string;
  total: number;
  byStage: Record<"A" | "B" | "C" | "won", number>;
  pendingDrafts: number;
}

export function getBusinessStats(): BusinessStat[] {
  // 集計は SQL で（全リード・全ドラフトを JS に読み込まない）。並びは従来どおり「新しいリードがいる事業」から。
  const d = db();
  const rows = d
    .prepare(
      `SELECT business_id, COUNT(*) AS total, SUM(stage='A') AS A, SUM(stage='B') AS B, SUM(stage='C') AS C, SUM(status='won') AS won, MAX(created_at) AS latest
       FROM leads GROUP BY business_id ORDER BY latest DESC`,
    )
    .all() as Row[];
  const drafts = new Map(
    (d.prepare("SELECT l.business_id AS b, COUNT(*) AS n FROM outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status='draft' GROUP BY l.business_id").all() as Row[]).map(
      (r) => [s(r.b), Number(r.n) || 0],
    ),
  );
  return rows.map((r) => ({
    businessId: s(r.business_id),
    total: Number(r.total) || 0,
    byStage: { A: Number(r.A) || 0, B: Number(r.B) || 0, C: Number(r.C) || 0, won: Number(r.won) || 0 },
    pendingDrafts: drafts.get(s(r.business_id)) ?? 0,
  }));
}

/* ------------------------------- デモ ------------------------------- */

export function seedDemo() {
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const demo: Parameters<typeof createLead>[0][] = [
    { businessId: "oa", company: "株式会社サンプル商事", contactName: "山田", email: "yamada@example.com", source: "展示会", at: ago(6) },
    { businessId: "oa", company: "鈴木工業", contactName: "鈴木", phone: "03-0000-0000", source: "テレアポ", at: ago(1) },
    { businessId: "agency", company: "ABC販売", contactName: "佐藤", email: "sato@example.com", source: "紹介", at: ago(3) },
    { businessId: "web", company: "田中デザイン", contactName: "田中", email: "tanaka@example.com", source: "問い合わせ", at: ago(10) },
    { businessId: "food", company: "ヤマト運輸 営業所", contactName: "幹事 高橋", lineId: "takahashi_line", source: "近隣", at: ago(4) },
    { businessId: "sports", company: "株式会社ヘルスケア工房", contactName: "人事 中村", email: "nakamura@example.com", source: "健康経営セミナー", at: ago(2) },
  ];
  for (const x of demo) createLead(x);
  runTick();
}

/* --------------------------- ゲームHUD（世界ごとの成長） --------------------------- */

export interface WorldStats {
  leads: number;
  drafts: number;
  sent: number;
  won: number;
  xp: number;
  level: number;
  levelProgress: number; // 0-100
  rank: "C" | "B" | "A" | "S";
  streak: number; // 連続活動日数（今日を含む）
}

const RANKS: WorldStats["rank"][] = ["C", "B", "A", "S"];

interface WorldCounts {
  leads: number;
  won: number;
  items: number;
  sent: number;
  drafts: number;
  days: Set<string>;
}

const emptyCounts = (): WorldCounts => ({ leads: 0, won: 0, items: 0, sent: 0, drafts: 0, days: new Set() });

function toWorldStats(c: WorldCounts, bonus=0): WorldStats {
  const xp = c.leads * 3 + c.items + c.sent * 5 + c.won * 50 + bonus;
  const level = Math.floor(xp / 40) + 1;
  let streak = 0;
  for (let i = 0; ; i++) {
    const day = new Date(Date.now() - i * DAY).toISOString().slice(0, 10);
    if (c.days.has(day)) streak++;
    else if (i === 0) continue;
    else break;
  }
  return {
    leads: c.leads,
    drafts: c.drafts,
    sent: c.sent,
    won: c.won,
    xp,
    level,
    levelProgress: Math.round(((xp % 40) / 40) * 100),
    rank: RANKS[Math.min(RANKS.length - 1, Math.floor((level - 1) / 3))],
    streak,
  };
}

/**
 * 全事業ぶんの WorldStats を1回の集計でまとめて作る（ワールド選択画面用。事業ごとに getWorldStats を繰り返さない）。
 * total は getWorldStats()（全体）と同じ値、byBusiness.get(id) は getWorldStats(id) と同じ値。
 */
export function getAllWorldStats(): { total: WorldStats; byBusiness: Map<string, WorldStats> } {
  const d = db();
  const counts = new Map<string, WorldCounts>();
  const get = (id: string) => {
    let c = counts.get(id);
    if (!c) counts.set(id, (c = emptyCounts()));
    return c;
  };
  const total = emptyCounts();
  for (const r of d.prepare("SELECT business_id AS b, COUNT(*) AS n, SUM(status='won') AS won FROM leads GROUP BY business_id").all() as Row[]) {
    const c = get(s(r.b));
    c.leads = Number(r.n) || 0;
    c.won = Number(r.won) || 0;
  }
  for (const r of d
    .prepare(
      "SELECT l.business_id AS b, COUNT(*) AS n, SUM(o.status='sent') AS sent, SUM(o.status='draft') AS drafts FROM outbox o JOIN leads l ON l.id = o.lead_id GROUP BY l.business_id",
    )
    .all() as Row[]) {
    const c = get(s(r.b));
    c.items = Number(r.n) || 0;
    c.sent = Number(r.sent) || 0;
    c.drafts = Number(r.drafts) || 0;
  }
  for (const r of d
    .prepare(
      `SELECT DISTINCT l.business_id AS b, substr(o.sent_at, 1, 10) AS day FROM outbox o JOIN leads l ON l.id = o.lead_id
       WHERE o.status='sent' AND o.sent_at IS NOT NULL AND o.sent_at != ''`,
    )
    .all() as Row[])
    get(s(r.b)).days.add(s(r.day));
  for (const c of counts.values()) {
    total.leads += c.leads;
    total.won += c.won;
    total.items += c.items;
    total.sent += c.sent;
    total.drafts += c.drafts;
    for (const x of c.days) total.days.add(x);
  }
  const bonuses=new Map<string,number>();
  let sum=0;
  for(const row of d.prepare("SELECT business_id,SUM(points) AS xp FROM gear_points GROUP BY business_id").all()){
    const id=String(row.business_id);
    get(id);
    bonuses.set(id,Number(row.xp));
    sum+=Number(row.xp);
  }
  return { total: toWorldStats(total,sum), byBusiness: new Map([...counts].map(([id, c]) => [id, toWorldStats(c,bonuses.get(id))])) };
}

/** 経験値: リード登録3 / 承認待ちドラフト生成1 / 送信・実施5 / 成約50。事業ごとに計算する。 */
export function getWorldStats(businessId?: string): WorldStats {
  // 集計は SQL で（全リード・全配信を JS に読み込まない）。数え方は従来と同じ: 存在するリードに紐づく配信だけ。
  const d = db();
  const bw = businessId ? "WHERE l.business_id = ?" : "";
  const bargs = businessId ? [businessId] : [];
  const lr = d.prepare(`SELECT COUNT(*) AS n, SUM(l.status='won') AS won FROM leads l ${bw}`).get(...bargs) as Row;
  const or = d
    .prepare(`SELECT COUNT(*) AS n, SUM(o.status='sent') AS sent, SUM(o.status='draft') AS drafts FROM outbox o JOIN leads l ON l.id = o.lead_id ${bw}`)
    .get(...bargs) as Row;
  const c = emptyCounts();
  c.leads = Number(lr.n) || 0;
  c.won = Number(lr.won) || 0;
  c.items = Number(or.n) || 0;
  c.sent = Number(or.sent) || 0;
  c.drafts = Number(or.drafts) || 0;
  const dayRows = d
    .prepare(
      `SELECT DISTINCT substr(o.sent_at, 1, 10) AS day FROM outbox o JOIN leads l ON l.id = o.lead_id
       WHERE o.status='sent' AND o.sent_at IS NOT NULL AND o.sent_at != '' ${businessId ? "AND l.business_id = ?" : ""}`,
    )
    .all(...bargs) as Row[];
  for (const r of dayRows) c.days.add(s(r.day));
  return toWorldStats(c,bonusXp(businessId));
}

/** 事業の WorldStats（未登録の事業は空の値）。 */
export function worldStatsOf(all: ReturnType<typeof getAllWorldStats>, businessId: string): WorldStats {
  return all.byBusiness.get(businessId) ?? toWorldStats(emptyCounts());
}

/* ------------------------ とことん871 候補の取り込み ------------------------ */

interface TokotonLead {
  company: string;
  area: string;
  city: string;
  type: string;
  brand: string;
  evidence: string;
  source_url: string;
  phone: string;
  contact: string;
  score: number;
  rank: string;
  status: string;
  action: string;
}

/**
 * 既存「とことん871 AI営業オフィス」の候補を精肉ワールドに取り込む（同名は重複登録しない）。
 * 取り込んだ候補は「公式確認前」。実在・連絡先は人が確認してから営業に使う。
 */
export function importTokotonLeads(data: { leads: TokotonLead[] }): number {
  const exists = new Set(listLeads({ businessId: "meat" }).map((l) => l.company));
  let n = 0;
  for (const x of data.leads) {
    if (exists.has(x.company)) continue;
    const lead = createLead({
      businessId: "meat",
      company: x.company,
      phone: x.phone,
      source: "とことん871 AI営業オフィス",
      notes: `提案角度: ${x.action}`,
      meta: {
        area: x.area,
        city: x.city,
        type: x.type,
        brand: x.brand,
        evidence: x.evidence,
        sourceUrl: x.source_url,
        contactRoute: x.contact,
        score: x.score,
        rank: x.rank,
        verified: "no",
      },
    });
    if (x.status === "商談化") setStatus(lead.id, "appointed");
    n++;
  }
  return n;
}

/** そのワールド（事業）の直近の活動（お知らせ欄用） */
export function listBusinessActivities(businessId: string, limit = 7): (Activity & { company: string })[] {
  const rows = db()
    .prepare(
      `SELECT a.*, l.company AS company FROM activities a JOIN leads l ON l.id = a.lead_id
       WHERE l.business_id = ? ORDER BY a.created_at DESC LIMIT ?`,
    )
    .all(businessId, limit) as Row[];
  return rows.map((r) => ({ id: s(r.id), leadId: s(r.lead_id), text: s(r.text), createdAt: s(r.created_at), company: s(r.company) }));
}

/* ---------------------- キャラクター登録（ワールドごと） ---------------------- */

export interface CharacterRecord {
  id: string;
  businessId: string;
  replaces: string; // 置き換える既存6役のID。空なら追加メンバー
  name: string;
  role: string;
  tagline: string;
  rarity: "SSR" | "SR";
  move: string;
  stage: string;
  task: string;
  skills: { name: string; level: number }[];
  hasImage: boolean;
  updatedAt: string;
}

const toCharacter = (r: Row): CharacterRecord => {
  let skills: CharacterRecord["skills"] = [];
  try {
    skills = JSON.parse(s(r.skills));
  } catch {}
  return {
    id: s(r.id),
    businessId: s(r.business_id),
    replaces: s(r.replaces),
    name: s(r.name),
    role: s(r.role),
    tagline: s(r.tagline),
    rarity: s(r.rarity) === "SSR" ? "SSR" : "SR",
    move: s(r.move),
    stage: s(r.stage),
    task: s(r.task),
    skills,
    hasImage: Number(r.has_image) === 1,
    updatedAt: s(r.updated_at),
  };
};

const CHAR_COLS = "id, business_id, replaces, name, role, tagline, rarity, move, stage, task, skills, updated_at, (image IS NOT NULL) AS has_image";

export function listCharacters(businessId: string): CharacterRecord[] {
  return (db().prepare(`SELECT ${CHAR_COLS} FROM characters WHERE business_id=? ORDER BY created_at ASC`).all(businessId) as Row[]).map(toCharacter);
}

export function getCharacter(id: string): CharacterRecord | null {
  const r = db().prepare(`SELECT ${CHAR_COLS} FROM characters WHERE id=?`).get(id) as Row | undefined;
  return r ? toCharacter(r) : null;
}

export function getCharacterImage(id: string): { data: Uint8Array; mime: string } | null {
  const r = db().prepare("SELECT image, image_mime FROM characters WHERE id=? AND image IS NOT NULL").get(id) as { image: Uint8Array; image_mime: string } | undefined;
  return r ? { data: r.image, mime: r.image_mime } : null;
}

export interface CharacterInput {
  name: string;
  role: string;
  replaces: string;
  tagline: string;
  rarity: "SSR" | "SR";
  move: string;
  stage: string;
  task: string;
  skills: { name: string; level: number }[];
  image?: { data: Uint8Array; mime: string };
}

export function saveCharacter(businessId: string, input: CharacterInput, id?: string): string {
  const now = new Date().toISOString();
  const skills = JSON.stringify(input.skills);
  if (id && getCharacter(id)) {
    db()
      .prepare("UPDATE characters SET replaces=?, name=?, role=?, tagline=?, rarity=?, move=?, stage=?, task=?, skills=?, updated_at=? WHERE id=?")
      .run(input.replaces, input.name, input.role, input.tagline, input.rarity, input.move, input.stage, input.task, skills, now, id);
    if (input.image) db().prepare("UPDATE characters SET image=?, image_mime=? WHERE id=?").run(input.image.data, input.image.mime, id);
    return id;
  }
  const nid = randomUUID();
  db()
    .prepare(
      `INSERT INTO characters (id, business_id, replaces, name, role, tagline, rarity, move, stage, task, skills, image, image_mime, updated_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(nid, businessId, input.replaces, input.name, input.role, input.tagline, input.rarity, input.move, input.stage, input.task, skills, input.image?.data ?? null, input.image?.mime ?? "", now, now);
  return nid;
}

export function removeCharacter(id: string) {
  db().prepare("DELETE FROM characters WHERE id=?").run(id);
}

/* ---------------------- ワールドのサムネイル画像（差し替え） ---------------------- */

/** 画像を差し替えたワールドの更新時刻（キャッシュ回避用のバージョン）。未設定のワールドは含まれない。 */
export function listWorldArtVersions(): Record<string, string> {
  db().exec("CREATE TABLE IF NOT EXISTS world_art (business_id TEXT PRIMARY KEY, image BLOB NOT NULL, image_mime TEXT NOT NULL, updated_at TEXT NOT NULL)");
  const rows = db().prepare("SELECT business_id, updated_at FROM world_art").all() as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.business_id), s(r.updated_at)]));
}

export function getWorldArtImage(businessId: string): { data: Uint8Array; mime: string } | null {
  const r = db().prepare("SELECT image, image_mime FROM world_art WHERE business_id=?").get(businessId) as { image: Uint8Array; image_mime: string } | undefined;
  return r ? { data: r.image, mime: r.image_mime } : null;
}

export function saveWorldArt(businessId: string, data: Uint8Array, mime: string) {
  listWorldArtVersions(); // テーブルを確実に作る
  db()
    .prepare("INSERT INTO world_art (business_id, image, image_mime, updated_at) VALUES (?,?,?,?) ON CONFLICT(business_id) DO UPDATE SET image=excluded.image, image_mime=excluded.image_mime, updated_at=excluded.updated_at")
    .run(businessId, data, mime, new Date().toISOString());
}

export function clearWorldArt(businessId: string) {
  listWorldArtVersions();
  db().prepare("DELETE FROM world_art WHERE business_id=?").run(businessId);
}

/* -------------------- ワールド名の上書き（設定から変更） -------------------- */

export interface WorldOverride {
  title: string; // 和名（ポスター・ヘッダーの見出し）
  name: string; // 事業名
}

function ensureOverrides() {
  db().exec("CREATE TABLE IF NOT EXISTS world_overrides (business_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)");
}

export function listWorldOverrides(): Record<string, WorldOverride> {
  ensureOverrides();
  const rows = db().prepare("SELECT business_id, title, name FROM world_overrides").all() as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.business_id), { title: s(r.title), name: s(r.name) }]));
}

export function saveWorldOverride(businessId: string, title: string, name: string) {
  ensureOverrides();
  db()
    .prepare("INSERT INTO world_overrides (business_id, title, name, updated_at) VALUES (?,?,?,?) ON CONFLICT(business_id) DO UPDATE SET title=excluded.title, name=excluded.name, updated_at=excluded.updated_at")
    .run(businessId, title, name, new Date().toISOString());
}

export function clearWorldOverride(businessId: string) {
  ensureOverrides();
  db().prepare("DELETE FROM world_overrides WHERE business_id=?").run(businessId);
}
