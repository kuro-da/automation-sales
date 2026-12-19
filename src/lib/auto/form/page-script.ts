/**
 * ブラウザ内で実行する検出スクリプト（文字列で渡す。バンドラの変換で関数が壊れないようにするため）。
 * 各入力欄に data-mbf="f<n>" を付け、フォーム・ラベル・必須・選択肢・CAPTCHA・問い合わせリンクを返す。
 * 戻り値は types.ts の RawPage。
 */
export const DETECT_JS = String.raw`(() => {
  const clean = (s) => (s || "").replace(/[\s　]+/g, " ").trim();
  const cut = (s, n) => { s = clean(s); return s.length > n ? s.slice(0, n) : s; };
  let seq = Number(document.documentElement.getAttribute("data-mbf-seq") || "0");
  const keyOf = (el) => {
    let k = el.getAttribute("data-mbf");
    if (!k) { k = "f" + (++seq); el.setAttribute("data-mbf", k); }
    return k;
  };
  const CONTROL = "input,select,textarea,button";
  const textNoControls = (node) => {
    if (!node) return "";
    const c = node.cloneNode(true);
    c.querySelectorAll("select,textarea,script,style,option").forEach((n) => n.remove());
    return clean(c.textContent || "");
  };
  const isShown = (el) => {
    if (!el || !el.getClientRects) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return false;
    if (el.closest("[hidden],[aria-hidden=true]")) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.right < -500 || r.bottom < -500) return false;
    if (Number(st.opacity) === 0) return false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const ps = getComputedStyle(p);
      if (ps.display === "none" || ps.visibility === "hidden") return false;
      if ((ps.overflow === "hidden" || ps.overflowX === "hidden") && (p.clientHeight === 0 || p.clientWidth === 0)) return false;
      p = p.parentElement;
    }
    return true;
  };
  // radio/checkbox はカスタムデザインで input 自体が隠れていることが多いので label の可視性も見る
  const isShownChoice = (el) => {
    if (isShown(el)) return true;
    const lab = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest("label");
    if (lab && isShown(lab)) return true;
    const st = getComputedStyle(el);
    if (st.display === "none") {
      const par = el.parentElement;
      return !!(par && isShown(par) && clean(par.textContent).length > 0);
    }
    return false;
  };
  const prevText = (start, stop) => {
    let node = start;
    for (let depth = 0; depth < 4 && node && node !== stop; depth++) {
      let sib = node.previousSibling;
      while (sib) {
        if (sib.nodeType === 3) {
          const t = clean(sib.textContent);
          if (t) return t;
        } else if (sib.nodeType === 1) {
          const e = sib;
          if (!/^(SCRIPT|STYLE|BR|HR)$/.test(e.tagName)) {
            if (e.querySelector && e.querySelector("input:not([type=hidden]),select,textarea")) return "";
            const t = clean(e.innerText || e.textContent || "");
            if (t) return t;
          }
        }
        sib = sib.previousSibling;
      }
      node = node.parentElement;
      if (node && node.tagName === "FORM") break;
    }
    return "";
  };
  const rowOf = (el, groupSize) => {
    let best = el.parentElement || el;
    let p = el.parentElement;
    for (let i = 0; i < 7 && p && p.tagName !== "FORM" && p !== document.body; i++) {
      const ctrls = Array.from(p.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea")).filter((c) => c.type === "radio" || c.type === "checkbox" ? isShownChoice(c) : isShown(c));
      const names = new Set(ctrls.map((c) => c.name || c.getAttribute("data-mbf") || Math.random()));
      const txt = clean(p.innerText || "");
      if (names.size > Math.max(1, groupSize) + 3 || txt.length > 600) break;
      best = p;
      if (/^(TR|DL|LI|FIELDSET)$/.test(p.tagName)) break;
      if (names.size > 1 && p.tagName === "DIV" && txt.length > 40) break;
      p = p.parentElement;
    }
    return best;
  };
  const rowLabel = (el) => {
    const cell = el.closest("td,dd");
    if (cell) {
      if (cell.tagName === "TD") {
        const tr = cell.closest("tr");
        const th = tr && tr.querySelector("th");
        if (th) return textNoControls(th);
        const tds = tr ? Array.from(tr.children) : [];
        if (tds.length > 1 && tds[0] !== cell && !tds[0].querySelector(CONTROL)) return textNoControls(tds[0]);
      } else {
        let dt = cell.previousElementSibling;
        while (dt && dt.tagName !== "DT") dt = dt.previousElementSibling;
        if (dt) return textNoControls(dt);
      }
    }
    return "";
  };
  const labelFor = (el) => {
    const parts = [];
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) parts.push(textNoControls(l));
    }
    const wrap = el.closest("label");
    if (wrap && el.type !== "radio" && el.type !== "checkbox") parts.push(textNoControls(wrap));
    const al = el.getAttribute("aria-label");
    if (al) parts.push(clean(al));
    const lb = el.getAttribute("aria-labelledby");
    if (lb) lb.split(/\s+/).forEach((id) => { const n = document.getElementById(id); if (n) parts.push(textNoControls(n)); });
    const rl = rowLabel(el);
    if (rl) parts.push(rl);
    if (!parts.filter(Boolean).length) {
      const pt = prevText(el, null);
      if (pt) parts.push(pt);
    }
    if (!parts.filter(Boolean).length) {
      const t = el.getAttribute("title");
      if (t) parts.push(clean(t));
    }
    return cut(Array.from(new Set(parts.filter(Boolean))).join(" / "), 140);
  };
  const choiceLabel = (el) => {
    let t = "";
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t = textNoControls(l); }
    if (!t) { const w = el.closest("label"); if (w) t = textNoControls(w); }
    if (!t) {
      let n = el.nextSibling;
      while (n && !t) { t = clean(n.textContent || ""); if (n.nodeType === 1 && n.matches(CONTROL)) break; n = n.nextSibling; }
    }
    if (!t) { const p = el.parentElement; if (p && p.querySelectorAll("input").length === 1) t = textNoControls(p); }
    return cut(t || el.value || "", 80);
  };
  const groupLabel = (els) => {
    const first = els[0];
    const fs = first.closest("fieldset");
    if (fs) { const lg = fs.querySelector("legend"); if (lg) return cut(textNoControls(lg), 140); }
    const rl = rowLabel(first);
    if (rl) return cut(rl, 140);
    // 全選択肢を含む最小の祖先の直前テキスト
    let anc = first.parentElement;
    while (anc && !els.every((e) => anc.contains(e))) anc = anc.parentElement;
    const lab = anc && anc.closest("label");
    if (lab) anc = lab.parentElement;
    const pt = anc ? prevText(anc, null) : "";
    if (pt) return cut(pt, 140);
    const al = first.getAttribute("aria-label");
    return cut(al || first.name || "", 140);
  };
  const reqOf = (el, label, row) => {
    if (el.required || el.getAttribute("aria-required") === "true") return true;
    const cls = (el.className && typeof el.className === "string" ? el.className : "") + " " + ((el.closest("[class]") || {}).className || "");
    if (/wpcf7-validates-as-required|(^|\s)(required|is-required|validate\[required)/i.test(cls)) return true;
    if (/任意/.test(label)) return false;
    if (/必須|[*＊]|required/i.test(label)) return true;
    if (/必須/.test(row) && !/任意/.test(row)) return true;
    return false;
  };
  const typeOf = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "textarea") return "textarea";
    if (tag === "select") return "select";
    const t = (el.getAttribute("type") || "text").toLowerCase();
    if (["email", "tel", "url", "number", "radio", "checkbox", "date", "file", "password"].includes(t)) return t;
    return "text";
  };

  const scanRoot = (root, index) => {
    const all = Array.from(root.querySelectorAll("input,select,textarea")).filter((el) => {
      const t = (el.getAttribute("type") || "").toLowerCase();
      if (["hidden", "submit", "button", "image", "reset", "search"].includes(t)) return false;
      if (el.disabled) return false;
      if (t === "radio" || t === "checkbox") return isShownChoice(el);
      if (el.getAttribute("tabindex") === "-1" && /hp|honey|trap|bot/i.test((el.name || "") + (el.id || "") + (el.className || ""))) return false;
      return isShown(el);
    });
    const fields = [];
    const seen = new Set();
    for (const el of all) {
      const type = typeOf(el);
      if (type === "radio" || type === "checkbox") {
        const gname = el.name || el.getAttribute("data-mbf") || "";
        if (seen.has("g:" + gname)) continue;
        seen.add("g:" + gname);
        const els = el.name ? all.filter((x) => x.name === el.name && typeOf(x) === type) : [el];
        const label = els.length === 1 && type === "checkbox" ? (groupLabel(els) + " / " + choiceLabel(el)) : groupLabel(els);
        const row = cut((rowOf(els[0], els.length).innerText || ""), 300);
        fields.push({
          key: keyOf(els[0]), tag: "input", type, name: el.name || "", id: el.id || "",
          label: cut(label, 160), row, placeholder: "", autocomplete: "",
          required: els.some((x) => reqOf(x, label, row)),
          maxlength: 0, pattern: "",
          options: els.map((x) => ({ key: keyOf(x), value: x.value || "", label: choiceLabel(x) })),
        });
        continue;
      }
      const label = labelFor(el);
      const row = cut((rowOf(el, 1).innerText || ""), 300);
      const f = {
        key: keyOf(el), tag: el.tagName.toLowerCase(), type, name: el.name || "", id: el.id || "",
        label, row, placeholder: cut(el.getAttribute("placeholder") || "", 80), autocomplete: el.getAttribute("autocomplete") || "",
        required: reqOf(el, label, row),
        maxlength: Number(el.getAttribute("maxlength")) > 0 ? Number(el.getAttribute("maxlength")) : 0,
        pattern: el.getAttribute("pattern") || "",
        options: [],
      };
      if (type === "select") f.options = Array.from(el.options).map((o) => ({ key: o.value, value: o.value, label: cut(o.textContent || "", 80) }));
      fields.push(f);
    }
    const btnSel = "button,input[type=submit],input[type=image],input[type=button],a[role=button],a.btn,a.button,[role=button]";
    let btns = Array.from(root.querySelectorAll(btnSel));
    if (root.tagName === "FORM" && root.id) btns = btns.concat(Array.from(document.querySelectorAll('[form="' + CSS.escape(root.id) + '"]')));
    const buttons = btns.filter(isShown).map((b) => ({
      key: keyOf(b),
      text: cut(b.innerText || b.value || b.getAttribute("alt") || b.getAttribute("aria-label") || "", 60),
      type: (b.getAttribute("type") || (b.tagName === "BUTTON" ? "submit" : b.tagName.toLowerCase())).toLowerCase(),
    })).filter((b) => !/戻る|リセット|クリア|修正|やり直|検索|閉じる|reset|clear|back|search|close/i.test(b.text));

    const idc = ((root.id || "") + " " + (typeof root.className === "string" ? root.className : "") + " " + (root.getAttribute("action") || "") + " " + (root.getAttribute("role") || "")).toLowerCase();
    let score = fields.length;
    if (fields.some((f) => f.type === "textarea")) score += 6;
    if (fields.some((f) => f.type === "email" || /mail/i.test(f.name + f.label))) score += 3;
    if (fields.some((f) => f.type === "password")) score -= 30;
    if (/search|login|signin|newsletter|subscribe/.test(idc)) score -= 20;
    if (fields.length <= 1) score -= 10;
    if (/contact|inquiry|toiawase|otoiawase|wpcf7|mw_wp_form|form/.test(idc)) score += 2;
    const kind = root.closest(".wpcf7") || /wpcf7/.test(idc) ? "cf7" : (root.closest(".mw_wp_form") || /mw_wp_form/.test(idc) ? "mwwp" : "generic");
    return { index, score, action: root.getAttribute ? (root.getAttribute("action") || "") : "", kind, fields, buttons };
  };

  const forms = Array.from(document.querySelectorAll("form")).map((f, i) => scanRoot(f, i));
  // form 要素の外にある入力欄（JS 送信のフォーム）
  const orphan = Array.from(document.querySelectorAll("input:not([type=hidden]),textarea,select")).filter((el) => !el.closest("form") && isShown(el));
  if (orphan.length >= 2) {
    let anc = orphan[0].parentElement;
    while (anc && !orphan.every((e) => anc.contains(e))) anc = anc.parentElement;
    if (anc) forms.push(scanRoot(anc, -1));
  }

  // CAPTCHA
  const captcha = [];
  const add = (kind, detail) => captcha.push({ kind, detail });
  document.querySelectorAll(".g-recaptcha,[data-sitekey]").forEach((el) => {
    const cls = typeof el.className === "string" ? el.className : "";
    if (/h-captcha/.test(cls)) return;
    if (/cf-turnstile/.test(cls)) return;
    const size = el.getAttribute("data-size") || "";
    if (size === "invisible") add("recaptcha_invisible", "reCAPTCHA（invisible）");
    else if (/g-recaptcha/.test(cls)) add("recaptcha_v2", "reCAPTCHA v2（チェックボックス）");
  });
  document.querySelectorAll("iframe").forEach((f) => {
    const src = f.getAttribute("src") || "";
    if (/recaptcha\/(api2|enterprise)\/anchor/.test(src)) {
      if (/size=invisible/.test(src)) add("recaptcha_invisible", "reCAPTCHA（invisible）");
      else if (isShown(f)) add("recaptcha_v2", "reCAPTCHA v2（チェックボックス）");
    }
    if (/hcaptcha\.com/.test(src) && isShown(f)) add("hcaptcha", "hCaptcha");
    if (/challenges\.cloudflare\.com/.test(src)) add("turnstile", "Cloudflare Turnstile");
  });
  if (document.querySelector(".h-captcha")) add("hcaptcha", "hCaptcha");
  if (document.querySelector(".cf-turnstile")) add("turnstile", "Cloudflare Turnstile");
  const capInput = Array.from(document.querySelectorAll("input")).find((i) => /captcha|captchar|siimage|security_?code|kakunin_?code|auth_?code|認証/i.test((i.name || "") + " " + (i.id || "") + " " + (typeof i.className === "string" ? i.className : "")) && isShown(i));
  const capImg = Array.from(document.querySelectorAll("img")).find((i) => /captcha|securimage|siimage/i.test((i.getAttribute("src") || "") + " " + (i.id || "") + " " + (typeof i.className === "string" ? i.className : "")) || /画像認証|captcha/i.test(i.getAttribute("alt") || ""));
  if (capInput || capImg) add("image", "画像認証（文字入力）");
  if (document.querySelector(".wpcf7-quiz,input[name*=quiz]")) add("quiz", "クイズ形式の認証");
  const v3 = Array.from(document.querySelectorAll("script[src]")).some((s) => /recaptcha\/(api|enterprise)\.js\?[^"]*render=(?!explicit)/.test(s.getAttribute("src") || ""));
  if (v3 || document.querySelector(".grecaptcha-badge")) add("recaptcha_v3", "reCAPTCHA v3（不可視）");

  // 問い合わせらしきリンク
  const here = location.hostname.replace(/^www\./, "");
  const links = [];
  document.querySelectorAll("a[href]").forEach((a) => {
    const href = a.href || "";
    if (!/^https?:/i.test(href)) return;
    let u; try { u = new URL(href); } catch (e) { return; }
    const host = u.hostname.replace(/^www\./, "");
    if (host !== here && !host.endsWith("." + here) && !here.endsWith("." + host)) return;
    const text = cut(a.innerText || a.getAttribute("title") || (a.querySelector("img") && a.querySelector("img").getAttribute("alt")) || "", 60);
    const hp = (u.pathname + u.search).toLowerCase();
    let score = 0;
    if (/お問い?合わ?せ|問い?合わ?せ|お問合せ|ご相談|コンタクト/.test(text)) score += 6;
    if (/^お問い?合わ?せ$|^お問合せ$|^contact$/i.test(text)) score += 2;
    if (/contact|inquiry|enquiry|toiawase|otoiawase|form/.test(hp)) score += 4;
    if (/法人|その他|一般|企業|サービス|総合/.test(text)) score += 1;
    if (/採用|求人|recruit|entry|エントリー|ログイン|login|会員|予約|reserve|reservation|カート|cart|資料請求|見積|サポート|support|faq|よくある/i.test(text + " " + hp)) score -= 7;
    if (/^mailto:|^tel:/i.test(href)) score = -10;
    if (score > 3 && u.href.split("#")[0] !== location.href.split("#")[0]) links.push({ href: u.href.split("#")[0], text, score });
  });
  links.sort((a, b) => b.score - a.score);

  document.documentElement.setAttribute("data-mbf-seq", String(seq));
  return {
    url: location.href,
    title: document.title || "",
    text: (document.body ? document.body.innerText || "" : "").slice(0, 60000),
    captcha,
    forms: forms.filter((f) => f.fields.length > 0).sort((a, b) => b.score - a.score),
    links: links.slice(0, 8),
  };
})()`;

