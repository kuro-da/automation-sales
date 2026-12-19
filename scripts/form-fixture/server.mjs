// 問い合わせフォーム自動送信のテスト用ローカルサーバ（日本の企業サイトによくある形を再現）。
// 単体起動: node scripts/form-fixture/server.mjs [port]  → http://127.0.0.1:<port>/
// 受け取った POST は GET /__posts で JSON 取得、GET /__reset で消去。
import http from "node:http";
import { pathToFileURL } from "node:url";

const posts = [];

const page = (title, body, extraHead = "") => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:sans-serif;max-width:860px;margin:20px auto}th{text-align:left;width:220px}input[type=text],input[type=email],input[type=tel],textarea,select{width:100%;padding:6px}
.req{color:#c00;font-size:12px}.hp{display:none}.err{color:#c00}</style>${extraHead}</head><body>
<header><a href="/">トップ</a> | <a href="/company">会社概要</a> | <a href="/recruit">採用情報</a> | <a href="/split">お問い合わせ</a></header>
${body}
<footer><p>株式会社テスト商事　営業時間 9:00〜18:00（営業時間外のお問い合わせは翌営業日にご返信いたします）</p></footer></body></html>`;

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
  });
}
function parseForm(raw, ctype) {
  if (/json/.test(ctype || "")) return JSON.parse(raw || "{}");
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

const PAGES = {
  "/": () =>
    page(
      "株式会社テスト商事｜トップ",
      `<h1>株式会社テスト商事</h1><p>地域の皆さまに愛される食品をお届けしています。</p>
       <nav><a href="/recruit">採用エントリー</a> <a href="/split"><img alt="お問い合わせ" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a> <a href="/split">お問い合わせ</a></nav>`,
    ),
  "/company": () => page("会社概要", "<h1>会社概要</h1>"),
  "/recruit": () => page("採用情報", `<h1>採用情報</h1><form action="/recruit" method="post"><input name="name"><input type="email" name="mail"><textarea name="pr"></textarea><button>応募する</button></form>`),

  // 1. シンプル（table レイアウト）
  "/simple": () =>
    page(
      "お問い合わせ",
      `<h1>お問い合わせ</h1>
<form action="/simple" method="post"><table>
<tr><th>会社名 <span class="req">必須</span></th><td><input type="text" name="company" required></td></tr>
<tr><th>お名前 <span class="req">必須</span></th><td><input type="text" name="your_name" required></td></tr>
<tr><th>メールアドレス <span class="req">必須</span></th><td><input type="email" name="email" required></td></tr>
<tr><th>電話番号</th><td><input type="tel" name="tel"></td></tr>
<tr><th>お問い合わせ内容 <span class="req">必須</span></th><td><textarea name="body" rows="6" required></textarea></td></tr>
</table><p><input type="submit" value="送信する"></p></form>`,
    ),

  // 2. 確認画面あり（入力 → 確認 → 完了）
  "/confirm": () =>
    page(
      "お問い合わせフォーム",
      `<h1>お問い合わせフォーム</h1><p>お問い合わせいただきありがとうございます。以下に入力のうえ「確認画面へ」を押してください。</p>
<form action="/confirm/check" method="post"><dl>
<dt>貴社名<span class="req">※必須</span></dt><dd><input type="text" name="kaisha"></dd>
<dt>部署名</dt><dd><input type="text" name="busho"></dd>
<dt>ご担当者名<span class="req">※必須</span></dt><dd><input type="text" name="tantou"></dd>
<dt>E-mail<span class="req">※必須</span></dt><dd><input type="text" name="mail"></dd>
<dt>ご用件<span class="req">※必須</span></dt><dd><select name="youken"><option value="">選択してください</option><option>商品の購入について</option><option>採用について</option><option>その他</option></select></dd>
<dt>内容<span class="req">※必須</span></dt><dd><textarea name="naiyou"></textarea></dd>
</dl><button type="submit">確認画面へ</button><button type="reset">リセット</button></form>`,
    ),

  // 3. 姓名・カナ・電話3分割・郵便番号・都道府県・種別ラジオ・個人情報同意・ハニーポット（div レイアウト）
  "/split": () =>
    page(
      "お問い合わせ｜株式会社テスト商事",
      `<h1>お問い合わせ</h1>
<form id="contact" action="/split" method="post">
<div class="form-row"><p class="label">お問い合わせ種別 <span class="req">必須</span></p>
  <label><input type="radio" name="kind" value="資料請求"> 資料請求</label>
  <label><input type="radio" name="kind" value="見積"> お見積り</label>
  <label><input type="radio" name="kind" value="採用"> 採用について</label>
  <label><input type="radio" name="kind" value="その他"> その他</label></div>
<div class="form-row"><p class="label">会社名 <span class="req">必須</span></p><input type="text" name="corp"></div>
<div class="form-row"><p class="label">お名前 <span class="req">必須</span></p><input type="text" name="name1" placeholder="山田"> <input type="text" name="name2" placeholder="太郎"></div>
<div class="form-row"><p class="label">フリガナ <span class="req">必須</span></p><input type="text" name="kana1" placeholder="ヤマダ"> <input type="text" name="kana2" placeholder="タロウ"></div>
<div class="form-row"><p class="label">メールアドレス <span class="req">必須</span></p><input type="email" name="mail"></div>
<div class="form-row"><p class="label">メールアドレス（確認用） <span class="req">必須</span></p><input type="email" name="mail_confirm"></div>
<div class="form-row"><p class="label">電話番号 <span class="req">必須</span></p><input type="text" name="tel1" size="4" maxlength="5">-<input type="text" name="tel2" size="4" maxlength="4">-<input type="text" name="tel3" size="4" maxlength="4"></div>
<div class="form-row"><p class="label">郵便番号</p><input type="text" name="zip" placeholder="1234567"></div>
<div class="form-row"><p class="label">都道府県</p><select name="pref"><option value="">--</option><option value="13">東京都</option><option value="19">山梨県</option><option value="22">静岡県</option></select></div>
<div class="form-row"><p class="label">ご住所</p><input type="text" name="addr"></div>
<div class="hp"><p class="label">website</p><input type="text" name="website_hp" tabindex="-1"></div>
<div class="form-row"><p class="label">お問い合わせ内容 <span class="req">必須</span></p><textarea name="msg" maxlength="400"></textarea></div>
<div class="form-row"><label><input type="checkbox" name="news" value="1"> メールマガジンの配信を希望する</label></div>
<div class="form-row"><label><input type="checkbox" name="privacy" value="同意する" required> 個人情報の取り扱いに同意する</label></div>
<button type="submit">送信</button></form>`,
    ),

  // 4. 営業お断り
  "/refuse": () =>
    page(
      "お問い合わせ",
      `<h1>お問い合わせ</h1><p class="note">※営業・勧誘目的のお問い合わせはご遠慮ください。</p>
<form action="/refuse" method="post"><table>
<tr><th>お名前</th><td><input type="text" name="name" required></td></tr>
<tr><th>メール</th><td><input type="email" name="email" required></td></tr>
<tr><th>内容</th><td><textarea name="body" required></textarea></td></tr></table><button>送信</button></form>`,
    ),

  // 5. reCAPTCHA v2（チェックボックス）
  "/recaptcha": () =>
    page(
      "お問い合わせ",
      `<h1>お問い合わせ</h1><form action="/recaptcha" method="post"><table>
<tr><th>会社名</th><td><input type="text" name="company"></td></tr>
<tr><th>お名前</th><td><input type="text" name="name" required></td></tr>
<tr><th>メール</th><td><input type="email" name="email" required></td></tr>
<tr><th>内容</th><td><textarea name="body" required></textarea></td></tr></table>
<div class="g-recaptcha" data-sitekey="6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI" style="width:304px;height:78px;border:1px solid #ccc">reCAPTCHA</div>
<button>送信</button></form>`,
    ),

  // 6. Contact Form 7 風（Ajax 送信・同じページに完了メッセージ）
  "/cf7": () =>
    page(
      "お問い合わせ – テスト食堂",
      `<h1>お問い合わせ</h1>
<div class="wpcf7" id="wpcf7-f10-p2-o1"><form action="/cf7#wpcf7-f10-p2-o1" method="post" class="wpcf7-form init" data-status="init" novalidate>
<p><label> 会社・店舗名<br><span class="wpcf7-form-control-wrap" data-name="your-company"><input type="text" name="your-company" class="wpcf7-form-control wpcf7-text"></span></label></p>
<p><label> お名前（必須）<br><span class="wpcf7-form-control-wrap" data-name="your-name"><input type="text" name="your-name" class="wpcf7-form-control wpcf7-text wpcf7-validates-as-required" aria-required="true"></span></label></p>
<p><label> メールアドレス（必須）<br><span class="wpcf7-form-control-wrap" data-name="your-email"><input type="email" name="your-email" class="wpcf7-form-control wpcf7-email wpcf7-validates-as-required" aria-required="true"></span></label></p>
<p><label> 電話番号（ハイフンなし）<br><span class="wpcf7-form-control-wrap" data-name="your-tel"><input type="tel" name="your-tel" class="wpcf7-form-control wpcf7-tel"></span></label></p>
<p><label> 題名<br><span class="wpcf7-form-control-wrap" data-name="your-subject"><input type="text" name="your-subject" class="wpcf7-form-control wpcf7-text"></span></label></p>
<p><label> メッセージ本文<br><span class="wpcf7-form-control-wrap" data-name="your-message"><textarea name="your-message" class="wpcf7-form-control wpcf7-textarea"></textarea></span></label></p>
<p><span class="wpcf7-form-control-wrap" data-name="acceptance"><span class="wpcf7-form-control wpcf7-acceptance"><span class="wpcf7-list-item"><label><input type="checkbox" name="acceptance" value="1" aria-invalid="false"><span class="wpcf7-list-item-label">プライバシーポリシーに同意します</span></label></span></span></span></p>
<p><input type="submit" value="送信" class="wpcf7-form-control wpcf7-submit has-spinner"></p>
<div class="wpcf7-response-output" aria-hidden="true"></div></form></div>
<script>
document.querySelector(".wpcf7-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target; const fd = new FormData(f);
  f.setAttribute("data-status", "submitting");
  const res = await fetch("/cf7/feedback", { method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(Object.fromEntries(fd)) });
  const j = await res.json();
  setTimeout(() => {
    const st = j.status === "mail_sent" ? "sent" : "invalid";
    f.setAttribute("data-status", st); f.classList.remove("init"); f.classList.add(st);
    const out = f.querySelector(".wpcf7-response-output"); out.textContent = j.message; out.setAttribute("aria-hidden", "false");
    if (st === "sent") f.reset();
  }, 300);
});
</script>`,
    ),

  // 7. 電話はハイフンなし必須（pattern）
  "/strict": () =>
    page(
      "お問い合わせ",
      `<h1>お問い合わせ</h1><form action="/strict" method="post">
