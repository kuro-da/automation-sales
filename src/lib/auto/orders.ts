/**
 * 注文（価格表・注文サイト経由の成果）。
 * - 事業ごとのゴール（store.ts の BusinessTarget.goal）が order / both の事業は、アポではなく（または、アポに加えて）注文を成果として数える。
 * - orderLink(leadId, kind) … 署名付きの計測リンク `/go/<token>`。開くとクリックを記録して注文サイト／価格表へ 302。
 * - recordOrder() … 注文の唯一の入口（手入力・Webhook・電話）。externalId で二重計上しない。
 *   初回注文で lead.meta.firstOrderAt を入れ、Stage A の未送信ドラフトを取り下げる（以後 A の売り込みは作らない）。
 *   「成約」にするのは明示したとき（won: true）だけ。
 * - receiveOrderWebhook() … /api/orders/webhook（共有シークレット ORDER_WEBHOOK_SECRET）。ref → メール → 電話 の順でリードを特定。
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { getBusiness } from "../businesses";
import { getLead, logActivity, setLeadMeta, setStatus, skipPendingStage, type Lead } from "../crm";
import { orderCta, PRICE_CTA } from "../sequences";
import { appUrl, bookingUrl, signPayload } from "./booking";
import { autoDb, getSettings, goalHasOrders, goalOf, monthStartJst, type AutoSettings, type GoalType } from "./store";
import { enqueueSuiteOrder } from "./suite";

/* ------------------------------- schema ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, lead_id TEXT, business_id TEXT NOT NULL, amount REAL,
        source TEXT NOT NULL, external_id TEXT, note TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_external ON orders(external_id) WHERE external_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_orders_biz_at ON orders(business_id, at);
      CREATE INDEX IF NOT EXISTS idx_orders_at ON orders(at);
      CREATE INDEX IF NOT EXISTS idx_orders_lead_at ON orders(lead_id, at);
      CREATE TABLE IF NOT EXISTS order_clicks (
        id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, business_id TEXT NOT NULL,
        target TEXT NOT NULL, at TEXT NOT NULL, ua_hash TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_order_clicks_biz_at ON order_clicks(business_id, at);
      CREATE INDEX IF NOT EXISTS idx_order_clicks_lead ON order_clicks(lead_id, target, at);
      CREATE INDEX IF NOT EXISTS idx_order_clicks_at ON order_clicks(at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));
const DAY = 86_400_000;

/* ------------------------------- links ------------------------------- */

export type OrderLinkKind = "order" | "price";
export const ORDER_TOKEN_DAYS = 90;

const b64 = (v: string) => Buffer.from(v).toString("base64url");
// 予約リンクと同じ秘密鍵だが、"go:" を付けて署名するので予約トークンとは互いに流用できない
const goSign = (payload: string) => signPayload(`go:${payload}`);

/** 署名付きトークン（base64url(leadId.o|p.有効期限秒) + "." + HMAC） */
export function makeOrderToken(leadId: string, kind: OrderLinkKind, now = new Date()): string {
  const exp = Math.floor((now.getTime() + ORDER_TOKEN_DAYS * DAY) / 1000);
  const payload = b64(`${leadId}.${kind === "price" ? "p" : "o"}.${exp}`);
  return `${payload}.${goSign(payload)}`;
}

export type OrderTokenCheck =
  | { ok: true; leadId: string; kind: OrderLinkKind; expired: boolean }
  | { ok: false; reason: "invalid" };

