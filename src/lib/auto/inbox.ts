/**
 * 受付エージェント（inbox）。
 * 1) IMAP が設定されていれば受信箱から直近の返信を取り込む（Message-ID で重複排除）
 * 2) 未処理の受信を Claude で意図分類（キー未設定・失敗時はキーワード判定）
 * 3) 意図に応じて動く: アポ登録＋確認返信ドラフト／質問への返信ドラフト／配信停止／失注／保留メモ
 * アポの計上は必ず store.ts の createAppointment() を通す。
 */
import { recordBounce } from "./mailboxes";
import { markPersonalized } from "./wr-checks";
import { randomUUID } from "node:crypto";
import { generateStructured, hasApiKey } from "../anthropic";
import { getBusiness } from "../businesses";
import { getLead, leadLabel, listLeads, logActivity, setStatus, setUnsubscribed, type Lead } from "../crm";
import { autoDb, createAppointment, type AgentResult } from "./store";
import { emitAppointmentEvent } from "./notify";
import { markOrderIntent, orderReplyLines } from "./orders";

/* ------------------------------- types ------------------------------- */

export type InboundIntent =
  | "appointment_yes"
  | "order_intent"
  | "interested_question"
  | "not_now"
  | "unsubscribe"
  | "negative"
  | "auto_reply"
  | "other";

export type InboundChannel = "email" | "line" | "phone" | "form";

export const INTENT_LABEL: Record<InboundIntent, string> = {
  appointment_yes: "アポOK",
  order_intent: "注文希望",
  interested_question: "興味・質問",
  not_now: "今は不要",
  unsubscribe: "配信停止",
  negative: "お断り",
  auto_reply: "自動返信・不在",
  other: "その他",
};

export const INBOUND_CHANNEL_LABEL: Record<InboundChannel, string> = {
  email: "メール",
  line: "LINE",
  phone: "電話",
  form: "フォーム",
};

export interface InboundMessage {
  id: string;
  messageId: string;
  leadId: string | null;
  company?: string;
  channel: string;
  fromAddr: string;
  subject: string;
  body: string;
  receivedAt: string;
  intent: InboundIntent | "";
  confidence: number;
  handled: boolean;
  replyOutboxId: string | null;
  action: string;
  summary: string;
  proposedAt: string | null;
  createdAt: string;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));

/* ------------------------------- schema ------------------------------- */

let extended = false;
/** store.ts の inbound_messages に、受付エージェント用の補助列を足す（既存契約は変えない）。 */
function db() {
  const d = autoDb();
  if (!extended) {
    for (const col of ["action TEXT NOT NULL DEFAULT ''", "summary TEXT NOT NULL DEFAULT ''", "proposed_at TEXT"]) {
      try {
        d.exec(`ALTER TABLE inbound_messages ADD COLUMN ${col}`);
      } catch {
        /* 既にある */
      }
    }
    extended = true;
  }
  return d;
}

const toMsg = (r: Row): InboundMessage => ({
  id: s(r.id),
  messageId: s(r.message_id),
  leadId: r.lead_id ? s(r.lead_id) : null,
  company: r.company != null ? s(r.company) : undefined,
  channel: s(r.channel),
  fromAddr: s(r.from_addr),
  subject: s(r.subject),
  body: s(r.body),
  receivedAt: s(r.received_at),
  intent: s(r.intent) as InboundIntent | "",
  confidence: Number(r.confidence) || 0,
  handled: Number(r.handled) === 1,
  replyOutboxId: r.reply_outbox_id ? s(r.reply_outbox_id) : null,
  action: s(r.action),
  summary: s(r.summary),
  proposedAt: r.proposed_at ? s(r.proposed_at) : null,
  createdAt: s(r.created_at),
});

export function listInbound(opts: { limit?: number; offset?: number; onlyUnhandled?: boolean } = {}): InboundMessage[] {
  const sql = `SELECT m.*, l.company FROM inbound_messages m LEFT JOIN leads l ON l.id=m.lead_id ${
    opts.onlyUnhandled ? "WHERE m.handled=0" : ""
  } ORDER BY m.received_at DESC LIMIT ${Math.max(1, Math.min(500, opts.limit ?? 100))} OFFSET ${Math.max(0, Math.floor(opts.offset ?? 0))}`;
  return (db().prepare(sql).all() as Row[]).map(toMsg);
}

