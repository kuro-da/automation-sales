/**
 * フォームの検出・入力・送信エンジン（Playwright）。DB には触らない（formsender.ts が記録する）。
 *
 * 流れ: ページを開く → 最適なフォームを選ぶ（無ければ「お問い合わせ」リンクを最大2回たどる）
 *   → 営業お断り文言 / CAPTCHA を判定 → 入力欄を割り当て → 入力 → スクリーンショット
 *   → live のときだけ送信ボタン → 確認画面なら「送信」→ 完了表示・CF7 の状態・エラー表示で判定。
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import { launchBrowser, newSiteContext } from "./browser";
import { DETECT_JS, RESULT_JS } from "./page-script";
import { IDENTITY_ROLES, ROLE_ENV_HINT, findRefusal, mapFields, unmappedRequired } from "./mapping";
import { aiFillRequired } from "./ai";
import type { CaptchaKind, FormMessage, InspectResult, MappedField, RawField, RawForm, RawPage, SenderProfile, SubmitOutcome } from "./types";

export const SHOT_DIR = process.env.FORM_SHOT_DIR?.trim() || path.join(process.cwd(), "data", "form-shots");
const BLOCKING: CaptchaKind[] = ["recaptcha_v2", "hcaptcha", "turnstile", "image", "quiz"];
const THANKS_RE = /送信(が)?完了|送信(いた|致)?しました|送信されました|ありがとうございま(す|した)|受け?付け?(いた|致)?しました|受け付けました|受付完了|承りました|お問い?合わ?せ(を)?(いただき|頂き)|thank\s*you|has been sent|successfully (sent|submitted)/i;
const THANKS_URL_RE = /thank|complete|finish|done|success|kanryo|arigato|\bsent\b/i;
const SEND_BTN_RE = /送信|確認|次へ|進む|入力内容|内容を確認|上記|同意して|submit|send|confirm|next|お問い?合わ?せ(する)?$|問い合わせる|申し?込/i;
const FINAL_BTN_RE = /送信|この内容で|上記の?内容で|確定|submit|send|お問い?合わ?せ(する)?$|問い合わせる|申し?込/i;
const ERR_DIALOG_RE = /必須|入力して|正しく|誤り|エラー|error|invalid|不正|選択して|チェックして|確認してください/i;

export interface EngineOptions {
  mode: "dry" | "live";
  allowPrivate?: boolean; // テスト用（localhost のフィクスチャ）。画面からは使わない
  useAi?: boolean;
  shotBase?: string; // スクリーンショットのファイル名（拡張子なし）。未指定なら撮らない
  siteTimeoutMs?: number;
}

/* ------------------------------ session ------------------------------ */

export class FormSession {
  private browser: Browser | null = null;
  channel = "";
  async get(): Promise<Browser> {
    if (!this.browser) {
      const r = await launchBrowser();
      this.browser = r.browser;
      this.channel = r.channel;
    }
    return this.browser;
  }
  async close() {
    const b = this.browser;
    this.browser = null;
    if (b) await b.close().catch(() => {});
  }
}

export async function withSession<T>(fn: (s: FormSession) => Promise<T>): Promise<T> {
  const s = new FormSession();
  try {
    return await fn(s);
  } finally {
    await s.close();
  }
}

/* ------------------------------ helpers ------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0] : String(e)).slice(0, 200);

function timeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const expire = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(label + "がタイムアウト（" + Math.round(ms / 1000) + "秒）")), ms);
  });
  return Promise.race([p, expire]).finally(() => clearTimeout(t));
}

async function settle(page: Page, ms = 5000) {
  await page.waitForLoadState("domcontentloaded", { timeout: ms }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: ms }).catch(() => {});
}

async function detect(frame: Frame): Promise<RawPage | null> {
  try {
    return (await timeout(frame.evaluate(DETECT_JS) as Promise<RawPage>, 8000, "ページ解析")) ?? null;
  } catch {
    return null;
  }
}

interface Located {
  frame: Frame;
  form: RawForm;
  page: RawPage; // フォームがあるフレームの解析結果
  mainText: string;
  captcha: RawPage["captcha"];
}

/** 現在のページ（全フレーム）から最適なフォームを選ぶ */
async function scanPage(page: Page): Promise<{ best: Located | null; main: RawPage | null; texts: string }> {
  const main = await detect(page.mainFrame());
  let best: Located | null = null;
  let texts = main?.text ?? "";
  const consider = (frame: Frame, raw: RawPage) => {
    const f = raw.forms[0];
    if (!f) return;
    const usable = f.score >= 4 && f.fields.length >= 2 && (f.fields.some((x) => x.type === "textarea") || f.fields.some((x) => x.type === "email" || /mail/i.test(x.name + x.label)));
    if (!usable) return;
    if (!best || f.score > best.form.score) best = { frame, form: f, page: raw, mainText: main?.text ?? "", captcha: [] };
  };
  if (main) consider(page.mainFrame(), main);
  for (const fr of page.frames()) {
    if (fr === page.mainFrame()) continue;
    const u = fr.url();
    if (!/^(https?:|about:)/.test(u) || /recaptcha|hcaptcha|challenges\.cloudflare|googletagmanager|doubleclick|youtube|facebook|twitter|instagram|maps\.google/.test(u)) continue;
    const raw = await detect(fr);
    if (!raw) continue;
    texts += `\n${raw.text}`;
    consider(fr, raw);
  }
  const b = best as Located | null;
  if (b) b.captcha = [...(main?.captcha ?? []), ...(b.frame !== page.mainFrame() ? b.page.captcha : [])];
  return { best: b, main, texts };
}

