/**
 * 入力欄 → 自社情報の割り当て（決定的なルールを先に、残った必須欄だけ Claude に聞く）。
 * 営業お断り文言の検出と、文字数上限に合わせた本文の短縮もここ。
 */
import type { FieldRole, FormMessage, MappedField, RawField, SenderProfile } from "./types";

/* ------------------------------ 文字種 ------------------------------ */

export const toHiragana = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
export const toKatakana = (s: string) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const nfkc = (s: string) => (s ?? "").normalize("NFKC");

/* --------------------------- 営業お断り検出 --------------------------- */

// 「営業時間」「営業日」等は除外。対象語の後ろ40字以内に拒否表現があるものを拾う。
const REFUSAL_PATTERNS: RegExp[] = [
  /(営業(?!時間|日|所|カレンダー|中|再開|案内時間|部長)|セールス|売り?込み|勧誘|販売促進|商品・?サービスの(ご)?(案内|紹介|提案)|広告・?宣伝|広告掲載のご案内)[^。\n]{0,40}?(お断り|ご遠慮|禁止|お控え|固く?お断|受け付けて(い)?(ません|おりません)|受付(いた)?(し|致し)(ません|ておりません)|お受けして(い)?(ません|おりません)|対応(いた|致)?(し|でき)(かね|ません)|ご返信(は|を)?(いた|致)?(し|でき)かね|ご回答(は|を)?(いた|致)?(し|でき)かね|お返事(は|を)?(いた|致)?(し|でき)かね|返信(は|を)?(いた|致)?(し|でき)(かね|ません)|お答え(でき|いた)(ません|しかね))/,
  /(お断り|ご遠慮)[^。\n]{0,10}(営業|セールス|勧誘)(目的|活動|のご連絡|電話|メール)/,
  /\b(no (sales|solicitation)s?|solicitations? (are|is) not (accepted|welcome)|we do not accept (sales|solicitation))/i,
];

/** 営業お断りの文を返す（無ければ null） */
export function findRefusal(text: string): string | null {
  const t = (text ?? "").replace(/[ \t　]+/g, " ");
  for (const pat of REFUSAL_PATTERNS) {
    const re = new RegExp(pat.source, pat.flags.includes("g") ? pat.flags : pat.flags + "g");
    for (let m = re.exec(t); m; m = re.exec(t)) {
      // 「当社からの営業のご案内をお断りされる場合は…」のような自社配信の停止案内は対象外
      const after = t.slice(m.index + m[0].length, m.index + m[0].length + 6);
      const pre = t.slice(Math.max(0, m.index - 12), m.index);
      if (/^(され|になる|いただ|頂|を希望|の方は|の場合)/.test(after) || /(当社|弊社)(から|より)の?$/.test(pre)) continue;
      const start = Math.max(0, t.lastIndexOf("\n", m.index) + 1);
      let end = t.indexOf("\n", m.index + m[0].length);
      if (end < 0) end = t.length;
      return t.slice(Math.max(start, m.index - 40), Math.min(end, m.index + m[0].length + 40)).trim();
    }
  }
  return null;
}

/* --------------------------- ルール分類 --------------------------- */

const has = (s: string, re: RegExp) => re.test(s);
// 「姓」「お名前（姓）」「セイ」は姓、「名」「（名）」「メイ」は名。「ご担当者名」「氏名」「名前」「名称」は対象外
const SEI_RE = /^(姓|せい|セイ)(?!名)|[（(\s/・](姓|せい|セイ)([)）\s※*＊]|$)|苗字|名字|last ?name|family ?name/i;
const MEI_RE = /^(名|めい|メイ)(?!前|称|刺)|[（(\s/・](名|めい|メイ)([)）\s※*＊]|$)|下の名前|first ?name|given ?name/i;

