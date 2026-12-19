"use server";

import { requireUser } from "@/lib/auth";

/**
 * 初期設定（/setup）の server actions。
 * すべての action の先頭で assertSetupAllowed()（localhost のみ・SETUP_LOCKED≠1）を確認する。
 * 秘密の値は返さない・ログに出さない。空欄の秘密項目は「今の値のまま」。
 */
import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { updateEnvFile, type EnvPatch } from "@/lib/envfile";
import { verifySmtp } from "@/lib/mailer";
import { formConfig, getSenderProfile } from "@/lib/auto/formsender";
import { getSettings, saveSettings } from "@/lib/auto/store";
import { assertSetupAllowed } from "../setup/guard";
import { COMPANY_FIELDS, SECTIONS, type ActionState, type FieldDef, type MailboxRow, type SectionId } from "../setup/fields";
import { boxPassEnvName, currentValues, joinFooter, lineFieldsFromExample, rawMailAccounts } from "../setup/server";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const done = (ok: boolean, message: string, extra: Partial<ActionState> = {}): ActionState => ({ ok, message, at: Date.now(), ...extra });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function defsFor(section: SectionId): FieldDef[] {
  if (section === "line") return lineFieldsFromExample();
  if (section === "company") return COMPANY_FIELDS;
  return SECTIONS[section] ?? [];
}

/** フォームの値から .env の変更分を作る（検証エラーは throw） */
function buildPatch(section: SectionId, f: FormData, get: (k: string) => string): EnvPatch {
  const patch: EnvPatch = {};
  for (const d of defsFor(section)) {
    if (d.kind === "secret") {
      if (str(f, `${d.key}__clear`) === "1") patch[d.key] = null;
      else {
        const v = String(f.get(d.key) ?? "").trim();
        if (v) patch[d.key] = v; // 空欄は今の値のまま
      }
      continue;
    }
    if (d.kind === "bool") {
      patch[d.key] = f.get(d.key) ? "true" : "false";
      continue;
    }
    let v = str(f, d.key);
    if (d.kind === "select" && v === "__custom") v = str(f, `${d.key}__custom`);
    if (v && d.kind === "number" && !/^\d+$/.test(v)) throw new Error(`${d.label} は数字で入力してください`);
    if (v && d.kind === "email" && !EMAIL_RE.test(v)) throw new Error(`${d.label} のメールアドレスが正しくありません`);
    if (v && d.kind === "url" && !/^https?:\/\/[^\s]+$/.test(v)) throw new Error(`${d.label} は http:// または https:// で始まるURLにしてください`);
    // 空欄: ファイルに行があれば空にする、無ければ書かない
    if (!v && !get(d.key)) continue;
    patch[d.key] = v;
  }

  if (section === "company") {
    const footer = joinFooter({ company: str(f, "footer_company"), address: str(f, "footer_address"), phone: str(f, "footer_phone"), extra: String(f.get("footer_extra") ?? "") });
    if (!footer) throw new Error("会社名・住所・連絡先は必須です（特定電子メール法の表示事項）");
    patch.MAIL_FOOTER = footer;
  }
  if (section === "smtp") {
    const mode = patch.MAIL_MODE ?? get("MAIL_MODE");
    if (mode === "live" && get("MAIL_MODE") !== "live" && str(f, "confirm_live") !== "1")
      throw new Error("MAIL_MODE を live にするには「リード宛に実際に送信されることを理解しました」にチェックしてください");
    const testTo = patch.MAIL_TEST_TO ?? get("MAIL_TEST_TO");
    if (mode === "test" && !testTo) throw new Error("test モードではテスト宛先（MAIL_TEST_TO）が必要です");
  }
  if (section === "form") {
    const mode = patch.FORM_MODE ?? get("FORM_MODE");
    if (mode === "live" && get("FORM_MODE") !== "live" && str(f, "confirm_form_live") !== "1")
      throw new Error("FORM_MODE を live にするには「相手サイトのフォームから実際に送信されることを理解しました」にチェックしてください");
  }
  if (section === "line") {
    for (const d of defsFor("line")) if (d.kind === "select" && patch[d.key] === "live" && get(d.key) !== "live" && str(f, "confirm_line_live") !== "1")
      throw new Error(`${d.key} を live にするには確認にチェックしてください`);
  }
  return patch;
}