/** 署名を検証する。期限切れでも署名が正しければ ok（expired=true）。行き先は事業の公開URLなので、古いメールのリンクでも案内する。 */
export function verifyOrderToken(token: string, now = new Date()): OrderTokenCheck {
  const [payload, sig, extra] = String(token ?? "").split(".");
  if (!payload || !sig || extra !== undefined) return { ok: false, reason: "invalid" };
  const want = Buffer.from(goSign(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "invalid" };
  const m = Buffer.from(payload, "base64url").toString("utf8").match(/^(.+)\.([op])\.(\d+)$/);
  if (!m) return { ok: false, reason: "invalid" };
  return { ok: true, leadId: m[1], kind: m[2] === "p" ? "price" : "order", expired: Number(m[3]) * 1000 < now.getTime() };
}

/** 計測付きの注文／価格表リンク（文面に差し込む）。 */
export function orderLink(leadId: string, kind: OrderLinkKind, now = new Date()): string {
  return `${appUrl()}/go/${makeOrderToken(leadId, kind, now)}`;
}

/** 注文サイトに渡すリードの短い参照（?ref=）。Webhook でこの値からリードを引く。 */
export function leadRef(leadId: string): string {
  return leadId.slice(0, 13);
}

/** 行き先URLに utm_source / utm_campaign / ref を付ける（同名のパラメータが既にあれば上書きしない）。 */
export function buildTargetUrl(base: string, opts: { businessId: string; ref?: string }): string | null {
  let u: URL;
  try {
    u = new URL(base.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const add: [string, string | undefined][] = [
    ["utm_source", "mb_autopilot"],
    ["utm_campaign", opts.businessId],
    ["ref", opts.ref],
  ];
  for (const [k, v] of add) if (v && !u.searchParams.has(k)) u.searchParams.set(k, v);
  return u.toString();
}

/** 設定上の行き先（order は注文URL→無ければ価格表、price は価格表→無ければ注文URL）。 */
export function destinationFor(businessId: string, kind: OrderLinkKind, settings?: AutoSettings): string {
  const t = goalOf(businessId, settings);
  return (kind === "price" ? t.priceListUrl || t.orderUrl : t.orderUrl || t.priceListUrl).trim();
}

export interface GoalLinks {
  goal: GoalType;
  label: string;
  orderLink?: string;
  priceLink?: string;
  bookingLink?: string;
}

/**
 * 文面に入れるリンク一式（事業のゴールに応じて）。
 *  order/both … 注文URL・価格表URLが設定されていれば計測リンクを入れる。
 *  order で URL が未設定なら、従来どおり予約リンクで代替する（文面が行き止まりにならないように）。
 *  both はアポ用の予約リンクも入れる。appointment/reservation は予約リンクのみ（従来どおり）。
 */
export function goalLinks(leadId: string, businessId: string, now = new Date(), settings?: AutoSettings): GoalLinks {
  const t = goalOf(businessId, settings);
  const out: GoalLinks = { goal: t.goal, label: t.conversionLabel };
  // 外部の受信者はこのPCのループバックURLを開けない。
  if (/^https?:\/\/(?:localhost|127\.[\d.]+|\[::1\])(?=[:/]|$)/i.test(appUrl()) && process.env.DEMO_MODE !== "1") {
    if (businessId === "food") out.bookingLink = "https://yakiniku-senyo.media-b.com/reserve/";
    if (goalHasOrders(t.goal)) {
      if (/^https:\/\//i.test(t.orderUrl)) out.orderLink = t.orderUrl;
      if (/^https:\/\//i.test(t.priceListUrl)) out.priceLink = t.priceListUrl;
    }
    return out;
  }
  if (goalHasOrders(t.goal)) {
    if (t.orderUrl.trim()) out.orderLink = orderLink(leadId, "order", now);
    if (t.priceListUrl.trim()) out.priceLink = orderLink(leadId, "price", now);
  }
  const hasOrderLinks = Boolean(out.orderLink || out.priceLink);
  if (t.goal !== "order" || !hasOrderLinks) out.bookingLink = bookingUrl(leadId, now);
  return out;
}

/* ------------------------------- clicks ------------------------------- */

const BOT_UA = /bot|crawler|spider|preview|scanner|safelinks|proofpoint|mimecast|barracuda|headless|curl|wget|python-requests|go-http-client/i;

export type ClickResult =
  | { ok: true; url: string; leadId: string; kind: OrderLinkKind; recorded: boolean }
  | { ok: false; reason: "invalid" | "no_lead" | "no_url" };

/** /go/<token> を開かれたとき: クリックを記録して行き先URLを返す（メールのリンク検査・プレビューの自動アクセスは数えない）。 */
export function recordClick(token: string, opts: { ua?: string; now?: Date } = {}): ClickResult {
  const now = opts.now ?? new Date();
  const v = verifyOrderToken(token, now);
  if (!v.ok) return { ok: false, reason: "invalid" };
  const lead = getLead(v.leadId);
  if (!lead) return { ok: false, reason: "no_lead" };
  const dest = destinationFor(lead.businessId, v.kind);
  const url = dest ? buildTargetUrl(dest, { businessId: lead.businessId, ref: leadRef(lead.id) }) : null;
  if (!url) return { ok: false, reason: "no_url" };
  const ua = String(opts.ua ?? "");
  const recorded = !BOT_UA.test(ua);
  if (recorded) {
    const d = db();
    const at = now.toISOString();
    const first = !d.prepare("SELECT 1 FROM order_clicks WHERE lead_id=? AND target=? LIMIT 1").get(lead.id, v.kind);
    d.prepare("INSERT INTO order_clicks (id, lead_id, business_id, target, at, ua_hash) VALUES (?,?,?,?,?,?)").run(
      randomUUID(),
      lead.id,
      lead.businessId,
      v.kind,
      at,
      ua ? createHash("sha256").update(ua).digest("hex").slice(0, 16) : "",
    );
    if (first) logActivity(lead.id, v.kind === "price" ? "価格表のリンクを開きました" : "注文サイトのリンクを開きました", at);
  }
  return { ok: true, url, leadId: lead.id, kind: v.kind, recorded };
}

/** 期間内のクリック数（事業ごと。target 別と、開いたリード数）。 */
export function countClicksByBusiness(since: string): Record<string, { order: number; price: number; leads: number }> {
  const out: Record<string, { order: number; price: number; leads: number }> = {};
  for (const r of db()
    .prepare(
      `SELECT business_id AS b, SUM(CASE WHEN target='order' THEN 1 ELSE 0 END) AS o, SUM(CASE WHEN target='price' THEN 1 ELSE 0 END) AS p,
              COUNT(DISTINCT lead_id) AS l FROM order_clicks WHERE at>=? GROUP BY business_id`,
    )
    .all(since) as Row[])
    out[s(r.b)] = { order: Number(r.o) || 0, price: Number(r.p) || 0, leads: Number(r.l) || 0 };
  return out;
}

/* ------------------------------- orders ------------------------------- */

export type OrderSource = "order_site" | "manual" | "webhook" | "phone";

export const ORDER_SOURCE_LABEL: Record<OrderSource, string> = {
  order_site: "注文サイト",
  manual: "手入力",
  webhook: "Webhook連携",
  phone: "電話",
};

export interface Order {
  id: string;
  leadId: string | null;
  businessId: string;
  amount: number | null;
  source: OrderSource;
  externalId: string | null;
  note: string;
  at: string;
  createdAt: string;
  company?: string;
}

const toOrder = (r: Row): Order => ({
  id: s(r.id),
  leadId: r.lead_id ? s(r.lead_id) : null,
  businessId: s(r.business_id),
  amount: r.amount == null ? null : Number(r.amount),
  source: s(r.source) as OrderSource,
  externalId: r.external_id ? s(r.external_id) : null,
  note: s(r.note),
  at: s(r.at),
  createdAt: s(r.created_at),
  company: r.company != null ? s(r.company) : undefined,
});

export interface OrderInput {
  leadId?: string | null;
  businessId?: string;
  amount?: number | null;
  source: OrderSource;
  externalId?: string | null;
  note?: string;
  at?: string;
  /** 「成約」として扱う（リードを won にして全配信を止める）。明示したときだけ。 */
  won?: boolean;
}

export function getOrder(id: string): Order | null {
  const r = db().prepare("SELECT o.*, l.company FROM orders o LEFT JOIN leads l ON l.id=o.lead_id WHERE o.id=?").get(id) as Row | undefined;
  return r ? toOrder(r) : null;
}

/**
 * 注文を記録する（＝注文の月次カウントの唯一の入口）。externalId が同じなら二重登録せず既存を返す。
 * 事業はリードの事業、リード無しなら businessId（必須）。不正な事業なら null。
 */
export function recordOrder(input: OrderInput): { order: Order; created: boolean } | null {
  const d = db();
  const ext = input.externalId == null || String(input.externalId).trim() === "" ? null : String(input.externalId).trim().slice(0, 200);
  if (ext) {
    const dup = d.prepare("SELECT id FROM orders WHERE external_id=?").get(ext) as Row | undefined;
    if (dup) return { order: getOrder(s(dup.id))!, created: false };
  }
  const lead = input.leadId ? getLead(input.leadId) : null;
  const businessId = lead?.businessId ?? input.businessId ?? "";
  const biz = getBusiness(businessId);
  if (!biz || biz.draft) return null;
  const id = randomUUID();
  const at = input.at ?? new Date().toISOString();
  const amount = input.amount != null && Number.isFinite(Number(input.amount)) && Number(input.amount) >= 0 ? Number(input.amount) : null;
  const res = d
    .prepare("INSERT OR IGNORE INTO orders (id, lead_id, business_id, amount, source, external_id, note, at, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, lead?.id ?? null, businessId, amount, input.source, ext, (input.note ?? "").slice(0, 1000), at, new Date().toISOString());
  if (Number(res.changes) === 0 && ext) {
    const dup = d.prepare("SELECT id FROM orders WHERE external_id=?").get(ext) as Row | undefined;
    if (dup) return { order: getOrder(s(dup.id))!, created: false };
  }
  if (lead) afterOrder(lead, { at, amount, source: input.source, label: goalOf(businessId).conversionLabel, won: !!input.won });
  enqueueSuiteOrder(id); // 営業スイート（SUITE_URL があるときだけ・例外を投げない）
  return { order: getOrder(id)!, created: true };
}

function afterOrder(lead: Lead, o: { at: string; amount: number | null; source: OrderSource; label: string; won: boolean }) {
  const first = !lead.meta.firstOrderAt;
  const what = `${first ? `初回の${o.label || "注文"}` : "注文"}（${ORDER_SOURCE_LABEL[o.source] ?? o.source}${o.amount != null ? `・${o.amount.toLocaleString("ja-JP")}円` : ""}）`;
  setLeadMeta(lead.id, first ? { firstOrderAt: o.at, lastOrderAt: o.at } : { lastOrderAt: o.at });
  // 注文した相手にアポ獲得（Stage A）の売り込みは送らない
  if (first) skipPendingStage(lead.id, "A");
  logActivity(lead.id, `${what}を記録${first && lead.stage === "A" ? "。Stage A の未送信の案内を取り下げ" : ""}`, o.at);
  if (o.won && lead.status !== "won") setStatus(lead.id, "won");
}

export interface OrderQuery {
  businessId?: string;
  since?: string;
  limit?: number;
  offset?: number;
}

function orderWhere(q: OrderQuery): { sql: string; args: string[] } {
  const where: string[] = [];
  const args: string[] = [];
  if (q.businessId) (where.push("o.business_id=?"), args.push(q.businessId));
  if (q.since) (where.push("o.at>=?"), args.push(q.since));
  return { sql: where.length ? "WHERE " + where.join(" AND ") : "", args };
}

export function listOrders(q: OrderQuery = {}): Order[] {
  const w = orderWhere(q);
  const sql = `SELECT o.*, l.company FROM orders o LEFT JOIN leads l ON l.id=o.lead_id ${w.sql} ORDER BY o.at DESC LIMIT ${Math.max(
    1,
    Math.min(1000, q.limit ?? 100),
  )} OFFSET ${Math.max(0, Math.floor(q.offset ?? 0))}`;
  return (db().prepare(sql).all(...w.args) as Row[]).map(toOrder);
}

export function countOrders(q: OrderQuery = {}): number {
  const w = orderWhere(q);
  return Number((db().prepare(`SELECT COUNT(*) AS n FROM orders o ${w.sql}`).get(...w.args) as Row).n) || 0;
}

/** 今月（JST）の注文数。businessId 省略で全体。 */
export function countMonthOrders(businessId?: string, now = new Date()): number {
  return countOrders({ businessId, since: monthStartJst(now) });
}

/** 今月の注文数を事業ごとにまとめて数える。 */
export function countMonthOrdersByBusiness(now = new Date()): Record<string, number> {
  return countOrdersByBusiness(monthStartJst(now));
}

export function countOrdersByBusiness(since: string, until?: string): Record<string, number> {
  const rows = db()
    .prepare(`SELECT business_id AS b, COUNT(*) AS n FROM orders WHERE at>=?${until ? " AND at<?" : ""} GROUP BY business_id`)
    .all(...(until ? [since, until] : [since])) as Row[];
  return Object.fromEntries(rows.map((r) => [s(r.b), Number(r.n) || 0]));
}

/** 期間内の注文（件数・金額・注文したリード数）。 */
export function orderTotals(opts: { businessId?: string; since: string; until?: string }): { orders: number; amount: number; leads: number } {
  const where = ["at>=?"];
  const args: string[] = [opts.since];
  if (opts.until) (where.push("at<?"), args.push(opts.until));
  if (opts.businessId) (where.push("business_id=?"), args.push(opts.businessId));
  const r = db()
    .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS a, COUNT(DISTINCT lead_id) AS l FROM orders WHERE ${where.join(" AND ")}`)
    .get(...args) as Row;
  return { orders: Number(r.n) || 0, amount: Number(r.a) || 0, leads: Number(r.l) || 0 };
}

/** 期間内のクリック（開いた回数・開いたリード数）。 */
export function clickTotals(opts: { businessId?: string; since: string; until?: string }): { clicks: number; leads: number } {
  const where = ["at>=?"];
  const args: string[] = [opts.since];
  if (opts.until) (where.push("at<?"), args.push(opts.until));
  if (opts.businessId) (where.push("business_id=?"), args.push(opts.businessId));
  const r = db()
    .prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT lead_id) AS l FROM order_clicks WHERE ${where.join(" AND ")}`)
    .get(...args) as Row;
  return { clicks: Number(r.n) || 0, leads: Number(r.l) || 0 };
}

/* ------------------------------ order intent ------------------------------ */

/** 返信で「注文したい」と言われた（受付エージェントから）。人が対応するまで /orders に出す。 */
export function markOrderIntent(leadId: string, summary: string, at = new Date().toISOString()) {
  setLeadMeta(leadId, { orderIntentAt: at });
  logActivity(leadId, `注文希望の返信あり${summary ? `（${summary}）` : ""}。注文リンクを返信し、注文の記録を確認`, at);
}

/** 注文希望があって、まだ注文が記録されていないリード（新しい順）。 */
export function listOrderIntents(limit = 30): { id: string; company: string; businessId: string; at: string }[] {
  const rows = db()
    .prepare(
      `SELECT id, company, business_id, json_extract(meta,'$.orderIntentAt') AS at FROM leads
       WHERE json_extract(meta,'$.orderIntentAt') IS NOT NULL AND json_extract(meta,'$.firstOrderAt') IS NULL
       ORDER BY at DESC LIMIT ?`,
    )
    .all(Math.max(1, Math.min(200, limit))) as Row[];
  return rows.map((r) => ({ id: s(r.id), company: s(r.company), businessId: s(r.business_id), at: s(r.at) }));
}

/** 注文希望への返信の本文（リンク部分）。注文URL・価格表が無ければ空。 */
export function orderReplyLines(lead: Lead, now = new Date()): string[] {
  const g = goalLinks(lead.id, lead.businessId, now);
  const out: string[] = [];
  if (g.priceLink) out.push(`${PRICE_CTA}\n${g.priceLink}`);
  if (g.orderLink) out.push(`${orderCta(g.label)}\n${g.orderLink}`);
  return out;
}

/* ------------------------------- webhook ------------------------------- */

export interface OrderWebhookBody {
  email?: string;
  phone?: string;
  company?: string;
  ref?: string;
  amount?: number | string;
  orderId?: string | number;
  businessId?: string;
}

const digits = (v: string) => {
  let d = v.normalize("NFKC").replace(/\D/g, "");
  if (d.startsWith("81") && (d.length === 11 || d.length === 12)) d = "0" + d.slice(2);
  return d;
};

/** 注文の相手をリードに結び付ける: ref（注文リンクの ?ref=）→ メール → 電話番号（数字のみで比較）。 */
export function matchOrderLead(b: Pick<OrderWebhookBody, "ref" | "email" | "phone">): { lead: Lead; how: "ref" | "email" | "phone" } | null {
  const d = db();
  const ref = String(b.ref ?? "").trim();
  if (/^[A-Za-z0-9-]{8,64}$/.test(ref)) {
    // 主キーの範囲検索（索引が効く）。前方一致が1件に決まるときだけ採用する
    const rows = d.prepare("SELECT id FROM leads WHERE id>=? AND id<? LIMIT 2").all(ref, ref + "￿") as Row[];
    if (rows.length === 1) {
      const lead = getLead(s(rows[0].id));
      if (lead) return { lead, how: "ref" };
    }
  }
  const email = String(b.email ?? "").trim().toLowerCase();
  if (email.includes("@")) {
    const r = d.prepare("SELECT id FROM leads WHERE lower(trim(email))=? ORDER BY created_at DESC LIMIT 1").get(email) as Row | undefined;
    const lead = r ? getLead(s(r.id)) : null;
    if (lead) return { lead, how: "email" };
  }
  const phone = digits(String(b.phone ?? ""));
  if (phone.length >= 10) {
    const r = d
      .prepare(
        `SELECT id FROM leads WHERE phone!='' AND replace(replace(replace(replace(replace(replace(phone,'-',''),' ',''),'(',''),')',''),'+',''),'　','')=?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(phone) as Row | undefined;
    const lead = r ? getLead(s(r.id)) : null;
    if (lead) return { lead, how: "phone" };
  }
  return null;
}

const sha = (v: string) => createHash("sha256").update(v).digest();

/** 共有シークレットの照合（長さを揃えて定数時間で比較）。 */
export function checkWebhookSecret(given: string | null | undefined): "ok" | "unset" | "denied" {
  const want = process.env.ORDER_WEBHOOK_SECRET?.trim();
  if (!want) return "unset";
  if (!given) return "denied";
  return timingSafeEqual(sha(want), sha(String(given).trim())) ? "ok" : "denied";
}

/** POST /api/orders/webhook の本体（route は薄く、ここで検証・照合・記録する）。 */
export function receiveOrderWebhook(secret: string | null | undefined, raw: string): { status: number; body: Record<string, unknown> } {
  const auth = checkWebhookSecret(secret);
  if (auth === "unset") return { status: 503, body: { ok: false, message: "ORDER_WEBHOOK_SECRET が未設定です" } };
  if (auth === "denied") return { status: 401, body: { ok: false, message: "認証に失敗しました" } };
  let b: OrderWebhookBody;
  try {
    b = JSON.parse(raw) as OrderWebhookBody;
  } catch {
    return { status: 400, body: { ok: false, message: "JSON を読み取れません" } };
  }
  if (!b || typeof b !== "object") return { status: 400, body: { ok: false, message: "JSON オブジェクトを送ってください" } };
  const orderId = b.orderId == null ? "" : String(b.orderId).trim();
  if (!orderId) return { status: 422, body: { ok: false, message: "orderId は必須です（二重計上を防ぐため）" } };
  const hit = matchOrderLead(b);
  const businessId = hit?.lead.businessId ?? (typeof b.businessId === "string" ? b.businessId.trim() : "");
  if (!hit && !getBusiness(businessId)) {
    return { status: 422, body: { ok: false, message: "リードを特定できず、businessId も無効です" } };
  }
  const amount = b.amount == null || b.amount === "" ? null : Number(String(b.amount).replace(/[,，円¥\s]/g, ""));
  const note = [b.company ? `会社: ${String(b.company).slice(0, 100)}` : "", hit ? "" : `未特定（${[b.email, b.phone].filter(Boolean).join(" / ").slice(0, 120)}）`]
    .filter(Boolean)
    .join(" ");
  const r = recordOrder({
    leadId: hit?.lead.id ?? null,
    businessId,
    amount: Number.isFinite(amount as number) ? amount : null,
    source: "webhook",
    // 店舗（注文サイト）ごとに注文番号が重なり得るので事業IDを前に付ける
    externalId: `${businessId}:${orderId}`,
    note,
  });
  if (!r) return { status: 422, body: { ok: false, message: "事業が無効です" } };
  return {
    status: 200,
    body: { ok: true, orderId: r.order.id, created: r.created, matched: hit?.how ?? null, leadId: r.order.leadId },
  };
}

/** 画面用: 事業の注文設定の要約（URL が無ければ警告） */
export function orderSetupIssues(settings = getSettings()): string[] {
  const out: string[] = [];
  for (const [id, t] of Object.entries(settings.targets)) {
    const b = getBusiness(id);
    if (!b || b.draft || !t.enabled || !goalHasOrders(t.goal)) continue;
    if (!t.orderUrl.trim() && !t.priceListUrl.trim())
      out.push(`${b.name}: ゴールが「注文」ですが、注文URL・価格表URLが未設定です（文面は予約リンクで代替しています）。`);
  }
  return out;
}