/** 1欄の役割を推定する（グループ化前） */
export function classify(f: RawField): FieldRole {
  const label = nfkc(f.label);
  const nm = nfkc(`${f.name} ${f.id} ${f.autocomplete}`).toLowerCase();
  const ph = nfkc(f.placeholder);
  const all = `${label} ${ph}`;
  const t = f.type;

  if (t === "checkbox" || t === "radio") {
    const opts = f.options.map((o) => o.label).join(" ");
    if (has(`${label} ${opts}`, /同意|個人情報|プライバシー|privacy|agree|承諾|規約|ポリシー/i) && f.options.length <= 2) return "consent";
    if (has(label, /メルマガ|ニュースレター|newsletter|配信を希望|案内を希望|DM/i)) return "optout";
    if (has(label, /知った|きっかけ|どこで|経緯|ご覧になった|媒体/)) return "howKnow";
    return "inquiryType";
  }
  if (t === "select") {
    if (has(label, /都道府県|prefecture/i) || has(nm, /pref|prefecture|region|state/) || f.options.some((o) => o.label === "東京都") && f.options.length >= 47) return "pref";
    if (has(label, /知った|きっかけ|どこで|経緯|ご覧になった|媒体/)) return "howKnow";
    if (has(label, /役職|肩書|職位|position/i)) return "position";
    if (has(label, /国|country/i) && f.options.some((o) => /^(日本|Japan)/i.test(o.label))) return "country";
    if (has(label, /種別|種類|項目|件名|ご用件|用件|カテゴリ|category|type|内容|目的|区分|お問い?合わ?せ/i)) return "inquiryType";
    return "unknown";
  }
  if (t === "textarea") {
    if (has(label, /住所|所在地|address/i)) return "fullAddress";
    return "message";
  }
  if (t === "email" || has(all, /メール|mail|e-?mail/i) || has(nm, /mail/)) {
    if (has(all, /確認|再入力|もう一度|もう一回|confirm|again|re-?enter/i) || has(nm, /confirm|_conf|conf_|check|re_?mail|mail_?re|mail2|email2|again|_2$/)) return "emailConfirm";
    return "email";
  }
  if (has(all, /フリガナ|ふりがな|カナ|かな|ﾌﾘｶﾞﾅ|ﾖﾐｶﾞﾅ|よみがな|ヨミガナ|kana|furigana|reading/i) || has(nm, /kana|furi|yomi|ruby/)) {
    if (has(all, /会社|法人|企業|団体|屋号|社名/)) return "companyKana";
    const kl = label.replace(/^(フリガナ|ふりがな|カナ|よみがな|ヨミガナ)[\s/:：]*/, "");
    if (SEI_RE.test(kl) || has(nm, /last|sei\b|_sei|sei_|family/)) return "lastKana";
    if (MEI_RE.test(kl) || has(nm, /first|mei\b|_mei|mei_|given/)) return "firstKana";
    return "fullKana";
  }
  if (has(all, /会社|法人|企業|団体|御社|貴社|屋号|組織|社名|店舗名|勤務先|company|corporate|organization/i) || has(nm, /company|corp|organization|kaisha|houjin|shamei/)) {
    if (has(label, /部署|部門|所属/)) return "department";
    if (has(label, /URL|ホームページ|HP|サイト|web/i)) return "url";
    if (has(label, /住所|所在地/)) return "fullAddress";
    if (has(label, /電話|TEL/i)) return "phone";
    return "company";
  }
  if (has(all, /部署|部門|所属|department|division/i) || has(nm, /department|busho|division|section/)) return "department";
  if (has(all, /役職|肩書|position|title(?!.*件名)/i) && !has(all, /件名/) || has(nm, /position|yakushoku/)) return "position";
  if (has(all, /FAX|ファックス|ファクス/i) || has(nm, /fax/)) return "fax";
  if (t === "tel" || has(all, /電話|TEL|携帯|連絡先|phone/i) || has(nm, /tel|phone/)) return "phone";
  if (has(all, /郵便|〒|zip|postal|post code/i) || has(nm, /zip|postal|yubin|post_?code|postcode/)) return "zip";
  if (has(all, /都道府県/)) return "pref";
  if (has(all, /市区町村|市町村/)) return "city";
  if (has(all, /建物|ビル名|マンション|番地以降/)) return "building";
  if (has(all, /住所|所在地|address/i) || has(nm, /address|addr|jusho/)) return "fullAddress";
  if (t === "url" || has(all, /URL|ホームページ|HP|ウェブサイト|Webサイト|サイト/i) || has(nm, /url|website|homepage/)) return "url";
  if (has(all, /件名|タイトル|表題|subject/i) || has(nm, /subject|title|kenmei/)) return "subject";
  if (has(all, /氏名|名前|姓名|担当者|ご担当|name/i) || has(nm, /name|shimei|simei/)) {
    if (SEI_RE.test(label) || has(nm, /last_?name|lastname|sei\b|_sei|sei_|family/)) return "lastName";
    if (MEI_RE.test(label) || has(nm, /first_?name|firstname|mei\b|_mei|mei_|given/)) return "firstName";
    return "fullName";
  }
  if (SEI_RE.test(label)) return "lastName";
  if (MEI_RE.test(label)) return "firstName";
  if (has(all, /内容|本文|ご用件|ご質問|お問い?合わ?せ|メッセージ|message|comment|詳細|備考|ご相談/i)) return t === "text" ? "subject" : "message";
  return "unknown";
}

