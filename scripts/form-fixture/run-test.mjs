// フォーム自動送信エンジンの結合テスト（実ブラウザ Edge/Chrome をヘッドレスで使い、ローカルのフィクスチャに live 送信）。
// 実行: node scripts/form-fixture/run-test.mjs   （外部サイトには一切アクセスしない）
import "./ts-hooks.mjs";
import path from "node:path";
import os from "node:os";
import { mkdtempSync } from "node:fs";
import { createServer, getPosts } from "./server.mjs";

// 一時 DB（本番の data/coach.db を汚さない）
const tmp = mkdtempSync(path.join(os.tmpdir(), "form-test-"));
process.env.DATABASE_PATH = path.join(tmp, "test.db");
process.env.FORM_SHOT_DIR = path.join(tmp, "shots");
delete process.env.ANTHROPIC_API_KEY; // AI 補完なしで（ルールだけで）通ることを確認する

const server = createServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const B = `http://127.0.0.1:${port}`;
const B2 = `http://localhost:${port}`;
console.log(`一時DB・スクリーンショット: ${tmp}`);

const { withSession, processSite } = await import("../../src/lib/auto/form/engine.ts");

const profile = {
  company: "株式会社メディアブレイン",
  department: "営業部",
  position: "",
  lastName: "黒田",
  firstName: "太郎",
  lastNameKana: "クロダ",
  firstNameKana: "タロウ",
  email: "sales@example.co.jp",
  phone: "055-123-4567",
  zip: "409-3851",
  pref: "山梨県",
  address: "中巨摩郡昭和町河西1632-5",
  url: "https://example.co.jp/",
};
const message = {
  subject: "地元産ブランド豚のご案内",
  body: "株式会社テスト商事\nご担当者様\n\n突然のご連絡失礼いたします。株式会社メディアブレインの黒田と申します。\n山梨県産のブランド豚を、期間限定メニューや食べ比べ企画にお使いいただけないかと思いご連絡しました。\nサンプルのお届けも可能です。ご興味がございましたら、ご返信いただけますと幸いです。\n\n株式会社メディアブレイン 黒田",
};