/** URL を開き、フォームを探す（無ければ問い合わせリンクを最大2回たどる） */
async function locateForm(page: Page, url: string): Promise<{ loc: Located | null; hops: string[]; refusal: string | null; error?: string }> {
  const hops: string[] = [];
  let refusal: string | null = null;
  const visited = new Set<string>();
  let target: string | null = url;
  for (let hop = 0; hop <= 2 && target; hop++) {
    try {
      const res = await page.goto(target, { waitUntil: "domcontentloaded" });
      if (res && res.status() >= 400) return { loc: null, hops, refusal, error: `HTTP ${res.status()}（${target}）` };
    } catch (e) {
      return { loc: null, hops, refusal, error: `ページを開けません: ${errMsg(e)}` };
    }
    await settle(page);
    hops.push(page.url());
    visited.add(page.url().split("#")[0]);
    const { best, main, texts } = await scanPage(page);
    refusal = refusal ?? findRefusal(texts);
    if (refusal) return { loc: best, hops, refusal };
    if (best) return { loc: best, hops, refusal };
    const next = (main?.links ?? []).find((l) => !visited.has(l.href));
    target = next ? next.href : null;
  }
  return { loc: null, hops, refusal };
}

/* ------------------------------ mapping ------------------------------ */

async function buildMapping(raw: RawField[], profile: SenderProfile, msg: FormMessage, useAi: boolean): Promise<{ fields: MappedField[]; missing: string[] }> {
  const fields = mapFields(raw, profile, msg);
  let todo = unmappedRequired(fields);
  const ai = todo.filter((f) => !IDENTITY_ROLES.includes(f.role) && f.type !== "file" && f.type !== "password");
  if (useAi && ai.length) {
    try {
      const got = await timeout(aiFillRequired({ targets: ai, raw, profile, message: msg }), 60_000, "AI 補完");
      for (const f of fields) {
        const v = got.get(f.key);
        if (v && !f.value) Object.assign(f, { value: v.value, display: v.display, source: "ai" as const });
      }
    } catch (e) {
      for (const f of ai) f.note = `AI補完に失敗: ${errMsg(e)}`;
    }
    todo = unmappedRequired(fields);
  }
  const missing = todo.map((f) => {
    const hint = ROLE_ENV_HINT[f.role];
    return `${f.label || f.key}${f.type === "file" ? "（ファイル添付）" : ""}${hint && IDENTITY_ROLES.includes(f.role) ? `（${hint} を設定）` : ""}`;
  });
  return { fields, missing };
}

function inspectFrom(inputUrl: string, located: Awaited<ReturnType<typeof locateForm>>, fields: MappedField[], missing: string[]): InspectResult {
  const { loc, hops, refusal, error } = located;
  const base: InspectResult = {
    ok: false,
    status: "noform",
    inputUrl,
    formUrl: hops[hops.length - 1] ?? inputUrl,
    hops,
    detail: "",
    fields,
    unmappedRequired: missing,
  };
  if (error && !loc) return { ...base, status: "error", detail: error };
  if (refusal) return { ...base, status: "refused", refusal, detail: `営業お断りの記載: 「${refusal}」` };
  if (!loc) return { ...base, detail: "問い合わせフォームが見つかりません" };
  const out: InspectResult = { ...base, formKind: loc.form.kind, frameUrl: loc.frame.url(), captcha: loc.captcha, submitButton: pickSubmit(loc.form)?.text };
  const block = loc.captcha.filter((c) => BLOCKING.includes(c.kind));
  if (block.length) return { ...out, status: "captcha", detail: `CAPTCHA: ${[...new Set(block.map((c) => c.detail))].join("・")}` };
  if (missing.length) return { ...out, status: "unsupported", detail: `入力できない必須欄: ${missing.join("、")}` };
  if (!out.submitButton) return { ...out, status: "unsupported", detail: "送信ボタンが見つかりません" };
  return { ...out, ok: true, status: "ready", detail: `入力可能（${fields.filter((f) => f.value).length}欄に入力）` };
}

