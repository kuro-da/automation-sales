/**
 * フォームに入力する自社情報。
 * 優先順位: 事業別の環境変数 FORM_<事業ID>_* ＞ 事業定義 info.company（正式名称・電話・メール・住所・Web・担当）＞ 共通の FORM_*。
 */
import { getBusiness } from "../../businesses";
import type { SenderProfile } from "./types";

const KEYS: [keyof SenderProfile, string][] = [
  ["company", "COMPANY"],
  ["department", "DEPARTMENT"],
  ["position", "POSITION"],
  ["lastName", "LAST_NAME"],
  ["firstName", "FIRST_NAME"],
  ["lastNameKana", "LAST_NAME_KANA"],
  ["firstNameKana", "FIRST_NAME_KANA"],
  ["email", "EMAIL"],
  ["phone", "PHONE"],
  ["zip", "ZIP"],
  ["pref", "PREF"],
  ["address", "ADDRESS"],
  ["url", "URL"],
];

/** 送信に必須の項目（未設定なら送らない） */
export const REQUIRED_PROFILE: (keyof SenderProfile)[] = ["company", "lastName", "email", "phone"];

const env = (k: string) => (process.env[k] ?? "").trim();

const PREF_RE = /^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/;

/** 「〒409-3851 山梨県中巨摩郡昭和町河西1632-5」→ zip / pref / 残り */
export function parseJpAddress(s: string): { zip: string; pref: string; rest: string } {
  let t = (s ?? "").normalize("NFKC").trim();
  let zip = "";
  const z = /〒?\s*(\d{3})-?(\d{4})/.exec(t);
  if (z && t.indexOf(z[0]) <= 2) {
    zip = `${z[1]}-${z[2]}`;
    t = t.slice(t.indexOf(z[0]) + z[0].length).trim();
  }
  const m = PREF_RE.exec(t);
  return m ? { zip, pref: m[1], rest: t.slice(m[1].length).trim() } : { zip, pref: "", rest: t };
}

export function getSenderProfile(businessId?: string): { profile: SenderProfile; missing: string[] } {
  const p = Object.fromEntries(KEYS.map(([k, e]) => [k, env(`FORM_${e}`)])) as unknown as SenderProfile;
  const biz = businessId ? getBusiness(businessId) : undefined;
  const info = new Map((biz?.info?.company ?? []).map(([k, v]) => [k, v]));
  const ok = (v?: string) => !!v && !/未確認|未設定/.test(v);
  let bizIdentity = false;
  if (ok(info.get("正式名称"))) {
    p.company = info.get("正式名称")!;
    bizIdentity = true;
  }
  if (ok(info.get("電話"))) p.phone = info.get("電話")!;
  if (ok(info.get("メール"))) p.email = info.get("メール")!;
  if (ok(info.get("Web"))) p.url = info.get("Web")!;
  if (ok(info.get("住所"))) {
    const a = parseJpAddress(info.get("住所")!);
    if (a.zip) p.zip = a.zip;
    if (a.pref) p.pref = a.pref;
    p.address = a.rest;
  }
  if (ok(info.get("担当"))) {
    // 「石坂・井出」→ 先頭の方の姓。共通設定の名（下の名前）・カナは別人の物なので使わない
    const last = info.get("担当")!.split(/[・、,，/／\s]+/)[0];
    if (last && last !== p.lastName) {
      p.lastName = last;
      p.firstName = "";
      p.lastNameKana = "";
      p.firstNameKana = "";
    }
  }
  if (bizIdentity) p.department = "";
  // 事業別の環境変数が最優先
  if (businessId) {
    const pre = `FORM_${businessId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_`;
    for (const [k, e] of KEYS) {
      const v = env(pre + e);
      if (v) p[k] = v;
    }
  }
  const pre = businessId ? `FORM_${businessId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_` : "FORM_";
  const missing = REQUIRED_PROFILE.filter((k) => !p[k]).map((k) => {
    const e = KEYS.find(([kk]) => kk === k)![1];
    return businessId ? `FORM_${e}（または ${pre}${e}）` : `FORM_${e}`;
  });
  return { profile: p, missing };
}