const results = [];
const posts = () => getPosts();
const lastPost = (p) => [...posts()].reverse().find((x) => x.path === p);
async function reset() {
  getPosts().length = 0;
}
function check(name, cond, info) {
  results.push({ name, pass: !!cond, info });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${info ? `  — ${info}` : ""}`);
}

const run = (session, url, mode = "live", shotBase) => processSite(session, { url, profile, message, mode, allowPrivate: true, useAi: false, shotBase, siteTimeoutMs: 90_000 });

const t0 = Date.now();
await withSession(async (s) => {
  // 1. シンプル
  await reset();
  let r = await run(s, `${B}/simple`, "live", "test-simple");
  let p = lastPost("/simple");
  check("simple: submitted", r.status === "submitted", `${r.status} ${r.detail}`);
  check("simple: サーバが受理", p?.ok && p.body.company === profile.company && p.body.your_name === "黒田 太郎" && p.body.email === profile.email && p.body.body.includes("ブランド豚"), JSON.stringify(p?.errs ?? p?.body ?? null));

  // 2. 確認画面あり
  await reset();
  r = await run(s, `${B}/confirm`);
  p = lastPost("/confirm/send");
  check("confirm: submitted（確認画面→送信する）", r.status === "submitted", `${r.status} ${r.detail}`);
  check("confirm: ご用件=その他・部署入力", p?.ok && p.body.youken === "その他" && p.body.busho === "営業部" && p.body.tantou === "黒田 太郎", JSON.stringify(p?.body ?? null));

  // 3. 分割欄・カナ・ラジオ・同意・ハニーポット
  await reset();
  r = await run(s, `${B}/split`, "live", "test-split");
  p = lastPost("/split");
  check("split: submitted", r.status === "submitted", `${r.status} ${r.detail}`);
  check(
    "split: 姓名/カナ/電話3分割/確認メール/種別=その他/同意/メルマガ未チェック/ハニーポット空/都道府県",
    p?.ok && p.body.name1 === "黒田" && p.body.name2 === "太郎" && p.body.kana1 === "クロダ" && p.body.tel1 === "055" && p.body.tel2 === "123" && p.body.tel3 === "4567" && p.body.pref === "19" && p.body.zip === "4093851" && p.body.addr?.startsWith("中巨摩郡"),
    JSON.stringify(p ? { errs: p.errs, body: p.body } : null),
  );

  // 4. トップページから「お問い合わせ」をたどる（dry: 送信しない）
  await reset();
  r = await run(s, `${B}/`, "dry");
  check("top→contact: 2ページ目のフォームを発見", r.status === "dry" && r.formUrl.endsWith("/split") && posts().length === 0, `${r.status} ${r.formUrl} hops=${r.inspect?.hops?.join(" → ")}`);

  // 5. 営業お断り
  await reset();
  r = await run(s, `${B}/refuse`);
  check("refuse: refused・送信なし", r.status === "refused" && posts().length === 0, `${r.status} ${r.detail}`);

  // 6. reCAPTCHA v2
  await reset();
  r = await run(s, `${B}/recaptcha`);
  check("recaptcha: captcha・送信なし", r.status === "captcha" && posts().length === 0, `${r.status} ${r.detail}`);

  // 7. Contact Form 7 風
  await reset();
  r = await run(s, `${B}/cf7`);
  p = lastPost("/cf7/feedback");
  check("cf7: submitted（data-status=sent）", r.status === "submitted", `${r.status} ${r.detail}`);
  check("cf7: 電話ハイフンなし・同意チェック・題名", p?.ok && p.body["your-tel"] === "0551234567" && p.body.acceptance === "1" && p.body["your-subject"] === message.subject, JSON.stringify(p?.body ?? null));

  // 8. pattern 付き電話・画像ボタン
  await reset();
  r = await run(s, `${B}/strict`);
  p = lastPost("/strict");
  check("strict: submitted（pattern に合わせた電話・input[type=image]）", r.status === "submitted" && p?.ok && p.body.t === "0551234567", `${r.status} ${r.detail} ${JSON.stringify(p?.body ?? null)}`);

  // 8b. MW WP Form 風（同じ URL で確認画面・ひらがなのふりがな）
  await reset();
  r = await run(s, `${B}/mw`);
  p = lastPost("/mw");
  check("mwwp: submitted（同一URLの確認画面→送信する・ふりがな=ひらがな）", r.status === "submitted" && p?.ok && p.body.furigana === "くろだ たろう", `${r.status} ${r.detail} ${JSON.stringify(p?.errs ?? null)}`);

  // 9. dry モードでは押さない
  await reset();
  r = await run(s, `${B}/simple`, "dry");
  check("dry: 入力のみ・POST なし", r.status === "dry" && posts().length === 0 && !r.clicked, `${r.status} ${r.detail}`);
});

// 10. エージェント（sendForms）を一時 DB で: 送信・営業お断り→架電へ・同一ドメイン重複の取り下げ
{
  process.env.FORM_MODE = "live";
  process.env.FORM_GAP_SEC = "3";
  Object.assign(process.env, {
    FORM_COMPANY: profile.company,
    FORM_LAST_NAME: profile.lastName,
    FORM_FIRST_NAME: profile.firstName,
    FORM_LAST_NAME_KANA: profile.lastNameKana,
    FORM_FIRST_NAME_KANA: profile.firstNameKana,
    FORM_EMAIL: profile.email,
    FORM_PHONE: profile.phone,
  });
  const crm = await import("../../src/lib/crm.ts");
  const { autoDb } = await import("../../src/lib/auto/store.ts");
  const { saveReviewHash, textHash } = await import("../../src/lib/auto/wr-checks.ts");
  const { sendForms, listFormSubmissions, countFormsToday } = await import("../../src/lib/auto/formsender.ts");
  const { BUSINESSES } = await import("../../src/lib/businesses.ts");
  const biz = BUSINESSES.find((b) => !b.info?.company?.length)?.id ?? BUSINESSES[0].id; // 事業固有の正式名称が無い事業（共通プロフィールを使う）
  const d = autoDb();
  const mk = (company, url) => {
    const lead = crm.createLead({ businessId: biz, company, meta: { contactForm: url } });
    const id = `t-${Math.random().toString(36).slice(2)}`;
    const now = new Date(Date.now() - 60_000).toISOString();
    d.prepare(
      "INSERT INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run(id, lead.id, "A1-form", "A", "form", null, message.subject, message.body, "approved", now, now);
    d.prepare("INSERT INTO outbox_reviews (outbox_id, verdict, score, issues, reviewed_at) VALUES (?,?,?,?,?)").run(id, "pass", 90, "[]", now);
    saveReviewHash(id, textHash(message.subject, message.body));
    return { lead, id };
  };
  await reset();
  const a = mk("お断り商事", `${B2}/refuse`);
  const b = mk("シンプル商事", `${B}/simple`);
  const c = mk("同ドメイン商事", `${B}/cf7`);
  const res = await sendForms({ limit: 10, force: true, allowPrivate: true });
  console.log("sendForms:", res.summary);
  const subs = listFormSubmissions();
  const st = (x) => crm.getOutboxItem(x.id)?.status;
  check("agent: 送信1件（シンプル）→ outbox sent", st(b) === "sent" && subs.some((s) => s.outboxId === b.id && s.status === "submitted"), `${st(b)}`);
  check("agent: 営業お断り→ skipped ＋ formBlocked", st(a) === "skipped" && String(crm.getLead(a.lead.id)?.meta.formBlocked ?? "").startsWith("営業お断り"), `${st(a)} ${crm.getLead(a.lead.id)?.meta.formBlocked}`);
  check("agent: 同一ドメインへの2通目は取り下げ（POST なし）", st(c) === "skipped" && !getPosts().some((x) => x.path === "/cf7/feedback"), `${st(c)}`);
  check("agent: summary と countFormsToday", /フォーム送信 1件/.test(res.summary) && /営業お断り 1件/.test(res.summary) && countFormsToday() === 1, res.summary);

  // 送信者情報が無いと ok:false
  for (const k of ["FORM_COMPANY", "FORM_EMAIL"]) delete process.env[k];
  mk("未設定商事", `${B2}/simple`);
  const res2 = await sendForms({ limit: 5, force: true, allowPrivate: true });
  check("agent: 送信者情報の未設定 → ok:false と環境変数名", !res2.ok && /FORM_COMPANY/.test(res2.summary) && /FORM_EMAIL/.test(res2.summary), res2.summary);
}

server.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed in ${Math.round((Date.now() - t0) / 1000)}s`);
process.exit(failed.length ? 1 : 0);