function pickSubmit(form: RawForm) {
  const scored = form.buttons
    .map((b) => ({ ...b, s: (SEND_BTN_RE.test(b.text) ? 5 : 0) + (b.type === "submit" || b.type === "image" ? 3 : 0) }))
    .filter((b) => b.s > 0)
    .sort((a, b) => b.s - a.s);
  return scored[0] ?? null;
}

/* ------------------------------ filling ------------------------------ */

const sel = (k: string) => `[data-mbf="${k.replace(/"/g, "")}"]`;

async function fillOne(frame: Frame, f: MappedField) {
  if (!f.value) return;
  if (f.type === "select") {
    await frame.locator(sel(f.key)).selectOption(f.value, { timeout: 5000 });
    return;
  }
  if (f.type === "radio" || f.type === "checkbox") {
    for (const k of f.value.split("\n").filter(Boolean)) {
      const loc = frame.locator(sel(k));
      try {
        await loc.check({ force: true, timeout: 4000 });
      } catch {
        // カスタム装飾で隠れた input: ラベルをクリック
        const id = await loc.getAttribute("id").catch(() => null);
        if (id) await frame.locator(`label[for="${id.replace(/"/g, "")}"]`).first().click({ timeout: 3000 }).catch(() => {});
        if (!(await loc.isChecked().catch(() => false))) await loc.dispatchEvent("click").catch(() => {});
      }
    }
    return;
  }
  const loc = frame.locator(sel(f.key));
  await loc.fill(f.value, { timeout: 5000 });
  await loc.dispatchEvent("change").catch(() => {});
  await loc.blur().catch(() => {});
}

async function fillAll(frame: Frame, fields: MappedField[]): Promise<string[]> {
  const errors: string[] = [];
  // 郵便番号 → 住所の自動入力に上書きされないよう、郵便番号を先に入れて少し待つ
  const zipFirst = [...fields].sort((a, b) => Number(!a.role.startsWith("zip")) - Number(!b.role.startsWith("zip")));
  for (const f of zipFirst) {
    try {
      await fillOne(frame, f);
      if (f.role.startsWith("zip")) await sleep(400);
    } catch (e) {
      errors.push(`${f.label}: ${errMsg(e)}`);
    }
  }
  await sleep(500);
  // 2周目: 自動入力スクリプトで変わった欄を戻す
  for (const f of fields) {
    if (!f.value || f.type === "radio" || f.type === "checkbox") continue;
    try {
      const cur = await frame.locator(sel(f.key)).inputValue({ timeout: 2000 });
      if (cur !== f.value) await fillOne(frame, f);
    } catch {
      /* 無視 */
    }
  }
  return errors;
}

/** ブラウザの制約検証（required / pattern / type=email 等）で弾かれる欄 */
async function invalidFields(frame: Frame, anyKey: string): Promise<string[]> {
  const js = `(() => {
    const el = document.querySelector(${JSON.stringify(sel(anyKey))});
    const form = el && el.closest("form");
    if (!form || form.noValidate) return [];
    return Array.from(form.elements).filter((e) => e.willValidate && !e.checkValidity() && e.type !== "hidden")
      .map((e) => (e.name || e.id || e.type) + ": " + e.validationMessage).slice(0, 6);
  })()`;
  return ((await frame.evaluate(js).catch(() => [])) as string[]) ?? [];
}

async function shot(page: Page, name: string | undefined, shots: string[]) {
  if (!name) return;
  try {
    mkdirSync(SHOT_DIR, { recursive: true });
    const file = `${name}.png`;
    await page.screenshot({ path: path.join(SHOT_DIR, file), fullPage: true, timeout: 15_000 });
    shots.push(file);
  } catch {
    /* スクリーンショット失敗は致命的でない */
  }
}