/** 同じ役割が連続する欄を分割役割に振り直す（姓/名・電話3分割・郵便2分割・メール確認） */
export function regroup(fields: RawField[], roles: FieldRole[]): FieldRole[] {
  const out = [...roles];
  let i = 0;
  while (i < out.length) {
    let j = i;
    while (j + 1 < out.length && out[j + 1] === out[i] && sameRow(fields[j + 1], fields[i])) j++;
    const n = j - i + 1;
    const r = out[i];
    if (n >= 2) {
      if (r === "fullName") (out[i] = "lastName"), (out[i + 1] = "firstName");
      else if (r === "fullKana") (out[i] = "lastKana"), (out[i + 1] = "firstKana");
      else if (r === "phone" && n >= 3) (out[i] = "phone1"), (out[i + 1] = "phone2"), (out[i + 2] = "phone3");
      else if (r === "fax" && n >= 3) (out[i] = "fax"), (out[i + 1] = "fax"), (out[i + 2] = "fax");
      else if (r === "zip") (out[i] = "zip1"), (out[i + 1] = "zip2");
      else if (r === "email") out[i + 1] = "emailConfirm";
    }
    i = j + 1;
  }
  // ラベル「姓」「名」が無くてもプレースホルダ（山田／太郎）で分かれている場合
  return out;
}

function sameRow(a: RawField, b: RawField): boolean {
  if (a.label && a.label === b.label) return true;
  if (a.row && a.row === b.row) return true;
  return false;
}

/* --------------------------- 値の組み立て --------------------------- */

function splitPhone(p: string): [string, string, string] {
  const n = nfkc(p).trim();
  const parts = n.split(/[-ー−‐\s()（）]+/).filter(Boolean);
  if (parts.length >= 3) return [parts[0], parts[1], parts.slice(2).join("")];
  const d = n.replace(/\D/g, "");
  if (/^0[789]0/.test(d)) return [d.slice(0, 3), d.slice(3, 7), d.slice(7)];
  if (/^0[36]/.test(d)) return [d.slice(0, 2), d.slice(2, 6), d.slice(6)];
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6)];
}

const wantsNoHyphen = (f: RawField) => /ハイフン(なし|無し|不要|を?入れず|を?除|抜き)|半角数字のみ|数字のみ/.test(nfkc(`${f.label} ${f.row} ${f.placeholder}`)) || (!!f.placeholder && /^\d{6,}$/.test(nfkc(f.placeholder).trim()));
const wantsHyphen = (f: RawField) => /ハイフン(あり|有り|を入れ|付き)/.test(nfkc(`${f.label} ${f.row}`)) || /\d-\d/.test(nfkc(f.placeholder));

