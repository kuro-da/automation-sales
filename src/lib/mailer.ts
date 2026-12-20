import nodemailer, { type SendMailOptions } from "nodemailer";
import { randomUUID } from "node:crypto";
import {
  accountsConfigError,
  getMailAccounts,
  isPoolMode,
  mailCapacityToday,
  pickBox,
  recordAttempt,
  recordResult,
  unsubUrl,
  type MailAccount,
} from "./auto/mailboxes";

/**
 * 自社メール送信（SMTP）。設定は .env.local のみで行い、パスワードは画面に出さない。
 * MAIL_MODE: dry（既定・送らず記録のみ）/ test（MAIL_TEST_TO にだけ送る）/ live（リード宛に実送信）
 * 送信ボックスは SMTP_*（#1）＋ MAIL_ACCOUNTS（追加分）。選び方・上限・慣らしは auto/mailboxes.ts。
 */
export type MailMode = "dry" | "test" | "live";

export interface MailConfig {
  mode: MailMode;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  fromName: string;
  replyTo: string;
  testTo: string;
  dailyLimit: number;
  footer: string[];
}

export function getMailConfig(): MailConfig {
  const e = process.env;
  const mode = e.CLOUD_PREVIEW === "1" ? "dry" : (e.MAIL_MODE ?? "dry").toLowerCase();
  return {
    mode: mode === "live" || mode === "test" ? mode : "dry",
    host: e.SMTP_HOST?.trim() ?? "",
    port: Number(e.SMTP_PORT) || 587,
    secure: e.SMTP_SECURE === "true",
    user: e.SMTP_USER?.trim() ?? "",
    pass: e.SMTP_PASS ?? "",
    from: e.MAIL_FROM?.trim() ?? "",
    fromName: e.MAIL_FROM_NAME?.trim() || "メディアブレイン 営業担当",
    replyTo: e.MAIL_REPLY_TO?.trim() ?? "",
    testTo: e.MAIL_TEST_TO?.trim() ?? "",
    // 単一アカウントは従来どおり MAIL_DAILY_LIMIT（既定30）。複数ボックス（MAIL_ACCOUNTS）なら本日の送信枠の合計（天井込み）
    dailyLimit: isPoolMode() ? mailCapacityToday().total : Number(e.MAIL_DAILY_LIMIT) || 30,
    footer: (e.MAIL_FOOTER ?? "").split("|").map((x) => x.trim()).filter(Boolean),
  };
}

/** 接続に必要な項目が揃っているか（揃っていない項目名を返す）。複数ボックスなら1つでも使えれば OK */
export function missingConfig(c: MailConfig = getMailConfig()): string[] {
  const miss: string[] = [];
  if (isPoolMode()) {
    const accts = getMailAccounts();
    if (!accts.some((a) => a.missing.length === 0)) for (const a of accts) miss.push(...a.missing.map((m) => (a.id === "main" ? m : `${a.id}.${m}`)));
    const err = accountsConfigError();
    if (err) miss.push("MAIL_ACCOUNTS");
  } else {
    if (!c.host) miss.push("SMTP_HOST");
    if (!c.user) miss.push("SMTP_USER");
    if (!c.pass) miss.push("SMTP_PASS");
    if (!c.from) miss.push("MAIL_FROM");
  }
  if (c.mode === "test" && !c.testTo) miss.push("MAIL_TEST_TO");
  return miss;
}

/* ------------------------------ 送信手段（試験で差し替え可） ------------------------------ */

export interface MailTransport {
  sendMail(opts: SendMailOptions): Promise<unknown>;
  verify(): Promise<unknown>;
}
export type TransportFactory = (box: MailAccount) => MailTransport;

const smtpFactory: TransportFactory = (box) =>
  nodemailer.createTransport({ host: box.host, port: box.port, secure: box.secure, auth: { user: box.user, pass: box.pass } });
let factory: TransportFactory = smtpFactory;

/** 試験用: 送信手段を差し替える（null で SMTP に戻す） */
export function setTransportFactory(f: TransportFactory | null) {
  factory = f ?? smtpFactory;
}