/* ------------------------------ result ------------------------------ */

interface ResultState {
  url: string;
  title: string;
  text: string;
  cf7Status: string;
  cf7Output: string;
  errors: string[];
  buttons: { key: string; text: string }[];
  editable: number;
}

async function readState(page: Page, frame: Frame): Promise<{ st: ResultState; frame: Frame } | null> {
  for (const fr of [frame, page.mainFrame()]) {
    if (fr.isDetached()) continue;
    const st = (await fr.evaluate(RESULT_JS).catch(() => null)) as ResultState | null;
    if (st) return { st, frame: fr };
  }
  return null;
}

const norm = (s: string) => s.replace(/[\s　]+/g, "");

async function submitAndWatch(page: Page, frame: Frame, btnKey: string, before: { url: string; text: string; editable: number }, msg: FormMessage, dialogs: string[]): Promise<{ status: "submitted" | "failed"; detail: string }> {
  const beforeThanks = THANKS_RE.test(before.text);
  const snippet = norm(msg.body).slice(0, 14);
  let confirmClicks = 0;
  let curFrame = frame;
  await frame.locator(sel(btnKey)).click({ timeout: 8000 }).catch(async () => {
    await frame.locator(sel(btnKey)).dispatchEvent("click");
  });
  let lastUrl = before.url;
  const deadline = Date.now() + 25_000;
  let lastState: ResultState | null = null;
  while (Date.now() < deadline) {
    await sleep(800);
    await page.waitForLoadState("domcontentloaded", { timeout: 4000 }).catch(() => {});
    const got = await readState(page, curFrame);
    if (!got) continue;
    const st = got.st;
    lastState = st;
    curFrame = got.frame;
    const urlChanged = st.url.split("#")[0] !== lastUrl.split("#")[0];
    const errDialog = dialogs.find((d) => ERR_DIALOG_RE.test(d));
    if (st.cf7Status === "sent") return { status: "submitted", detail: `送信完了（Contact Form 7: ${st.cf7Output || "sent"}）` };
    if (["invalid", "failed", "spam", "aborted", "unaccepted"].includes(st.cf7Status)) {
      return { status: "failed", detail: `送信エラー（CF7 ${st.cf7Status}）: ${[st.cf7Output, ...st.errors].filter(Boolean).join(" / ").slice(0, 300)}` };
    }
    const thanksNow = THANKS_RE.test(st.text);
    if (thanksNow && (urlChanged || !beforeThanks || st.editable === 0)) {
      const m = THANKS_RE.exec(st.text);
      return { status: "submitted", detail: `送信完了（「${m?.[0] ?? ""}」を確認${urlChanged ? `・${st.url}` : ""}）` };
    }
    if (urlChanged && THANKS_URL_RE.test(new URL(st.url).pathname) && st.editable <= 1) return { status: "submitted", detail: `送信完了（完了ページ ${st.url}）` };
    if (errDialog) return { status: "failed", detail: `送信エラー（ダイアログ）: ${errDialog.slice(0, 200)}` };
    if (st.errors.length && !urlChanged && st.editable > 0) {
      // 確認画面の注意書きを誤検知しないよう、入力欄が残っている時だけエラー扱い
      return { status: "failed", detail: `入力エラー: ${st.errors.join(" / ").slice(0, 300)}` };
    }
    // 確認画面: 入力欄が減り（または URL が変わり）、入力した本文が表示され、「送信」ボタンがある
    const looksConfirm = (urlChanged || st.editable < Math.max(1, before.editable / 2)) && (norm(st.text).includes(snippet) || /確認|ご確認|以下の内容/.test(st.text));
    const finalBtn = st.buttons.find((b) => FINAL_BTN_RE.test(b.text) && !/戻る|修正|back/i.test(b.text));
    if (looksConfirm && finalBtn && confirmClicks < 2) {
      confirmClicks++;
      lastUrl = st.url;
      await got.frame.locator(sel(finalBtn.key)).click({ timeout: 8000 }).catch(async () => {
        await got.frame.locator(sel(finalBtn.key)).dispatchEvent("click").catch(() => {});
      });
      continue;
    }
  }
  const extra = lastState ? `（最終URL ${lastState.url}${lastState.errors.length ? `・表示: ${lastState.errors.join(" / ")}` : ""}）` : "";
  return { status: "failed", detail: `送信後の完了表示を確認できませんでした${confirmClicks ? "（確認画面で送信済みの可能性あり）" : ""}${extra}`.slice(0, 400) };
}