function fitPattern(f: RawField, candidates: string[]): string {
  if (!f.pattern) return candidates[0];
  try {
    const re = new RegExp(`^(?:${f.pattern})$`);
    return candidates.find((c) => re.test(c)) ?? candidates[0];
  } catch {
    return candidates[0];
  }
}

function phoneValue(f: RawField, phone: string): string {
  const d = nfkc(phone).replace(/\D/g, "");
  const [a, b, c] = splitPhone(phone);
  const hy = `${a}-${b}-${c}`;
  if (wantsNoHyphen(f)) return fitPattern(f, [d, hy]);
  if (wantsHyphen(f)) return fitPattern(f, [hy, d]);
  return fitPattern(f, [hy, d]);
}

function zipValue(f: RawField, zip: string): string {
  const d = nfkc(zip).replace(/\D/g, "");
  const hy = d.length === 7 ? `${d.slice(0, 3)}-${d.slice(3)}` : d;
  if (wantsNoHyphen(f) || f.maxlength === 7) return fitPattern(f, [d, hy]);
  return fitPattern(f, [hy, d]);
}

/** 「山梨県中巨摩郡昭和町河西1632-5」→ 市区町村（郡＋町村まで）と残り */
export function splitCity(address: string): [string, string] {
  const m = /^(.+?郡.+?[町村]|.+?市.+?区|.+?[市区町村])(.*)$/.exec(address);
  return m ? [m[1], m[2]] : ["", address];
}

/** 文字数上限に合わせて本文を丁寧に短くする */
export function shortenMessage(body: string, max: number): string {
  const text = body.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!max || text.length <= max) return text;
  const closing = "詳細はご返信いただけましたらご案内いたします。";
  const compact = text.replace(/\n\n/g, "\n");
  if (compact.length <= max) return compact;
  const sentences = compact.split(/(?<=[。！？\n])/);
  let out = "";
  const room = Math.max(0, max - closing.length - 1);
  for (const s of sentences) {
    if ((out + s).length > room) break;
    out += s;
  }
  if (!out) return compact.slice(0, max);
  out = out.trimEnd();
  return out.length + 1 + closing.length <= max ? `${out}\n${closing}` : out.slice(0, max);
}

const clip = (v: string, f: RawField) => (f.maxlength && v.length > f.maxlength ? v.slice(0, f.maxlength) : v);

const INQUIRY_PREF: [RegExp, number][] = [
  [/営業|ご提案|提案|セールス|売り込み|業務提携|提携|協業|パートナー|取引(の)?(ご)?(相談|希望|について)|新規取引|仕入/, 10],
  [/その他|そのほか|other/i, 8],
  [/(サービス|商品|製品)(について|に関する|のご?相談|へのお問い?合わ?せ)|サービス・商品/, 6],
  [/一般|総合|法人/, 4],
  [/お問い?合わ?せ/, 2],
];
const INQUIRY_AVOID = /採用|求人|応募|エントリー|見積|注文|購入|予約|故障|修理|サポート|クレーム|苦情|返品|解約|退会|資料請求|個人情報の開示|取材|IR|株主|お客様の声/;

export function pickInquiry(options: { key: string; value: string; label: string }[]): { key: string; label: string } | null {
  const usable = options.filter((o) => o.label && !/選択|選んで|^-+$|^—+$|^please/i.test(o.label) && (o.value !== "" || o.key !== ""));
  if (!usable.length) return null;
  let best: { key: string; label: string; s: number } | null = null;
  for (const o of usable) {
    let s = 0;
    for (const [re, w] of INQUIRY_PREF) if (re.test(o.label)) s = Math.max(s, w);
    if (INQUIRY_AVOID.test(o.label)) s -= 20;
    if (!best || s > best.s) best = { key: o.key, label: o.label, s };
  }
  return best && best.s > -10 ? { key: best.key, label: best.label } : null;
}

