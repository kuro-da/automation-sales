/** 問い合わせフォーム自動送信の型定義（ブラウザ内スクリプトの戻り値とマッピング結果） */

export type FieldType = "text" | "email" | "tel" | "url" | "number" | "textarea" | "select" | "radio" | "checkbox" | "date" | "file" | "password";

export interface FieldOption {
  key: string; // radio/checkbox: 個々の input の data-mbf / select: option の value
  value: string;
  label: string;
}

/** ページ内で検出した入力欄（radio/checkbox は name ごとに1グループ） */
export interface RawField {
  key: string; // data-mbf 属性値（radio/checkbox グループは先頭要素のキー）
  tag: string;
  type: FieldType;
  name: string;
  id: string;
  label: string; // ラベル文字列（label for / 囲み label / th / dt / aria / 直前のテキスト）
  row: string; // 行全体のテキスト（必須表示・「ハイフンなし」等のヒント用）
  placeholder: string;
  autocomplete: string;
  required: boolean;
  maxlength: number; // 0 = 指定なし
  pattern: string;
  options: FieldOption[];
}

export interface RawButton {
  key: string;
  text: string;
  type: string;
}

export interface RawForm {
  index: number;
  score: number;
  action: string;
  kind: "cf7" | "mwwp" | "generic";
  fields: RawField[];
  buttons: RawButton[];
}

export interface RawLink {
  href: string;
  text: string;
  score: number;
}

export type CaptchaKind = "recaptcha_v2" | "hcaptcha" | "turnstile" | "image" | "quiz" | "recaptcha_v3" | "recaptcha_invisible";

export interface RawPage {
  url: string;
  title: string;
  text: string;
  captcha: { kind: CaptchaKind; detail: string }[];
  forms: RawForm[];
  links: RawLink[];
}

/** 入力欄の役割（ルールまたは AI で決める） */
export type FieldRole =
  | "company"
  | "companyKana"
  | "department"
  | "position"
  | "fullName"
  | "lastName"
  | "firstName"
  | "fullKana"
  | "lastKana"
  | "firstKana"
  | "email"
  | "emailConfirm"
  | "phone"
  | "phone1"
  | "phone2"
  | "phone3"
  | "fax"
  | "zip"
  | "zip1"
  | "zip2"
  | "pref"
  | "country"
  | "city"
  | "address"
  | "building"
  | "fullAddress"
  | "url"
  | "subject"
  | "message"
  | "inquiryType"
  | "consent"
  | "howKnow"
  | "optout" // メルマガ希望など（チェックしない）
  | "unknown";

export interface MappedField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  role: FieldRole;
  value: string; // テキストの値 / select の value / radio・checkbox は選んだ option の key（複数は改行区切り）
  display: string; // 画面表示用（選んだ選択肢のラベル等）
  source: "rule" | "ai" | "none";
  note?: string;
}

export interface SenderProfile {
  company: string;
  department: string;
  position: string;
  lastName: string;
  firstName: string;
  lastNameKana: string; // カタカナ
  firstNameKana: string;
  email: string;
  phone: string;
  zip: string;
  pref: string;
  address: string; // 都道府県より後ろ（市区町村・番地・建物）
  url: string;
}

export interface FormMessage {
  subject: string;
  body: string;
}

export type FormStatus = "submitted" | "dry" | "captcha" | "refused" | "unsupported" | "failed";

export interface InspectResult {
  ok: boolean;
  status: "ready" | "refused" | "captcha" | "unsupported" | "noform" | "error";
  inputUrl: string;
  formUrl: string;
  hops: string[];
  detail: string;
  refusal?: string; // 営業お断りの該当文
  captcha?: { kind: CaptchaKind; detail: string }[];
  formKind?: RawForm["kind"];
  frameUrl?: string;
  fields: MappedField[];
  unmappedRequired: string[];
  submitButton?: string;
}

export interface SubmitOutcome {
  status: FormStatus;
  detail: string;
  formUrl: string;
  clicked: boolean; // 最終送信ボタンを押したか（結果不明でも同一ドメインへの再送を防ぐ）
  shots: string[]; // 保存したスクリーンショットのファイル名
  inspect?: InspectResult;
}