/* ------------------------------ public ------------------------------ */

async function runSite(ctx: BrowserContext, url: string, profile: SenderProfile, msg: FormMessage, opts: EngineOptions, submit: boolean): Promise<SubmitOutcome> {
  const page = await ctx.newPage();
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    // live のときだけ「送信してよろしいですか？」を承認。dry では常に閉じる
    (submit && opts.mode === "live" && d.type() === "confirm" ? d.accept() : d.dismiss()).catch(() => {});
  });
  const shots: string[] = [];
  const located = await locateForm(page, url);
  let mapping: { fields: MappedField[]; missing: string[] } = { fields: [], missing: [] };
  if (located.loc && !located.refusal) mapping = await buildMapping(located.loc.form.fields, profile, msg, opts.useAi ?? false);
  const inspect = inspectFrom(url, located, mapping.fields, mapping.missing);
  const formUrl = inspect.formUrl;
  const done = (status: SubmitOutcome["status"], detail: string, clicked = false): SubmitOutcome => ({ status, detail, formUrl, clicked, shots, inspect });

  if (!submit) return done(inspect.ok ? "dry" : inspect.status === "refused" ? "refused" : inspect.status === "captcha" ? "captcha" : inspect.status === "error" ? "failed" : "unsupported", inspect.detail);
  if (inspect.status === "refused") return done("refused", inspect.detail);
  if (inspect.status === "captcha") {
    await shot(page, opts.shotBase, shots);
    return done("captcha", inspect.detail);
  }
  if (inspect.status === "error") return done("failed", inspect.detail);
  if (!inspect.ok || !located.loc) {
    if (located.loc) await shot(page, opts.shotBase, shots);
    return done("unsupported", inspect.detail);
  }

  const { frame, form } = located.loc;
  const fillErrors = await fillAll(frame, mapping.fields);
  const reqErr = fillErrors.filter((e) => mapping.fields.some((f) => f.required && e.startsWith(`${f.label}:`)));
  await frame.locator(sel(mapping.fields.find((f) => f.role === "message")?.key ?? mapping.fields[0].key)).scrollIntoViewIfNeeded().catch(() => {});
  await shot(page, opts.shotBase, shots);
  if (reqErr.length) return done("failed", `必須欄に入力できません: ${reqErr.join(" / ")}`);
  const invalid = await invalidFields(frame, mapping.fields[0].key);
  if (invalid.length) return done("failed", `入力チェックで不可: ${invalid.join(" / ")}`);
  const btn = pickSubmit(form)!;
  if (opts.mode !== "live") return done("dry", `入力・撮影のみ（FORM_MODE=dry）。送信ボタン「${btn.text}」は押していません。`);

  const before = { url: page.url(), text: located.loc.page.text, editable: form.fields.length };
  const r = await submitAndWatch(page, frame, btn.key, before, msg, dialogs);
  await shot(page, opts.shotBase ? `${opts.shotBase}-after` : undefined, shots);
  return done(r.status, r.detail, true);
}

/** 1サイトを処理する（セッションは呼び出し側で使い回す）。全体に時間上限あり。 */
export async function processSite(session: FormSession, params: { url: string; profile: SenderProfile; message: FormMessage } & EngineOptions, submit = true): Promise<SubmitOutcome> {
  if (process.env.CLOUD_PREVIEW === "1") throw new Error("移行検証中は外部フォームを開けません。");
  const browser = await session.get();
  const ctx = await newSiteContext(browser, !!params.allowPrivate);
  try {
    return await timeout(runSite(ctx, params.url, params.profile, params.message, params, submit), params.siteTimeoutMs ?? 120_000, "サイト処理");
  } catch (e) {
    return { status: "failed", detail: errMsg(e), formUrl: params.url, clicked: false, shots: [] };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 送信せずに検出結果だけ返す（/forms の「フォームを試す」） */
export async function inspectWith(session: FormSession, url: string, profile: SenderProfile, message: FormMessage, opts: { allowPrivate?: boolean; useAi?: boolean } = {}): Promise<InspectResult> {
  const r = await processSite(session, { url, profile, message, mode: "dry", allowPrivate: opts.allowPrivate, useAi: opts.useAi, siteTimeoutMs: 90_000 }, false);
  return (
    r.inspect ?? { ok: false, status: "error", inputUrl: url, formUrl: url, hops: [], detail: r.detail, fields: [], unmappedRequired: [] }
  );
}