function saveMessage(changed: string[], restart: string[]): string {
  if (!changed.length) return "変更はありませんでした";
  return `保存しました（${changed.join(", ")}）${restart.length ? "。一部はサーバーの再起動後に反映されます" : "。すぐに反映されます"}`;
}

/** セクションの保存（intent=test なら保存後にテストも実行） */
export async function saveSetupSectionAction(_prev: ActionState | null, f: FormData): Promise<ActionState> {
  await requireUser();
  try {
    await assertSetupAllowed();
    const section = str(f, "section") as SectionId;
    if (!["ai", "company", "smtp", "imap", "form", "public", "line"].includes(section)) return done(false, "不明な項目です");
    const get = currentValues();
    const patch = buildPatch(section, f, get);
    const r = updateEnvFile(patch);
    revalidatePath("/setup");
    revalidatePath("/autopilot");
    const msg = saveMessage(r.changed, r.restart);
    if (str(f, "intent") !== "test") return done(true, msg, { restart: r.restart });
    const test = await runTest(section);
    return done(true, msg, { restart: r.restart, test });
  } catch (e) {
    return done(false, (e as Error).message);
  }
}

/** 保存せずにテストだけ（保存済みの設定で） */
export async function testSetupSectionAction(_prev: ActionState | null, f: FormData): Promise<ActionState> {
  await requireUser();
  try {
    await assertSetupAllowed();
    const section = str(f, "section") as SectionId | "mailboxes" | "public";
    const test = section === "mailboxes" ? await testMailboxes(str(f, "id") || undefined) : await runTest(section as SectionId);
    return done(test.ok, test.message, { test });
  } catch (e) {
    return done(false, (e as Error).message);
  }
}

/* ------------------------------ テスト ------------------------------ */

type TestResult = NonNullable<ActionState["test"]>;

async function runTest(section: SectionId): Promise<TestResult> {
  switch (section) {
    case "ai":
      return testAi();
    case "smtp":
      return testMailboxes();
    case "imap":
      return testImap();
    case "form":
      return testForm();
    case "public":
      return testAppUrl();
    case "line":
      return testLine();
    case "company": {
      const footer = (process.env.MAIL_FOOTER ?? "").split("|").filter(Boolean);
      return { ok: footer.length >= 3, message: footer.length >= 3 ? "メール末尾にこの表示が付きます" : "会社名・住所・連絡先の3つを入れてください", lines: footer };
    }
  }
}

async function testAi(): Promise<TestResult> {
  const key = process.env.ANTHROPIC_API_KEY?.trim() ?? "";
  if (!key || /^sk-ant-x+$/i.test(key)) return { ok: false, message: "APIキーが未設定です" };
  const main = process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5";
  const scout = process.env.ANTHROPIC_SCOUT_MODEL?.trim() || main;
  // getClient() は起動時のキーでクライアントを使い回すため、テストは毎回新しいクライアントで行う
  const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 30_000 });
  const lines: string[] = [];
  let ok = true;
  for (const model of [...new Set([main, scout])]) {
    const label = model === main ? (model === scout ? "メイン・発掘" : "メイン") : "発掘";
    const t0 = Date.now();
    try {
      const res = await client.messages.create({
        model,
        max_tokens: 200,
        messages: [{ role: "user", content: "接続テストです。「OK」とだけ返してください。" }],
      });
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
      lines.push(`${label}（${model}）: 応答あり ${Date.now() - t0}ms${text ? `「${text.slice(0, 40)}」` : ""}`);
    } catch (e) {
      ok = false;
      lines.push(`${label}（${model}）: ${aiError(e)}`);
      if (e instanceof Anthropic.AuthenticationError) break;
    }
  }
  return { ok, message: ok ? "Claude API に接続できました" : "Claude API のテストに失敗しました", lines };
}

function aiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "APIキーが無効です（401）。コピー漏れ・失効を確認してください";
  if (e instanceof Anthropic.PermissionDeniedError) return "このキーでは使えません（403）。組織・ワークスペースの権限を確認してください";
  if (e instanceof Anthropic.NotFoundError) return "モデルIDが見つかりません（404）。モデル名を確認してください";
  if (e instanceof Anthropic.RateLimitError) return "利用上限に達しています（429）。残高・レート上限を確認してください";
  if (e instanceof Anthropic.BadRequestError) return `リクエストが拒否されました（400）: ${e.message.slice(0, 160)}`;
  if (e instanceof Anthropic.APIConnectionError) return "Anthropic に接続できません（ネットワーク・プロキシを確認）";
  if (e instanceof Anthropic.APIError) return `エラー（${e.status ?? "?"}）: ${e.message.slice(0, 160)}`;
  return (e as Error).message;
}

