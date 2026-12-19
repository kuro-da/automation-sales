/**
 * /setup の項目定義（サーバーとブラウザの両方から読む。値は持たない）。
 */
export type FieldKind = "text" | "secret" | "number" | "select" | "bool" | "email" | "url";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  /** select で一覧に無い値を直接入力できる */
  allowCustom?: boolean;
  required?: boolean;
  wide?: boolean;
}

export type SectionId = "ai" | "company" | "smtp" | "imap" | "form" | "public" | "line";

/** 選べるモデル（Claude API の現行ID） */
export const MODEL_OPTIONS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5（最も賢い・$4/$20）" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5（速さと賢さのバランス・$2/$10）" },
  { value: "claude-haiku-5-5", label: "Claude Haiku 5.5（最安・高速・$0.10/$0.50）" },
  { value: "claude-sonnet-5", label: "Claude Sonnet 5（従来の既定）" },
  { value: "claude-opus-5", label: "Claude Opus 5" },
];

export const SECTIONS: Record<Exclude<SectionId, "line" | "company">, FieldDef[]> = {
  ai: [
    { key: "ANTHROPIC_API_KEY", label: "Anthropic APIキー", kind: "secret", required: true, wide: true, placeholder: "sk-ant-…", help: "https://console.anthropic.com/ で発行します。" },
    { key: "ANTHROPIC_MODEL", label: "メインのモデル（文面・判定）", kind: "select", options: MODEL_OPTIONS, allowCustom: true, help: "未設定なら claude-sonnet-5。" },
    {
      key: "ANTHROPIC_SCOUT_MODEL",
      label: "発掘・調査（Web検索）のモデル",
      kind: "select",
      options: [{ value: "", label: "メインと同じ" }, ...MODEL_OPTIONS],
      allowCustom: true,
      help: "件数が多いので安いモデル（Haiku）にすると費用を抑えられます。",
    },
  ],
  smtp: [
    { key: "SMTP_HOST", label: "SMTPサーバー", kind: "text", required: true, placeholder: "smtp.example.co.jp" },
    { key: "SMTP_PORT", label: "ポート", kind: "number", placeholder: "587", help: "通常 587（STARTTLS）。465 のときは下の「SSL/TLS」をON。" },
    { key: "SMTP_SECURE", label: "SSL/TLS で接続（465番）", kind: "bool" },
    { key: "SMTP_USER", label: "ユーザー名", kind: "text", required: true, placeholder: "sales@example.co.jp" },
    { key: "SMTP_PASS", label: "パスワード", kind: "secret", required: true },
    {
      key: "MAIL_MODE",
      label: "送信モード",
      kind: "select",
      options: [
        { value: "dry", label: "dry — 送らず記録だけ（安全・既定）" },
        { value: "test", label: "test — テスト宛先にだけ送る" },
        { value: "live", label: "live — リード宛に実際に送る（本番）" },
      ],
    },
    { key: "MAIL_TEST_TO", label: "テスト宛先（test モード用）", kind: "email", placeholder: "自分のアドレス" },
    { key: "MAIL_DAILY_LIMIT", label: "1日の送信上限", kind: "number", placeholder: "30", help: "複数ボックス時は「全体の天井」。新しいドメインは少なめから。" },
  ],
  imap: [
    { key: "IMAP_HOST", label: "IMAPサーバー", kind: "text", placeholder: "imap.example.co.jp" },
    { key: "IMAP_PORT", label: "ポート", kind: "number", placeholder: "993" },
    { key: "IMAP_SECURE", label: "SSL/TLS で接続（993番）", kind: "bool" },
    { key: "IMAP_USER", label: "ユーザー名", kind: "text", placeholder: "sales@example.co.jp" },
    { key: "IMAP_PASS", label: "パスワード", kind: "secret" },
    { key: "IMAP_MAILBOX", label: "フォルダ", kind: "text", placeholder: "INBOX" },
    { key: "IMAP_SINCE_DAYS", label: "何日前まで取り込むか", kind: "number", placeholder: "7" },
  ],
  form: [
    { key: "FORM_COMPANY", label: "会社名", kind: "text", required: true },
    { key: "FORM_DEPARTMENT", label: "部署", kind: "text" },
    { key: "FORM_POSITION", label: "役職", kind: "text" },
    { key: "FORM_LAST_NAME", label: "姓", kind: "text", required: true },
    { key: "FORM_FIRST_NAME", label: "名", kind: "text" },
    { key: "FORM_LAST_NAME_KANA", label: "セイ（カタカナ）", kind: "text" },
    { key: "FORM_FIRST_NAME_KANA", label: "メイ（カタカナ）", kind: "text" },
    { key: "FORM_EMAIL", label: "メール", kind: "email", required: true },
    { key: "FORM_PHONE", label: "電話", kind: "text", required: true, placeholder: "055-000-0000" },
    { key: "FORM_ZIP", label: "郵便番号", kind: "text", placeholder: "409-3851" },
    { key: "FORM_PREF", label: "都道府県", kind: "text", placeholder: "山梨県" },
    { key: "FORM_ADDRESS", label: "住所（都道府県より後ろ）", kind: "text", wide: true },
    { key: "FORM_URL", label: "自社サイトURL", kind: "url", wide: true },
    {
      key: "FORM_MODE",
      label: "フォーム送信モード",
      kind: "select",
      options: [
        { value: "dry", label: "dry — 入力とスクリーンショットだけ・送信ボタンは押さない（既定）" },
        { value: "live", label: "live — 実際に送信する（本番）" },
      ],
    },
    { key: "FORM_DAILY_LIMIT", label: "1日の送信上限", kind: "number", placeholder: "30" },
    {
      key: "FORM_BROWSER_CHANNEL",
      label: "使うブラウザ",
      kind: "select",
      options: [
        { value: "", label: "自動（Edge → Chrome）" },
        { value: "msedge", label: "Microsoft Edge" },
        { value: "chrome", label: "Google Chrome" },
      ],
    },
    { key: "FORM_BROWSER_PATH", label: "ブラウザの実行ファイル（自動で見つからないとき）", kind: "text", wide: true, placeholder: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
  ],
  public: [
    { key: "APP_URL", label: "公開URL（予約リンク・配信停止リンクの先頭）", kind: "url", wide: true, placeholder: "https://sales.example.co.jp", help: "見込み客が外から開けるURL。未設定だと http://localhost:4322 になり、相手は開けません。" },
    { key: "BOOKING_NOTIFY_TO", label: "予約が入ったときの社内通知先", kind: "email", placeholder: "sales@example.co.jp" },
    { key: "BOOKING_SECRET", label: "予約リンクの署名鍵", kind: "secret", help: "空なら自動生成してDBに保存（おすすめ）。変更すると発行済みの予約リンクは無効になります。" },
    { key: "UNSUB_SECRET", label: "配信停止リンクの署名鍵", kind: "secret", help: "空なら自動生成してDBに保存（おすすめ）。変更すると送信済みメールの停止リンクは無効になります。" },
  ],
};

/** 会社情報の欄（MAIL_FOOTER は builder で組み立てる） */
export const COMPANY_FIELDS: FieldDef[] = [
  { key: "MAIL_FROM", label: "送信元アドレス", kind: "email", required: true, placeholder: "sales@example.co.jp" },
  { key: "MAIL_FROM_NAME", label: "送信者名", kind: "text", placeholder: "メディアブレイン 営業担当" },
  { key: "MAIL_REPLY_TO", label: "返信先（任意）", kind: "email" },
];

export const SECTION_TITLE: Record<SectionId, string> = {
  ai: "AI（Claude）",
  company: "会社情報・法定表示",
  smtp: "メール送信（SMTP）",
  imap: "返信の受信（IMAP）",
  form: "フォーム送信者情報",
  public: "公開URL・予約",
  line: "LINE",
};

/** 1画面ぶんの表示用の値（秘密は伏せ字だけ） */
export interface FieldView extends FieldDef {
  value: string; // 秘密の項目は常に ""
  secretSet?: boolean;
  masked?: string;
  restart?: boolean; // 保存済みだが再起動まで反映されない
}

export interface ActionState {
  ok: boolean;
  message: string;
  restart?: string[];
  test?: { ok: boolean; message: string; lines?: string[] };
  at: number;
}

export interface MailboxRow {
  origId: string; // 既存行の id（新規は ""）
  id: string;
  host: string;
  port: string;
  secure: boolean;
  user: string;
  from: string;
  fromName: string;
  dailyMax: string;
  warmupStart: string;
  passEnv: string;
  passSet: boolean;
  passMasked: string;
  newPass?: string; // ブラウザ → サーバーのみ
}
