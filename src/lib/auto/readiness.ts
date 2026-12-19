/**
 * 本番稼働チェック。オートパイロットで実際にアポを取るまでに足りない設定を、
 * 「何が・なぜ必要か・どこで直すか」の形で返す（司令室の上部に表示）。
 */
import { hasApiKey } from "../anthropic";
import { getMailConfig, missingConfig } from "../mailer";
import { leadBreakdown } from "../crm";
import { imapConfigured } from "./inbox";
import { formConfig } from "./formsender";
import { lineConfig } from "./line";
import { BUSINESSES } from "../businesses";
import { activeBusinessIds, getSettings } from "./store";

export type CheckLevel = "ok" | "warn" | "todo";

export interface ReadinessCheck {
  key: string;
  label: string;
  level: CheckLevel;
  detail: string; // 現状と、直し方（.env.local の項目名や画面）
  href?: string;
}

export function readiness(): { checks: ReadinessCheck[]; ready: boolean; todo: number } {
  const s = getSettings();
  const mail = getMailConfig();
  const mailMissing = missingConfig({ ...mail, mode: "live" });
  const form = formConfig();
  const footer = mail.footer.join(" ");
  const footerPlaceholder = !footer.trim() || /000-0000|住所をここに/.test(footer);
  const active = activeBusinessIds(s);
  const leadCounts = leadBreakdown(); // 全リードを読み込まず SQL で数える
  const verified = leadCounts.verified;

  const checks: ReadinessCheck[] = [
    {
      key: "ai",
      label: "AI（発掘・調査・文面・返信判定）",
      level: hasApiKey() ? "ok" : "todo",
      detail: hasApiKey() ? "APIキー設定済み" : ".env.local の ANTHROPIC_API_KEY を設定（未設定だと発掘・調査が動かず、文面はテンプレのまま）",
      href: "/setup",
    },
    {
      key: "smtp",
      label: "メール送信（SMTP）",
      level: mailMissing.length ? "todo" : "ok",
      detail: mailMissing.length ? `未設定: ${mailMissing.join(", ")}` : `送信元 ${mail.from}`,
      href: "/setup",
    },
    {
      key: "footer",
      label: "特定電子メール法の表示（会社名・住所・連絡先）",
      level: footerPlaceholder ? "todo" : "ok",
      detail: footerPlaceholder ? "MAIL_FOOTER が見本のままです。実際の会社名・住所・電話に変更（未記載の営業メールは法令違反）" : footer,
      href: "/setup",
    },
    {
      key: "imap",
      label: "返信の受信（IMAP）",
      level: imapConfigured() ? "ok" : "warn",
      detail: imapConfigured() ? "受信箱を自動で確認します" : "IMAP_HOST / IMAP_USER / IMAP_PASS を設定すると返信→アポ登録が自動化（未設定なら /inbox に貼り付け）",
      href: "/setup",
    },
    {
      key: "form",
      label: "問い合わせフォーム送信",
      level: form.missing.length || !form.browser ? "todo" : "ok",
      detail: !form.browser
        ? "Edge / Chrome が見つかりません（FORM_BROWSER_PATH で指定）"
        : form.missing.length
          ? `送信者情報が未設定: ${form.missing.join(", ")}`
          : `送信者情報OK・ブラウザ ${form.browser.channel}`,
      href: "/setup",
    },
    (() => {
      const lineBiz = BUSINESSES.filter((b) => !b.draft && b.primaryChannel === "line" && active.includes(b.id));
      const lc = lineConfig();
      return {
        key: "line",
        label: "LINE公式アカウント",
        level: (lineBiz.length === 0 || lc.configured ? "ok" : "warn") as CheckLevel,
        detail: lineBiz.length === 0
          ? "LINE主体の事業は対象外"
          : lc.configured
            ? `連携済み（LINE_MODE=${lc.mode}）`
            : `${lineBiz.map((b) => b.short).join("・")} はLINE主体。未設定: ${lc.missing.join(", ")}（未連携の相手にはメール・フォームで接触）`,
        href: "/autopilot/line",
      };
    })(),
    {
      key: "targets",
      label: "対象事業とエリア",
      level: active.length ? "ok" : "todo",
      detail: active.length ? `${active.length}事業を自動化対象に設定` : "設定画面で対象事業をONにし、エリアを入力",
      href: "/autopilot/settings",
    },
    {
      key: "leads",
      label: "確認済みの候補",
      level: verified >= 20 ? "ok" : "warn",
      detail: `確認済み ${verified}件 / 全 ${leadCounts.total}件（発掘・調査はサイクル実行で増えます）`,
      href: "/leads",
    },
    {
      key: "approve",
      label: "自動承認",
      level: s.autoApprove ? "ok" : "warn",
      detail: s.autoApprove ? "検査に合格した文面は自動で承認" : "OFF: 文面は配信キューで人が承認するまで送られません",
      href: "/autopilot/settings",
    },
    {
      key: "send",
      label: "実送信モード",
      level: s.autoSend && mail.mode === "live" ? "ok" : "warn",
      detail: `自動送信 ${s.autoSend ? "ON" : "OFF"}・MAIL_MODE=${mail.mode}・FORM_MODE=${form.mode}（dry で数件確認してから live に）`,
      href: "/autopilot/settings",
    },
    {
      key: "autopilot",
      label: "毎日の自動実行",
      level: s.autopilot ? "ok" : "warn",
      detail: s.autopilot ? `毎日 ${s.runHour}時（JST）以降に1回実行` : "OFF: 司令室のボタンで手動実行のみ",
      href: "/autopilot/settings",
    },
  ];
  const todo = checks.filter((c) => c.level === "todo").length;
  return { checks, ready: todo === 0, todo };
}