async function testMailboxes(id?: string): Promise<TestResult> {
  const r = await verifySmtp(id);
  return { ok: r.ok, message: r.ok ? "SMTP に接続・ログインできました（メールは送っていません）" : "SMTP のテストに失敗しました", lines: r.message.split(" / ") };
}

async function testImap(): Promise<TestResult> {
  const e = process.env;
  if (!e.IMAP_HOST || !e.IMAP_USER || !e.IMAP_PASS) return { ok: false, message: "IMAP_HOST / IMAP_USER / IMAP_PASS を入れてください" };
  const { ImapFlow } = await import("imapflow");
  // inbox.ts の fetchImap と同じ接続方法
  const port = Number(e.IMAP_PORT) || 993;
  const secure = e.IMAP_SECURE ? e.IMAP_SECURE !== "false" : port === 993;
  const client = new ImapFlow({
    host: e.IMAP_HOST,
    port,
    secure,
    auth: { user: e.IMAP_USER, pass: e.IMAP_PASS },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  client.on("error", () => {
    /* 接続エラーは connect() の失敗として扱う */
  });
  const mailbox = e.IMAP_MAILBOX || "INBOX";
  try {
    await client.connect();
    const st = await client.status(mailbox, { messages: true, unseen: true });
    const lines = [`${e.IMAP_HOST}:${port}（${secure ? "SSL/TLS" : "STARTTLS/平文"}）にログインしました`];
    if (st) lines.push(`${mailbox}: ${st.messages ?? "?"} 通（未読 ${st.unseen ?? "?"}）`);
    else lines.push(`フォルダ ${mailbox} が見つかりません`);
    return { ok: !!st, message: st ? "IMAP に接続できました（既読フラグは変えていません）" : `フォルダ ${mailbox} が見つかりません`, lines };
  } catch (err) {
    const x = err as Error & { authenticationFailed?: boolean; responseText?: string; code?: string };
    const why = x.authenticationFailed ? "ユーザー名かパスワードが違います" : x.code === "ENOTFOUND" ? "サーバー名が見つかりません" : x.code === "ECONNREFUSED" ? "接続を拒否されました（ポート・SSL設定を確認）" : x.responseText || x.message;
    return { ok: false, message: "IMAP に接続できませんでした", lines: [why] };
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

function testForm(): TestResult {
  const { profile, missing } = getSenderProfile();
  const cfg = formConfig();
  const p = profile as unknown as Record<string, string>;
  const LABEL: Record<string, string> = {
    company: "会社名", department: "部署", position: "役職", lastName: "姓", firstName: "名", lastNameKana: "セイ", firstNameKana: "メイ",
    email: "メール", phone: "電話", zip: "郵便番号", pref: "都道府県", address: "住所", url: "URL",
  };
  const lines = Object.entries(LABEL).map(([k, l]) => `${l}: ${p[k] || "（空）"}`);
  lines.push(`ブラウザ: ${cfg.browser ? `${cfg.browser.channel}（${cfg.browser.path}）` : "見つかりません（FORM_BROWSER_PATH で指定）"}`);
  lines.push(`モード: ${cfg.mode}・1日上限 ${cfg.dailyLimit}`);
  const ok = !missing.length && !!cfg.browser;
  return { ok, message: ok ? "フォームにはこの内容が入力されます（事業ごとの会社情報があればそちらが優先）" : `不足: ${[...missing, ...(cfg.browser ? [] : ["ブラウザ"])].join(", ")}`, lines };
}

async function testAppUrl(): Promise<TestResult> {
  const base = (process.env.APP_URL?.trim() || "").replace(/\/+$/, "");
  if (!base) return { ok: false, message: "APP_URL が未設定です（予約リンクが http://localhost:4322 になり、相手は開けません）" };
  const url = `${base}/book/setup-check`;
  const lines: string[] = [`確認先: ${url}`];
  if (/\/\/(localhost|127\.|\[::1\])/.test(base)) lines.push("注意: localhost は社外の相手からは開けません。公開URL（独自ドメインやトンネル）を指定してください");
  if (base.startsWith("http://") && !/\/\/(localhost|127\.)/.test(base)) lines.push("注意: https でないURLはブラウザで警告が出ることがあります");
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "automation-sales-setup-check" } });
    const html = await res.text();
    // 予約ページの「リンクが正しくない」表示が返れば、このアプリに届いている
    const isBooking = /日程のご予約|ページを表示できません|リンクの有効期限/.test(html);
    lines.push(`HTTP ${res.status}`);
    if (isBooking) return { ok: true, message: "公開URLからこのアプリの予約ページに届きました", lines };
    return { ok: false, message: "応答はありましたが、このアプリの予約ページではありません（転送先・ポートを確認）", lines };
  } catch (e) {
    lines.push((e as Error).name === "TimeoutError" ? "10秒以内に応答がありません" : (e as Error).message);
    return { ok: false, message: "公開URLに接続できませんでした", lines };
  }
}