export function getInbound(id: string): InboundMessage | null {
  const r = db().prepare("SELECT m.*, l.company FROM inbound_messages m LEFT JOIN leads l ON l.id=m.lead_id WHERE m.id=?").get(id) as
    | Row
    | undefined;
  return r ? toMsg(r) : null;
}

export function inboxStats(): { total: number; unhandled: number; byIntent: Record<string, number> } {
  const d = db();
  const total = Number((d.prepare("SELECT COUNT(*) AS n FROM inbound_messages").get() as Row).n) || 0;
  const unhandled = Number((d.prepare("SELECT COUNT(*) AS n FROM inbound_messages WHERE handled=0").get() as Row).n) || 0;
  const byIntent: Record<string, number> = {};
  for (const r of d.prepare("SELECT intent, COUNT(*) AS n FROM inbound_messages WHERE intent!='' GROUP BY intent").all() as Row[]) {
    byIntent[s(r.intent)] = Number(r.n) || 0;
  }
  return { total, unhandled, byIntent };
}

/* ----------------------------- lead match ----------------------------- */

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.co.jp", "ymail.ne.jp", "yahoo.com", "icloud.com", "me.com", "mac.com",
  "outlook.com", "outlook.jp", "hotmail.com", "hotmail.co.jp", "live.jp", "live.com", "msn.com", "docomo.ne.jp",
  "ezweb.ne.jp", "au.com", "softbank.ne.jp", "i.softbank.jp", "nifty.com", "biglobe.ne.jp", "ocn.ne.jp", "so-net.ne.jp",
]);