function pickHowKnow(options: { key: string; value: string; label: string }[]) {
  const usable = options.filter((o) => o.label && !/選択|選んで|^-+$/.test(o.label) && (o.value !== "" || o.key !== ""));
  const pick = usable.find((o) => /インターネット|ネット検索|検索|web|ウェブ|ホームページ/i.test(o.label)) ?? usable.find((o) => /その他/.test(o.label));
  return pick ? { key: pick.key, label: pick.label } : null;
}

export interface MapOptions {
  isKatakanaDefault?: boolean;
}

/** ルールで割り当てる。値が決まらない必須欄は source:"none" のまま返す */
export function mapFields(fields: RawField[], p: SenderProfile, msg: FormMessage): MappedField[] {
  const roles = regroup(fields, fields.map(classify));
  // メッセージ欄が複数ある場合は「内容」らしい物を1つだけ本文にする
  const msgIdx = roles.map((r, i) => (r === "message" ? i : -1)).filter((i) => i >= 0);
  if (msgIdx.length > 1) {
    const best = msgIdx.find((i) => /内容|本文|お問い?合わ?せ|ご用件|ご質問|メッセージ|message|詳細/i.test(fields[i].label)) ?? msgIdx[msgIdx.length - 1];
    for (const i of msgIdx) if (i !== best) roles[i] = "unknown";
  }
  const [city, street] = splitCity(p.address);
  const [t1, t2, t3] = splitPhone(p.phone);
  const zipD = nfkc(p.zip).replace(/\D/g, "");

  return fields.map((f, i) => {
    const role = roles[i];
    const base: MappedField = { key: f.key, label: f.label || f.placeholder || f.name, type: f.type, required: f.required, role, value: "", display: "", source: "none" };
    const set = (v: string, note?: string): MappedField => {
      const val = clip(v, f);
      return val ? { ...base, value: val, display: val, source: "rule", note } : base;
    };
    const lbl = nfkc(`${f.label} ${f.placeholder}`);
    const hira = /ふりがな|ひらがな|よみがな/.test(lbl) || (!!f.placeholder && /^[ぁ-ゖー\s]+$/.test(f.placeholder.trim()));
    const kana = (s: string) => (hira ? toHiragana(s) : toKatakana(s));
    const sp = /全角スペース|スペースを?(入れ|空け)/.test(lbl) ? "　" : " ";
    switch (role) {
      case "company":
        return set(p.company);
      case "department":
        return set(p.department);
      case "position": {
        if (f.type === "select") {
          const usable = f.options.filter((o) => o.value !== "" && !/選択|選んで|^-+$/.test(o.label));
          const o =
            (p.position && usable.find((x) => x.label.includes(p.position))) ||
            (f.required ? usable.find((x) => /担当者|一般|スタッフ|社員|その他/.test(x.label)) : undefined);
          return o ? { ...base, value: o.value, display: o.label, source: "rule" } : base;
        }
        return set(p.position);
      }
      case "fullName":
        return set(p.firstName ? `${p.lastName}${sp}${p.firstName}` : p.lastName);
      case "lastName":
        return set(p.lastName);
      case "firstName":
        return set(p.firstName);
      case "fullKana":
        return set(p.lastNameKana ? kana(p.firstNameKana ? `${p.lastNameKana}${sp}${p.firstNameKana}` : p.lastNameKana) : "");
      case "lastKana":
        return set(kana(p.lastNameKana));
      case "firstKana":
        return set(kana(p.firstNameKana));
      case "email":
      case "emailConfirm":
        return set(p.email);
      case "phone":
        return set(p.phone ? phoneValue(f, p.phone) : "");
      case "phone1":
        return set(p.phone ? t1 : "");
      case "phone2":
        return set(p.phone ? t2 : "");
      case "phone3":
        return set(p.phone ? t3 : "");
      case "zip":
        return set(zipD ? zipValue(f, zipD) : "");
      case "zip1":
        return set(zipD.slice(0, 3));
      case "zip2":
        return set(zipD.slice(3));
      case "pref": {
        if (f.type === "select") {
          const o = f.options.find((x) => p.pref && (x.label === p.pref || x.value === p.pref || x.label.startsWith(p.pref.replace(/[都道府県]$/, ""))));
          return o ? { ...base, value: o.value, display: o.label, source: "rule" } : base;
        }
        return set(p.pref);
      }
      case "city":
        return set(city || p.address);
      case "address": {
        const hasCity = roles.includes("city");
        return set(hasCity ? street : p.address);
      }
      case "building":
        return base; // 建物名は任意が多い。番地欄に全部入れる
      case "fullAddress": {
        const prefField = roles.includes("pref");
        const hasCity = roles.includes("city");
        return set(hasCity ? street : prefField ? p.address : `${p.pref}${p.address}`);
      }
      case "url":
        return set(p.url);
      case "subject":
        return set(msg.subject);
      case "message": {
        const body = shortenMessage(msg.body, f.maxlength);
        return body ? { ...base, value: body, display: body.length > 60 ? `${body.slice(0, 60)}…（${body.length}字）` : body, source: "rule", note: body.length < msg.body.length ? `上限${f.maxlength}字に合わせて短縮` : undefined } : base;
      }
      case "country": {
        const o = f.options.find((x) => /^(日本|Japan)/i.test(x.label));
        return o ? { ...base, value: o.value, display: o.label, source: "rule" } : base;
      }
      case "inquiryType": {
        if (f.type === "checkbox" && !f.required) return base; // 任意のチェックは付けない
        const pick = pickInquiry(f.options);
        if (!pick) return base;
        return { ...base, value: pick.key, display: pick.label, source: "rule" };
      }
      case "howKnow": {
        if (!f.required && f.type !== "select") return base;
        const pick = pickHowKnow(f.options);
        return pick ? { ...base, value: pick.key, display: pick.label, source: "rule" } : base;
      }
      case "consent": {
        const o = f.options[0];
        return o ? { ...base, value: o.key, display: "チェック", source: "rule" } : base;
      }
      case "optout":
        return { ...base, display: "（チェックしない）" };
      case "fax":
      case "companyKana":
      case "unknown":
      default:
        return base;
    }
  });
}