<label for="c">御社名*</label><input id="c" type="text" name="c" required>
<label for="n">氏名*</label><input id="n" type="text" name="n" required>
<label for="m">メールアドレス*</label><input id="m" type="email" name="m" required>
<label for="t">電話番号*（半角数字・ハイフンなし）</label><input id="t" type="tel" name="t" pattern="[0-9]{10,11}" required>
<label for="b">ご相談内容*</label><textarea id="b" name="b" required></textarea>
<input type="image" alt="送信する" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="width:120px;height:40px;border:1px solid #333"></form>`,
    ),
};

// 8. MW WP Form 風（同じ URL で 入力 → 確認 → 完了）
const mwInput = () =>
  page(
    "お問い合わせ",
    `<h1>お問い合わせ</h1><div class="mw_wp_form mw_wp_form_input"><form method="post" action="/mw">
<table><tr><th>会社名<span class="req">必須</span></th><td><input type="text" name="company"></td></tr>
<tr><th>お名前<span class="req">必須</span></th><td><input type="text" name="name"></td></tr>
<tr><th>ふりがな<span class="req">必須</span></th><td><input type="text" name="furigana" placeholder="やまだ たろう"></td></tr>
<tr><th>メールアドレス<span class="req">必須</span></th><td><input type="text" name="email"></td></tr>
<tr><th>お問い合わせ内容<span class="req">必須</span></th><td><textarea name="content"></textarea></td></tr></table>
<input type="submit" name="submitConfirm" value="確認画面へ"></form></div>`,
  );
PAGES["/mw"] = mwInput;

const thanks = (h = "送信が完了しました") => page("送信完了", `<h1>${h}</h1><p>お問い合わせありがとうございました。担当者よりご連絡いたします。</p>`);

function check(path, b) {
  const errs = [];
  const need = (k) => !String(b[k] ?? "").trim() && errs.push(`${k} は必須です`);
  if (path === "/simple") ["company", "your_name", "email", "body"].forEach(need);
  if (path === "/split") {
    ["corp", "name1", "name2", "kana1", "kana2", "mail", "mail_confirm", "tel1", "tel2", "tel3", "msg", "kind", "privacy"].forEach(need);
    if (b.kind && b.kind !== "その他") errs.push(`種別が想定外: ${b.kind}`);
    if (b.mail !== b.mail_confirm) errs.push("メール不一致");
    if (b.website_hp) errs.push("ハニーポットに入力あり");
    if (b.news) errs.push("メルマガにチェックあり");
    if (!/^[ァ-ヶー]+$/.test(b.kana1 ?? "")) errs.push(`カナ不正: ${b.kana1}`);
    if (!/^\d+$/.test(b.tel1 ?? "")) errs.push("電話1不正");
    if ((b.msg ?? "").length > 400) errs.push("本文が長すぎます");
  }
  if (path === "/strict") {
    ["c", "n", "m", "t", "b"].forEach(need);
    if (!/^\d{10,11}$/.test(b.t ?? "")) errs.push(`電話形式不正: ${b.t}`);
  }
  if (path === "/confirm/send") ["kaisha", "tantou", "mail", "youken", "naiyou"].forEach(need);
  return errs;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const send = (code, html, type = "text/html; charset=utf-8") => {
      res.writeHead(code, { "content-type": type });
      res.end(html);
    };
    if (p === "/__posts") return send(200, JSON.stringify(posts), "application/json");
    if (p === "/__reset") {
      posts.length = 0;
      return send(200, "ok", "text/plain");
    }
    if (req.method === "GET") {
      if (PAGES[p]) return send(200, PAGES[p]());
      if (p === "/confirm/thanks") return send(200, thanks("お問い合わせを受け付けました"));
      return send(404, page("404", "<h1>Not Found</h1>"));
    }
    const raw = await readBody(req);
    const b = parseForm(raw, req.headers["content-type"]);
    if (p === "/cf7/feedback") {
      const errs = [];
      if (!b["your-name"]) errs.push("your-name");
      if (!b["your-email"]) errs.push("your-email");
      if (!b.acceptance) errs.push("acceptance");
      if (b["your-tel"] && !/^\d+$/.test(b["your-tel"])) errs.push("tel-format");
      posts.push({ path: p, body: b, ok: !errs.length, errs });
      return send(200, JSON.stringify(errs.length ? { status: "validation_failed", message: "入力内容に問題があります。確認して再度お試しください。", errs } : { status: "mail_sent", message: "ありがとうございます。メッセージは送信されました。" }), "application/json");
    }
    if (p === "/mw") {
      if ("submitConfirm" in b) {
        const hidden = Object.entries(b).filter(([k]) => k !== "submitConfirm").map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
        return send(200, page("お問い合わせ", `<h1>お問い合わせ</h1><div class="mw_wp_form mw_wp_form_confirm"><form method="post" action="/mw"><table>${Object.entries(b).filter(([k]) => k !== "submitConfirm").map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("")}</table>${hidden}<input type="submit" name="submitBack" value="戻る"> <input type="submit" name="submit" value="送信する"></form></div>`));
      }
      const errs = [];
      ["company", "name", "furigana", "email", "content"].forEach((k) => !String(b[k] ?? "").trim() && errs.push(k));
      if (!/^[ぁ-ゖー\s　]+$/.test(b.furigana ?? "")) errs.push(`ふりがな不正: ${b.furigana}`);
      posts.push({ path: p, body: b, ok: !errs.length, errs });
      if (errs.length) return send(200, page("エラー", `<p class="err">${errs.join("<br>")}</p>`));
      return send(200, page("お問い合わせ", `<div class="mw_wp_form mw_wp_form_complete"><p>お問い合わせを送信しました。ありがとうございました。</p></div>`));
    }
    if (p === "/confirm/check") {
      const errs = check("/confirm/send", b);
      if (errs.length) return send(200, page("入力エラー", `<p class="err">${errs.join("<br>")}</p>`));
      const hidden = Object.entries(b).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
      return send(
        200,
        page(
          "入力内容の確認",
          `<h1>入力内容の確認</h1><p>以下の内容でよろしければ「送信する」ボタンを押してください。</p>
<table>${Object.entries(b).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("")}</table>
<form action="/confirm/send" method="post">${hidden}<button type="submit" name="back" formaction="/confirm">戻る</button> <button type="submit" name="go">送信する</button></form>`,
        ),
      );
    }
    if (p === "/confirm/send") {
      const errs = check(p, b);
      posts.push({ path: p, body: b, ok: !errs.length, errs });
      if (errs.length) return send(200, page("エラー", `<p class="err">${errs.join("<br>")}</p>`));
      res.writeHead(303, { location: "/confirm/thanks" });
      return res.end();
    }
    const errs = check(p, b);
    posts.push({ path: p, body: b, ok: !errs.length, errs });
    if (errs.length) return send(200, PAGES[p] ? PAGES[p]().replace("<form", `<div class="error">${errs.join(" / ")}</div><form`) : page("エラー", errs.join("<br>")));
    return send(200, thanks());
  });
}

export const getPosts = () => posts;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.argv[2] ?? 4399);
  createServer().listen(port, "127.0.0.1", () => console.log(`form fixture: http://127.0.0.1:${port}/`));
}