/** "名前 <a@b.jp>" → "a@b.jp"（小文字） */
export function extractAddress(from: string): string {
  const m = from.match(/<([^>]+)>/) ?? from.match(/([^\s<>"']+@[^\s<>"']+)/);
  return (m ? m[1] : from).trim().toLowerCase();
}

/** 差出人アドレスからリードを特定。完全一致 → 同一ドメイン（フリーメール除く・候補が1社のときだけ）。 */
export function matchLead(fromAddr: string): { lead: Lead; how: "email" | "domain" } | null {
  const addr = extractAddress(fromAddr);
  if (!addr.includes("@")) return null;
  const row = db().prepare("SELECT id FROM leads WHERE lower(trim(email))=? ORDER BY created_at DESC LIMIT 1").get(addr) as Row | undefined;
  if (row) {
    const lead = getLead(s(row.id));
    if (lead) return { lead, how: "email" };
  }
  const domain = addr.split("@")[1];
  if (!domain || FREEMAIL.has(domain)) return null;
  const rows = db().prepare("SELECT id, company FROM leads WHERE lower(trim(email)) LIKE ? ORDER BY created_at DESC").all(`%@${domain}`) as Row[];
  if (rows.length >= 1 && new Set(rows.map((r) => s(r.company))).size === 1) {
    const lead = getLead(s(rows[0].id));
    if (lead) return { lead, how: "domain" };
  }
  return null;
}

/* ------------------------------- storing ------------------------------- */

function storeInbound(input: {
  messageId: string;
  leadId: string | null;
  channel: string;
  fromAddr: string;
  subject: string;
  body: string;
  receivedAt: string;
}): string | null {
  const id = randomUUID();
  const res = db()
    .prepare(
      `INSERT OR IGNORE INTO inbound_messages (id, message_id, lead_id, channel, from_addr, subject, body, received_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      input.messageId,
      input.leadId,
      input.channel,
      input.fromAddr.slice(0, 300),
      input.subject.slice(0, 500),
      input.body.slice(0, 20_000),
      input.receivedAt,
      new Date().toISOString(),
    );
  return Number(res.changes) > 0 ? id : null;
}

/** IMAP 未設定でも、LINE・電話・メールで受けた返信を人が貼り付けて登録できる入口。 */
export function addManualInbound(input: {
  leadId?: string | null;
  fromAddr: string;
  subject: string;
  body: string;
  channel: InboundChannel | string;
}): string | null {
  const leadId = input.leadId && getLead(input.leadId) ? input.leadId : (matchLead(input.fromAddr)?.lead.id ?? null);
  return storeInbound({
    messageId: `manual-${randomUUID()}`,
    leadId,
    channel: input.channel || "email",
    fromAddr: input.fromAddr.trim(),
    subject: input.subject.trim(),
    body: input.body.trim(),
    receivedAt: new Date().toISOString(),
  });
}

/** 未特定の受信をリードに紐付け、未処理に戻す（再処理される）。 */
export function linkInboundLead(id: string, leadId: string) {
  if (!getLead(leadId)) return;
  db().prepare("UPDATE inbound_messages SET lead_id=?, handled=0, action='' WHERE id=?").run(leadId, id);
}

/* -------------------------------- IMAP -------------------------------- */

export function imapConfigured(): boolean {
  return Boolean(process.env.IMAP_HOST && process.env.IMAP_USER && process.env.IMAP_PASS);
}

/** 受信箱の直近（IMAP_SINCE_DAYS 日、既定7日）から最新 limit 件を取り込む。既読フラグは変更しない。 */
async function fetchImap(limit: number): Promise<{ fetched: number; stored: number; error?: string }> {
  if (!imapConfigured()) return { fetched: 0, stored: 0 };
  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const port = Number(process.env.IMAP_PORT) || 993;
  const secure = process.env.IMAP_SECURE ? process.env.IMAP_SECURE !== "false" : port === 993;
  const client = new ImapFlow({
    host: process.env.IMAP_HOST!,
    port,
    secure,
    auth: { user: process.env.IMAP_USER!, pass: process.env.IMAP_PASS! },
    logger: false,
  });
  const days = Math.max(1, Number(process.env.IMAP_SINCE_DAYS) || 7);
  const mailbox = process.env.IMAP_MAILBOX || "INBOX";
  const self = (process.env.MAIL_FROM || process.env.SMTP_USER || "").toLowerCase();
  let fetched = 0;
  let stored = 0;
  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailbox);
    try {
      const uids = await client.search({ since: new Date(Date.now() - days * 86_400_000) }, { uid: true });
      const pick = (uids || []).slice(-Math.max(1, limit));
      if (pick.length) {
        const msgs = await client.fetchAll(pick, { uid: true, envelope: true, source: true, internalDate: true }, { uid: true });
        for (const m of msgs) {
          fetched++;
          if (!m.source) continue;
          const parsed = await simpleParser(m.source);
          const fromAddr = parsed.from?.text ?? m.envelope?.from?.[0]?.address ?? "";
          if (self && extractAddress(fromAddr) === self) continue; // 自分の送信は除外
          const messageId = parsed.messageId || m.envelope?.messageId || `imap-${mailbox}-${m.uid}`;
          const body = (parsed.text || "").trim() || (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : "");
          const date = parsed.date ?? (m.internalDate ? new Date(m.internalDate) : new Date());
          const id = storeInbound({
            messageId,
            leadId: matchLead(fromAddr)?.lead.id ?? null,
            channel: "email",
            fromAddr,
            subject: parsed.subject ?? m.envelope?.subject ?? "",
            body: stripQuoted(body),
            receivedAt: date.toISOString(),
          });
          if (id) stored++;
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
    return { fetched, stored };
  } catch (e) {
    try {
      await client.logout();
    } catch {
      /* noop */
    }
    return { fetched, stored, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 返信本文から引用部（> 行・「〜wrote:」以降）を落とす。 */
function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^(On .+wrote:|.+(さん|様)が書きました|-{2,}\s*Original Message|-{2,}\s*元のメッセージ)/i.test(line.trim())) break;
    if (/^\d{4}[年/]\d{1,2}[月/]\d{1,2}日?.*(\d{1,2}:\d{2}).*<.+@.+>/.test(line.trim())) break;
    // Outlook 形式の引用ヘッダ（差出人: / From: / 送信日時: ...）以降は元メール
    if (/^(差出人|送信者|送信日時|From|Sent|Date)\s*[:：]/i.test(line.trim())) break;
    // こちらが付けた配信停止の案内・フッタ以降は引用（「配信停止」の語で誤判定しない）
    if (/^―{6,}$/.test(line.trim()) || /今後このようなご案内が不要な場合は/.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

/* ---------------------------- classification ---------------------------- */

interface Classification {
  intent: InboundIntent;
  confidence: number;
  proposedAt: string | null; // JST "YYYY-MM-DDTHH:mm"
  summary: string;
  replySubject: string;
  replyBody: string;
}

const INTENTS: InboundIntent[] = ["appointment_yes", "order_intent", "interested_question", "not_now", "unsubscribe", "negative", "auto_reply", "other"];

const CLASSIFY_SCHEMA = {
  type: "object" as const,
  properties: {
    intent: {
      type: "string",
      enum: INTENTS,
      description:
        "appointment_yes=会う・訪問・説明会参加に同意、または日時を指定/選択した。order_intent=注文・発注・購入・サンプル請求をしたいと伝えている（「注文します」「発注したい」等）。interested_question=興味がある・質問・資料希望。not_now=今は不要・時期を改めて。unsubscribe=配信停止・今後の連絡不要。negative=明確な断り・苦情。auto_reply=自動返信・不在通知。other=上記以外。",
    },
    confidence: { type: "number", description: "0〜1 の確信度" },
    proposed_datetime: {
      type: "string",
      description: "相手が指定・選択した面談日時（日本時間 YYYY-MM-DDTHH:mm）。無ければ空文字。",
    },
    summary: { type: "string", description: "返信内容の要約（日本語1文）" },
    reply_subject: { type: "string", description: "こちらから送る返信メールの件名（不要なら空文字）" },
    reply_body: {
      type: "string",
      description:
        "appointment_yes なら日時確認と当日の流れを伝える返信、interested_question なら質問への回答と面談日時候補2〜3案を添えた返信。それ以外は空文字。",
    },
  },
  required: ["intent", "confidence", "proposed_datetime", "summary", "reply_subject", "reply_body"],
};

function jstNow(): Date {
  return new Date(Date.now() + 9 * 3_600_000);
}
const pad = (n: number) => String(n).padStart(2, "0");

/** 「12月24日 14時」「12/24 14:00」等を JST の "YYYY-MM-DDTHH:mm" に。 */
export function parseJpDatetime(text: string): string | null {
  const t = text.normalize("NFKC");
  const m = t.match(/(?:(\d{4})[年/\-])?(\d{1,2})[月/](\d{1,2})日?(?:\s*[(（][^)）]*[)）])?\s*(?:(午前|午後)\s*)?(?:(\d{1,2})(?:[:時](\d{2})?分?)?)?/);
  if (!m || !m[2] || !m[3]) return null;
  const now = jstNow();
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = m[1] ? Number(m[1]) : now.getUTCFullYear();
  if (!m[1] && (month < now.getUTCMonth() + 1 || (month === now.getUTCMonth() + 1 && day < now.getUTCDate()))) year++;
  let hour = m[5] ? Number(m[5]) : 10;
  if (m[4] === "午後" && hour < 12) hour += 12;
  if (hour > 23) hour = 10;
  const min = m[6] ? Number(m[6]) : 0;
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(min)}`;
}

function heuristic(subject: string, body: string): Classification {
  const t = `${subject}\n${body}`.normalize("NFKC");
  const has = (re: RegExp) => re.test(t);
  let intent: InboundIntent = "other";
  if (has(/自動返信|自動応答|自動送信|不在のため|休暇|out of office|auto.?reply|automatic reply/i)) intent = "auto_reply";
  else if (has(/配信停止|配信を停止|配信不要|送らないで|送信しないで|今後.{0,10}(不要|ご遠慮|控え)|unsubscribe|停止してください|リストから削除/i))
    intent = "unsubscribe";
  else if (has(/結構です|必要ありません|お断り|見送り|検討しておりません|興味(は|が)?(ありません|ない)|迷惑|不要です|営業お断り/)) intent = "negative";
  else if (has(/(注文|発注|購入|サンプル(を)?(請求|希望))\s*(します|したい|させて|をお願い|お願いします|希望します|いたします|したく)/))
    intent = "order_intent";
  else if (
    has(/(日程|伺|面談|打ち合わせ|打合せ|お会い|候補|ご来社|訪問|説明会|オンライン).{0,30}(お願い|可能|大丈夫|空いて|でしたら|問題ありません|希望|参加)/) ||
    (parseJpDatetime(t) && has(/お願いします|大丈夫|可能|空いて|希望/))
  )
    intent = "appointment_yes";
  else if (has(/今は|時期|来期|来年|また改めて|落ち着いたら|検討中|検討します|タイミング/)) intent = "not_now";
  else if (has(/[?？]|教えて|資料|詳しく|いくら|料金|費用|価格|見積|興味/)) intent = "interested_question";
  return {
    intent,
    confidence: intent === "other" ? 0.3 : 0.55,
    proposedAt: intent === "appointment_yes" ? parseJpDatetime(t) : null,
    summary: `キーワード判定: ${INTENT_LABEL[intent]}`,
    replySubject: "",
    replyBody: "",
  };
}

async function classify(msg: InboundMessage, lead: Lead | null): Promise<Classification> {
  if (!hasApiKey()) return heuristic(msg.subject, stripQuoted(msg.body));
  const biz = lead ? getBusiness(lead.businessId) : undefined;
  const now = jstNow();
  const today = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}（${"日月火水木金土"[now.getUTCDay()]}）`;
  try {
    const r = await generateStructured<{
      intent: string;
      confidence: number;
      proposed_datetime: string;
      summary: string;
      reply_subject: string;
      reply_body: string;
    }>({
      system: [
        "あなたは日本の営業部門の受付担当です。見込み客から届いた返信を読み、意図を1つに分類し、必要ならこちらからの返信文の下書きを作ります。",
        "分類のルール: 面談・訪問・説明会への同意や日時の指定/選択は appointment_yes。迷ったら確信度を下げる。自動返信・不在通知は auto_reply。",
        "返信文のルール: 丁寧で簡潔な日本語のビジネスメール。事実・価格・条件を新たに作らない（不明な点は『担当より確認してご連絡します』とする）。",
        "日時候補は今日以降の平日 10:00〜17:00 から2〜3案。署名には送信者名を使う。",
        "classify_reply ツールで結果を返してください。",
      ].join("\n"),
      userContent: [
        `今日: ${today}（日本時間）`,
        biz
          ? `事業: ${biz.name}\n提供価値: ${biz.offering}\nゴール: ${biz.cta}\n送信者名: ${biz.sender}\n守るべきルール: ${biz.guardrails.join(" / ")}`
          : "事業: 不明（リード未特定）",
        lead ? `相手: ${lead.company} ${lead.contactName || ""}` : `差出人: ${msg.fromAddr}`,
        `チャネル: ${msg.channel}`,
        "",
        `件名: ${msg.subject}`,
        "本文:",
        stripQuoted(msg.body).slice(0, 6000),
      ].join("\n"),
      toolName: "classify_reply",
      toolDescription: "受信した返信の意図分類と返信下書きを記録する",
      inputSchema: CLASSIFY_SCHEMA,
      maxTokens: 2000,
    });
    const intent = (INTENTS as string[]).includes(r.intent) ? (r.intent as InboundIntent) : "other";
    const raw = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(r.proposed_datetime ?? "") ? r.proposed_datetime.slice(0, 16) : null;
    const dt = raw && validLocalDatetime(raw) ? raw : null;
    return {
      intent,
      confidence: Math.max(0, Math.min(1, Number(r.confidence) || 0)),
      proposedAt: dt,
      summary: r.summary ?? "",
      replySubject: r.reply_subject ?? "",
      replyBody: r.reply_body ?? "",
    };
  } catch {
    return heuristic(msg.subject, stripQuoted(msg.body));
  }
}

/* ------------------------------- actions ------------------------------- */

function fmtJp(dt: string | null): string {
  if (!dt) return "";
  const m = dt.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${Number(m[2])}月${Number(m[3])}日 ${m[4]}:${m[5]}` : dt;
}

function templateReply(intent: InboundIntent, lead: Lead, proposedAt: string | null, subject: string): { subject: string; body: string } {
  const biz = getBusiness(lead.businessId);
  const to = `${lead.company}\n${lead.contactName ? `${lead.contactName}様` : "ご担当者様"}`;
  const sign = biz?.sender ?? "営業担当";
  const re = subject ? (subject.startsWith("Re:") ? subject : `Re: ${subject}`) : `${biz?.cta ?? "お打ち合わせ"}の件`;
  if (intent === "order_intent") {
    const links = orderReplyLines(lead);
    return {
      subject: re,
      body: `${to}\n\nご返信いただきありがとうございます。ご注文のご意向、承りました。\n${
        links.length ? `お手続きは下記から承ります。\n\n${links.join("\n\n")}\n\nご不明点は、本メールにご返信ください。` : "担当より、ご注文の手順を折り返しご連絡いたします。"
      }\n\n${sign}`,
    };
  }
  if (intent === "appointment_yes") {
    return {
      subject: re,
      body: `${to}\n\nご返信いただきありがとうございます。\n${
        proposedAt ? `${fmtJp(proposedAt)}にて承知いたしました。` : "日程につきまして、ご都合のよい日時をお知らせいただけますと幸いです。"
      }\n当日は${biz?.cta ?? "お打ち合わせ"}として、要点を短くご説明いたします。\nご不明点がございましたら、本メールにご返信ください。\n\n${sign}`,
    };
  }
  return {
    subject: re,
    body: `${to}\n\nご返信いただきありがとうございます。\nお問い合わせの件、担当より詳しくご説明いたします。\n少しお時間をいただけましたら、資料をもとにご案内いたします。\nご都合のよい日時をいくつかお知らせいただけますでしょうか。\n\n${sign}`,
  };
}

/** 返信ドラフトを配信キューに入れる（承認待ち）。UNIQUE(lead_id, step_key) なので受信IDから step_key を作る。 */
function insertReplyDraft(msg: InboundMessage, lead: Lead, subject: string, body: string): string | null {
  const id = randomUUID();
  const now = new Date().toISOString();
  const channel = msg.channel === "line" ? "line" : "email";
  const res = db()
    .prepare(
      `INSERT OR IGNORE INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
       VALUES (?,?,?, 'B', ?, NULL, ?, ?, 'draft', ?, ?)`,
    )
    .run(id, lead.id, `R-${msg.id.slice(0, 8)}`, channel, subject.slice(0, 300), body, now, now);
  if (Number(res.changes) === 0) return null;
  markPersonalized(id, "template", "返信ドラフト（ライターの清書対象外）");
  logActivity(lead.id, "返信への回答ドラフトを作成（配信キューで承認）", now);
  return id;
}

/** 不達になったメールアドレスを使わないようにする（以後のメール下書きは「メール未登録」で止まり、フォーム／架電へ） */
function setLeadEmailBounced(leadId: string, addr: string) {
  const lead = getLead(leadId);
  if (!lead || lead.email.trim().toLowerCase() !== addr) return;
  const meta = { ...lead.meta, bouncedEmail: addr };
  db().prepare("UPDATE leads SET email='', meta=? WHERE id=?").run(JSON.stringify(meta), leadId);
  logActivity(leadId, `メール不達のため ${addr} を無効化（フォーム・架電で継続）`);
}

function markHandled(id: string, c: Classification | null, action: string, replyId: string | null = null) {
  db()
    .prepare(
      "UPDATE inbound_messages SET handled=1, intent=COALESCE(?, intent), confidence=COALESCE(?, confidence), summary=COALESCE(?, summary), proposed_at=COALESCE(?, proposed_at), action=?, reply_outbox_id=COALESCE(?, reply_outbox_id) WHERE id=?",
    )
    .run(c?.intent ?? null, c?.confidence ?? null, c?.summary ?? null, c?.proposedAt ?? null, action, replyId, id);
}

/** 1件を分類して行動する。戻り値は実施内容の日本語1行。 */
/** "YYYY-MM-DDTHH:mm" が実在する日時か（13月・25時などを弾く） */
function validLocalDatetime(v: string): boolean {
  const [d, t] = v.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const x = new Date(Date.UTC(y, mo - 1, da, h, mi));
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === da && x.getUTCHours() === h && x.getUTCMinutes() === mi;
}

/** アポ自動登録に必要な確信度（AI判定時）。下回るものは「質問」として人が確認する。 */
const APPT_MIN_CONFIDENCE = 0.6;

/** 不達通知（バウンス）か。送信者・件名で判定し、不達になった宛先アドレスを本文から拾う。 */
export function detectBounce(fromAddr: string, subject: string, body: string): { bounced: string[] } | null {
  const from = fromAddr.toLowerCase();
  const isDaemon = /mailer-daemon|postmaster|mail delivery (subsystem|system)/.test(from);
  const isSubject = /undeliver|delivery status notification|delivery failure|returned mail|failure notice|mail delivery failed|配信不能|未配信|配信エラー|送信エラー|宛先不明/i.test(subject);
  if (!isDaemon && !isSubject) return null;
  const own = new Set([(process.env.MAIL_FROM ?? "").toLowerCase(), from]);
  const found = new Set<string>();
  const re = /(?:final-recipient:\s*rfc822;\s*|original-recipient:\s*rfc822;\s*|<|\s|^)([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gim;
  for (const m of body.matchAll(re)) {
    const a = m[1].toLowerCase();
    if (own.has(a) || /mailer-daemon|postmaster/.test(a)) continue;
    found.add(a);
  }
  return { bounced: [...found].slice(0, 5) };
}

export async function processOne(id: string): Promise<{ intent: InboundIntent; action: string; appointment: boolean } | null> {
  const msg = getInbound(id);
  if (!msg) return null;
  // 不達通知: 送信ボックスの失敗として記録（自動停止に効く）し、該当リードのメールを無効扱いにする
  const bounce = detectBounce(msg.fromAddr, msg.subject, msg.body);
  if (bounce) {
    const leads: string[] = [];
    for (const addr of bounce.bounced) {
      recordBounce(addr, `不達: ${msg.subject}`.slice(0, 200));
      const hit = matchLead(addr);
      if (hit?.how === "email") {
        setLeadEmailBounced(hit.lead.id, addr);
        leads.push(hit.lead.company);
      }
    }
    const action = `不達通知（${bounce.bounced.join(", ") || "宛先不明"}）${leads.length ? ` → ${leads.join("・")} のメールを無効化` : ""}`;
    markHandled(id, null, action);
    return { intent: "other", action, appointment: false };
  }
  const lead = msg.leadId ? getLead(msg.leadId) : null;
  const c = await classify(msg, lead);
  // AI判定は確信度で、キーワード判定は具体的な日時が読み取れたかで、アポ自動登録の可否を決める
  const byKeywords = /^キーワード判定/.test(c.summary ?? "");
  const unsure = byKeywords ? !c.proposedAt : c.confidence > 0 && c.confidence < APPT_MIN_CONFIDENCE;
  if (c.intent === "appointment_yes" && unsure) {
    c.intent = "interested_question";
    c.summary = `（アポか判断が曖昧なため要確認）${c.summary ?? ""}`;
  }
  if (!lead) {
    const action = "リード未特定（画面で紐付けると再処理します）";
    markHandled(id, c, action);
    return { intent: c.intent, action, appointment: false };
  }
  const head = `返信受信（${INBOUND_CHANNEL_LABEL[msg.channel as InboundChannel] ?? msg.channel}）: ${INTENT_LABEL[c.intent]}`;
  let action = "";
  let replyId: string | null = null;
  let appointment = false;
  switch (c.intent) {
    case "appointment_yes": {
      const appt = createAppointment({
        leadId: lead.id,
        source: msg.channel === "line" ? "line" : msg.channel === "form" ? "form" : "email_reply",
        scheduledAt: c.proposedAt,
        notes: c.summary || msg.subject,
      });
      appointment = Boolean(appt);
      emitAppointmentEvent("created", appt?.id);
      const t = c.replyBody ? { subject: c.replySubject || `Re: ${msg.subject}`, body: c.replyBody } : templateReply(c.intent, lead, c.proposedAt, msg.subject);
      replyId = insertReplyDraft(msg, lead, t.subject, t.body);
      action = `アポ登録${c.proposedAt ? `（${fmtJp(c.proposedAt)}）` : "（日時未定）"}＋確認返信ドラフト`;
      break;
    }
    case "order_intent": {
      markOrderIntent(lead.id, c.summary);
      let t = c.replyBody ? { subject: c.replySubject || `Re: ${msg.subject}`, body: c.replyBody } : templateReply(c.intent, lead, null, msg.subject);
      // AIの返信に注文リンクが無ければ足す（リンクは計測付き）
      const links = orderReplyLines(lead);
      const missing = links.filter((l) => !t.body.includes(l.split("\n").pop()!));
      if (c.replyBody && missing.length) t = { ...t, body: `${t.body.trim()}\n\n${missing.join("\n\n")}` };
      replyId = insertReplyDraft(msg, lead, t.subject, t.body);
      action = `注文希望を記録＋${links.length ? "注文リンク付きの" : ""}返信ドラフトを作成（注文の記録は /orders）`;
      break;
    }
    case "interested_question": {
      logActivity(lead.id, `${head}${c.summary ? `（${c.summary}）` : ""}`);
      const t = c.replyBody ? { subject: c.replySubject || `Re: ${msg.subject}`, body: c.replyBody } : templateReply(c.intent, lead, null, msg.subject);
      replyId = insertReplyDraft(msg, lead, t.subject, t.body);
      action = "回答＋日程候補の返信ドラフトを作成";
      break;
    }
    case "unsubscribe":
      setUnsubscribed(lead.id, true);
      action = "配信停止を記録";
      break;
    case "negative":
      setStatus(lead.id, "lost", { lostReason: c.summary || "返信でお断り" });
      action = "失注に更新（Stage C へ）";
      break;
    case "not_now":
      logActivity(lead.id, `${head}${c.summary ? `（${c.summary}）` : ""}。時期を改めてフォロー`);
      action = "メモを残して保留";
      break;
    case "auto_reply":
      action = "自動返信のため対応なし";
      break;
    default:
      logActivity(lead.id, `${head}${c.summary ? `（${c.summary}）` : ""}。人の確認が必要`);
      action = "要確認（自動対応なし）";
  }
  markHandled(id, c, action, replyId);
  return { intent: c.intent, action, appointment };
}

/** 受付エージェント本体。IMAP 取り込み → 未処理を分類・対応。 */
export async function processInbox(opts: { limit: number } = { limit: 50 }): Promise<AgentResult> {
  const limit = Math.max(1, Math.min(200, opts.limit || 50));
  const imap = await fetchImap(limit);
  const pending = (db().prepare("SELECT id FROM inbound_messages WHERE handled=0 ORDER BY received_at ASC LIMIT ?").all(limit) as Row[]).map((r) =>
    s(r.id),
  );
  const tally: Record<string, number> = {};
  let appts = 0;
  const detail: { id: string; intent: string; action: string }[] = [];
  for (const id of pending) {
    const r = await processOne(id);
    if (!r) continue;
    tally[r.intent] = (tally[r.intent] ?? 0) + 1;
    if (r.appointment) appts++;
    detail.push({ id, intent: r.intent, action: r.action });
  }
  const parts = Object.entries(tally).map(([k, n]) => `${INTENT_LABEL[k as InboundIntent]}${n}`);
  const imapPart = imapConfigured() ? `IMAP取込${imap.stored}件${imap.error ? `（接続エラー: ${imap.error}）` : ""}・` : "";
  return {
    ok: !imap.error,
    count: detail.length,
    summary: `${imapPart}受信${detail.length}件を処理${parts.length ? `（${parts.join("・")}）` : ""}${appts ? `／アポ${appts}件登録` : ""}`,
    detail: { imap, items: detail },
  };
}

/* ------------------------------- calls ------------------------------- */

/** 架電の再コール予定を配信キューに入れる（不在・再架電指定）。 */
export function scheduleCallback(leadId: string, body: string, dueAt: string): string | null {
  const lead = getLead(leadId);
  if (!lead || lead.unsubscribed || lead.stage === "done") return null;
  const id = randomUUID();
  const now = new Date().toISOString();
  const stage = lead.stage === "A" || lead.stage === "B" || lead.stage === "C" ? lead.stage : "B";
  db()
    .prepare(
      `INSERT OR IGNORE INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
       VALUES (?,?,?,?, 'call', NULL, ?, ?, 'draft', ?, ?)`,
    )
    .run(id, leadId, `CB-${id.slice(0, 8)}`, stage, "再架電", body, dueAt, now);
  return id;
}

export function countCallbacks(leadId: string): number {
  return Number((db().prepare("SELECT COUNT(*) AS n FROM outbox WHERE lead_id=? AND step_key LIKE 'CB-%'").get(leadId) as Row).n) || 0;
}

/** JST の今日0時（ISO）。 */
export function todayStartJst(): string {
  const j = jstNow();
  return new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - 9 * 3_600_000).toISOString();
}

export function todayCallStats(): { total: number; byOutcome: Record<string, number> } {
  const rows = db().prepare("SELECT outcome, COUNT(*) AS n FROM call_logs WHERE created_at>=? GROUP BY outcome").all(todayStartJst()) as Row[];
  const byOutcome: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byOutcome[s(r.outcome)] = Number(r.n) || 0;
    total += Number(r.n) || 0;
  }
  return { total, byOutcome };
}

/** リード選択用（会社名順）。全件を返すので、画面では searchLeadOptions（/api/leads/search）を使う。 */
export function leadOptions(): { id: string; label: string; businessId: string }[] {
  return listLeads({ excludeDone: true })
    .map((l) => ({ id: l.id, label: leadLabel(l), businessId: l.businessId }))
    .sort((a, b) => a.label.localeCompare(b.label, "ja"));
}