async function testLine(): Promise<TestResult> {
  const defs = lineFieldsFromExample();
  if (!defs.length) return { ok: false, message: "LINE の設定項目はまだありません" };
  const lines = defs.map((d) => `${d.key}: ${process.env[d.key]?.trim() ? "設定済み" : "未設定"}`);
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  if (!token) return { ok: false, message: "LINE_CHANNEL_ACCESS_TOKEN が未設定のため接続テストはできません", lines };
  try {
    // Messaging API: ボット情報の取得（メッセージは送らない）
    const res = await fetch("https://api.line.me/v2/bot/info", { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const j = (await res.json()) as { displayName?: string; basicId?: string };
      lines.push(`ボット: ${j.displayName ?? "?"}（${j.basicId ?? "?"}）`);
      return { ok: true, message: "LINE Messaging API に接続できました", lines };
    }
    lines.push(`HTTP ${res.status}${res.status === 401 ? "（アクセストークンが無効）" : ""}`);
    return { ok: false, message: "LINE のテストに失敗しました", lines };
  } catch (e) {
    lines.push((e as Error).message);
    return { ok: false, message: "LINE に接続できませんでした", lines };
  }
}

/* ------------------------------ 送信ボックス（MAIL_ACCOUNTS） ------------------------------ */

export async function saveMailboxesAction(_prev: ActionState | null, f: FormData): Promise<ActionState> {
  await requireUser();
  try {
    await assertSetupAllowed();
    const get = currentValues();
    let rows: MailboxRow[];
    try {
      rows = JSON.parse(String(f.get("rows") ?? "[]"));
      if (!Array.isArray(rows)) throw new Error();
    } catch {
      return done(false, "送信ボックスの入力を読み取れませんでした");
    }
    const { rows: orig, error } = rawMailAccounts(get("MAIL_ACCOUNTS"));
    if (error && orig.length === 0 && get("MAIL_ACCOUNTS").trim()) return done(false, `${error}。.env.local を直接直してください`);
    const byId = new Map(orig.map((r) => [String(r.id ?? ""), r]));
    const patch: EnvPatch = {};
    const ids = new Set<string>(["main"]);
    const out: Record<string, unknown>[] = [];
    const keptPassEnv = new Set<string>();

    rows.forEach((row, i) => {
      const n = i + 2;
      const id = (row.id ?? "").trim();
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error(`ボックス${n}: ID は英数字・_・- の32文字以内にしてください`);
      if (ids.has(id)) throw new Error(`ボックス${n}: ID「${id}」が重複しています（main は #1 用）`);
      ids.add(id);
      const host = row.host.trim(), user = row.user.trim(), from = row.from.trim();
      if (!host || !user || !from) throw new Error(`ボックス${n}（${id}）: サーバー・ユーザー名・送信元アドレスは必須です`);
      if (!EMAIL_RE.test(from)) throw new Error(`ボックス${n}（${id}）: 送信元アドレスが正しくありません`);
      if (row.port && !/^\d+$/.test(row.port.trim())) throw new Error(`ボックス${n}（${id}）: ポートは数字で`);
      if (row.dailyMax && !/^\d+$/.test(row.dailyMax.trim())) throw new Error(`ボックス${n}（${id}）: 1日の最大は数字で`);
      const ws = row.warmupStart.trim();
      if (ws && ws !== "off" && !/^\d{4}-\d{2}-\d{2}$/.test(ws)) throw new Error(`ボックス${n}（${id}）: 慣らし開始日は YYYY-MM-DD か off`);

      const prev = row.origId ? byId.get(row.origId) : undefined;
      const prevPassEnv = typeof prev?.passEnv === "string" ? prev.passEnv : "";
      const prevInline = typeof prev?.pass === "string" ? prev.pass : "";
      // パスワードは JSON に書かず、別の項目（MAIL_BOX_<ID>_PASS）に入れて passEnv で参照する
      let passEnv = prevPassEnv || boxPassEnvName(id);
      if (prevPassEnv && prevPassEnv === boxPassEnvName(row.origId) && row.origId !== id) {
        passEnv = boxPassEnvName(id); // ID 変更に合わせて項目名も変える
        if (get(prevPassEnv)) patch[passEnv] = get(prevPassEnv);
        patch[prevPassEnv] = null;
      }
      const newPass = (row.newPass ?? "").trim();
      if (newPass) patch[passEnv] = newPass;
      else if (prevInline) patch[passEnv] = prevInline; // JSON 直書きのパスワードを移す
      else if (!get(passEnv) && !patch[passEnv]) throw new Error(`ボックス${n}（${id}）: パスワードを入れてください`);
      keptPassEnv.add(passEnv);

      const { pass: _drop, ...rest } = (prev ?? {}) as Record<string, unknown>;
      void _drop;
      const o: Record<string, unknown> = { ...rest, id, host, port: Number(row.port) || 587, secure: !!row.secure, user, passEnv, from };
      const opt = (k: string, v: string | number | undefined) => {
        if (v === "" || v === undefined) delete o[k];
        else o[k] = v;
      };
      opt("fromName", row.fromName.trim());
      opt("dailyMax", row.dailyMax.trim() ? Number(row.dailyMax) : undefined);
      opt("warmupStart", ws);
      out.push(o);
    });

    // 消したボックスのパスワード項目（この画面で作った MAIL_BOX_*_PASS だけ）を片付ける
    for (const r of orig) {
      const pe = typeof r.passEnv === "string" ? r.passEnv : "";
      if (pe && /^MAIL_BOX_[A-Z0-9_]+_PASS$/.test(pe) && !keptPassEnv.has(pe) && patch[pe] === undefined) patch[pe] = null;
    }
    patch.MAIL_ACCOUNTS = out.length ? JSON.stringify(out) : get("MAIL_ACCOUNTS") ? null : undefined;

    const r = updateEnvFile(patch);
    revalidatePath("/setup");
    revalidatePath("/autopilot/mailboxes");
    const msg = r.changed.length ? `送信ボックスを保存しました（${out.length + 1} 個）` : "変更はありませんでした";
    if (str(f, "intent") === "test") {
      const test = await testMailboxes();
      return done(true, msg, { test });
    }
    return done(true, msg);
  } catch (e) {
    return done(false, (e as Error).message);
  }
}

/* ------------------------------ 本番開始 ------------------------------ */

export async function goLiveAction(_prev: ActionState | null, f: FormData): Promise<ActionState> {
  await requireUser();
  try {
    await assertSetupAllowed();
    const s = getSettings();
    const next = { ...s, autopilot: !!f.get("autopilot"), autoApprove: !!f.get("autoApprove"), autoSend: !!f.get("autoSend") };
    const mailLive = (process.env.MAIL_MODE ?? "").toLowerCase() === "live";
    const formLive = (process.env.FORM_MODE ?? "").toLowerCase() === "live";
    // 実送信が新たに始まる操作（自動送信 OFF→ON、または自動送信中に自動承認 OFF→ON）だけ強い確認を求める
    const turningOnRealSend = next.autoSend && (mailLive || formLive) && (!s.autoSend || (next.autoApprove && !s.autoApprove));
    if (turningOnRealSend && str(f, "confirm_text") !== "本番開始")
      return done(false, `${mailLive ? "MAIL_MODE=live" : "FORM_MODE=live"} のため、自動送信をONにするとリード宛に実際に送られます。確認欄に「本番開始」と入力してください`);
    saveSettings(next);
    revalidatePath("/setup");
    revalidatePath("/autopilot");
    revalidatePath("/autopilot/settings");
    const on = [next.autopilot && "毎日の自動実行", next.autoApprove && "自動承認", next.autoSend && "自動送信"].filter(Boolean);
    return done(true, on.length ? `保存しました: ${on.join("・")} を ON` : "保存しました（自動化はすべて OFF）");
  } catch (e) {
    return done(false, (e as Error).message);
  }
}