/** 送信後の状態を調べるスクリプト。CF7 の状態・完了文言・エラー表示・確認画面らしさを返す。 */
export const RESULT_JS = String.raw`(() => {
  const clean = (s) => (s || "").replace(/[\s　]+/g, " ").trim();
  const isShown = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden"; };
  const cf7 = document.querySelector("form.wpcf7-form");
  const cf7Status = cf7 ? (cf7.getAttribute("data-status") || (cf7.classList.contains("sent") ? "sent" : (cf7.classList.contains("invalid") ? "invalid" : (cf7.classList.contains("failed") ? "failed" : (cf7.classList.contains("spam") ? "spam" : ""))))) : "";
  const out = document.querySelector(".wpcf7-response-output");
  const oldOk = !!document.querySelector(".wpcf7-mail-sent-ok");
  const errEls = Array.from(document.querySelectorAll(".wpcf7-not-valid-tip,.error,.errors,.err,.error-message,.form-error,.invalid-feedback,.is-error,.mw_wp_form .error,[role=alert],.help-block.with-errors,.alert-danger"))
    .filter(isShown).map((e) => clean(e.innerText)).filter((t) => t && t.length < 200);
  const btns = Array.from(document.querySelectorAll("button,input[type=submit],input[type=image],input[type=button],a[role=button],a.btn,a.button")).filter(isShown).map((b) => {
    let k = b.getAttribute("data-mbf");
    if (!k) { k = "r" + Math.random().toString(36).slice(2, 9); b.setAttribute("data-mbf", k); }
    return { key: k, text: clean(b.innerText || b.value || b.getAttribute("alt") || "").slice(0, 60) };
  });
  const editable = Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]),textarea,select")).filter(isShown).length;
  return {
    url: location.href,
    title: document.title || "",
    text: (document.body ? document.body.innerText || "" : "").slice(0, 30000),
    cf7Status: cf7Status || (oldOk ? "sent" : ""),
    cf7Output: out ? clean(out.innerText) : "",
    errors: Array.from(new Set(errEls)).slice(0, 6),
    buttons: btns,
    editable,
  };
})()`;