export async function verifySmtp(boxId?: string): Promise<{ ok: boolean; message: string }> {
  const accts = getMailAccounts().filter((a) => !boxId || a.id === boxId);
  if (!accts.length) return { ok: false, message: boxId ? `ボックス ${boxId} がありません` : "メールボックスが未設定です" };
  const results: string[] = [];
  let allOk = true;
  for (const a of accts) {
    const label = accts.length > 1 || boxId ? `${a.from || a.id}: ` : "";
    if (a.missing.length) {
      allOk = false;
      results.push(`${label}未設定: ${a.missing.join(", ")}`);
      continue;
    }
    try {
      await factory(a).verify();
      results.push(`${label}SMTPに接続できました`);
    } catch (e) {
      allOk = false;
      results.push(`${label}${(e as Error).message}`);
    }
  }
  return { ok: allOk, message: results.join(" / ") };
}

/** 本文に配信停止の案内と会社情報（特定電子メール法の表示事項）を付ける */
export function withFooter(body: string, c: MailConfig = getMailConfig(), unsubLink = ""): string {
  const lines = [
    "",
    "――――――――――――――――――",
    "今後このようなご案内が不要な場合は、このメールに「配信停止」とご返信ください。以後お送りしません。",
    ...(unsubLink ? [`配信停止のお手続き: ${unsubLink}`] : []),
    ...c.footer,
  ];
  return body + "\n" + lines.join("\n");
}

export interface SendResult {
  ok: boolean;
  sent: boolean; // 実際に送信した（dry は false）
  message: string;
  /** 送らずに後回しにした理由（cap=全ボックス上限 / box=担当ボックスが本日不可 / domain=同一ドメイン間引き / none=使える箱なし） */
  deferred?: "cap" | "box" | "domain" | "none";
  boxId?: string;
}

const UNSUB_SUBJECT = encodeURIComponent("配信停止");

export async function sendMail(input: { to: string; subject: string; body: string; leadId?: string; outboxId?: string }): Promise<SendResult> {
  const c = getMailConfig();

  if (c.mode === "dry") {
    return { ok: true, sent: false, message: "ドライラン：送信はしていません（MAIL_MODE=test または live で送信）" };
  }
  const miss = missingConfig(c);
  if (miss.length) return { ok: false, sent: false, message: `メール設定が未完了です: ${miss.join(", ")}` };

  const live = c.mode === "live";
  const pick = pickBox({ to: input.to, leadId: input.leadId, outboxId: input.outboxId, live });
  if (!pick.ok) return { ok: pick.reason !== "none", sent: false, message: pick.message, deferred: pick.reason };
  const box = pick.box;

  const to = c.mode === "test" ? c.testTo : input.to;
  const domain = box.from.split("@")[1] || "localhost";
  const messageId = `<${randomUUID()}@${domain}>`;
  const link = input.leadId ? unsubUrl(input.leadId) : "";
  const replyAddr = box.replyTo || box.from;
  const listUnsub = [`<mailto:${replyAddr}?subject=${UNSUB_SUBJECT}>`, ...(link ? [`<${link}>`] : [])].join(", ");
  const headers: Record<string, string> = { "List-Unsubscribe": listUnsub };
  if (link) headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";

  const sendId = recordAttempt({ boxId: box.id, to: input.to, leadId: input.leadId, outboxId: input.outboxId, mode: c.mode, messageId });
  try {
    await factory(box).sendMail({
      from: { name: box.fromName, address: box.from },
      to,
      replyTo: box.replyTo || undefined,
      subject: c.mode === "test" ? `[TEST] ${input.subject}` : input.subject,
      text: withFooter(input.body, c, link), // プレーンテキストのみ（HTML は付けない）
      messageId,
      headers,
    });
    recordResult(sendId, true, "", { boxId: box.id, leadId: input.leadId, live });
    const via = isPoolMode() ? ` ${box.from} から` : "";
    return { ok: true, sent: live, boxId: box.id, message: c.mode === "test" ? `テスト送信しました（${to}${via}）` : `送信しました（${to}${via}）` };
  } catch (e) {
    recordResult(sendId, false, (e as Error).message, { boxId: box.id, leadId: input.leadId, live });
    return { ok: false, sent: false, boxId: box.id, message: `送信失敗: ${(e as Error).message}` };
  }
}