/** 必須なのに値が決まらない欄 */
export function unmappedRequired(m: MappedField[]): MappedField[] {
  return m.filter((f) => f.required && !f.value && f.role !== "optout" && f.role !== "building");
}

/** プロフィールが原因で埋まらない欄（AI に推測させず、設定を促す） */
export const IDENTITY_ROLES: FieldRole[] = ["company", "lastName", "firstName", "fullName", "lastKana", "firstKana", "fullKana", "email", "emailConfirm", "phone", "phone1", "phone2", "phone3", "zip", "zip1", "zip2", "pref", "city", "address", "fullAddress", "department", "url"];

export const ROLE_ENV_HINT: Partial<Record<FieldRole, string>> = {
  company: "FORM_COMPANY",
  department: "FORM_DEPARTMENT",
  lastName: "FORM_LAST_NAME",
  firstName: "FORM_FIRST_NAME",
  fullName: "FORM_LAST_NAME / FORM_FIRST_NAME",
  lastKana: "FORM_LAST_NAME_KANA",
  firstKana: "FORM_FIRST_NAME_KANA",
  fullKana: "FORM_LAST_NAME_KANA / FORM_FIRST_NAME_KANA",
  email: "FORM_EMAIL",
  emailConfirm: "FORM_EMAIL",
  phone: "FORM_PHONE",
  phone1: "FORM_PHONE",
  phone2: "FORM_PHONE",
  phone3: "FORM_PHONE",
  zip: "FORM_ZIP",
  zip1: "FORM_ZIP",
  zip2: "FORM_ZIP",
  pref: "FORM_PREF",
  city: "FORM_ADDRESS",
  address: "FORM_ADDRESS",
  fullAddress: "FORM_PREF / FORM_ADDRESS",
  url: "FORM_URL",
};
