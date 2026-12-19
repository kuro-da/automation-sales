import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/badges";
import { hasApiKey } from "@/lib/anthropic";
import { pendingRestart } from "@/lib/envfile";
import { getMailConfig, missingConfig } from "@/lib/mailer";
import { imapConfigured } from "@/lib/auto/inbox";
import { formConfig } from "@/lib/auto/formsender";
import { readiness } from "@/lib/auto/readiness";
import { getSettings } from "@/lib/auto/store";
import { COMPANY_FIELDS, SECTIONS, SECTION_TITLE } from "./fields";
import { setupAccess } from "./guard";
import { Chip, GoLiveForm, MailboxesEditor, SectionForm, TestButton, type Level } from "./SetupForms";
import { currentValues, footerPlaceholder, lineFieldsFromExample, mailboxRows, splitFooter, toView } from "./server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "初期設定 | 営業オートパイロット",
  robots: { index: false, follow: false },
};

function Card({ id, step, title, level, chip, desc, children }: { id: string; step: number; title: string; level: Level; chip: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-black text-slate-900">
            <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900 text-sm text-white">{step}</span>
            {title}
          </h2>
          {desc && <div className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">{desc}</div>}
        </div>
        <Chip level={level}>{chip}</Chip>
      </div>
      {children}
    </section>
  );
}

export default async function SetupPage() {
  const access = await setupAccess();
  if (!access.allowed) {
    return (
      <div className="space-y-6">
        <PageHeader title="初期設定" desc="APIキー・メール・フォームなどの設定画面です。" />
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-6 text-amber-900">
          <p className="text-lg font-black">🔒 この画面はロックされています</p>
          <p className="mt-2 text-sm leading-relaxed">{access.reason}</p>
          <p className="mt-2 text-xs text-amber-800">秘密情報（APIキー・パスワード）を書き込む画面のため、サーバーのPC上のブラウザからだけ開けます。</p>
        </div>
      </div>
    );
  }

  const get = currentValues();
  const mail = getMailConfig();
  const mailMissing = missingConfig({ ...mail, mode: "live" });
  const form = formConfig();
  const footer = get("MAIL_FOOTER");
  const lineDefs = lineFieldsFromExample();
  const boxes = mailboxRows(get);
  const r = readiness();
  const s = getSettings();
  const restart = pendingRestart();
  const appUrl = get("APP_URL");

  const st = {
    ai: hasApiKey() ? (["ok", "設定済み"] as const) : (["todo", "未設定"] as const),
    company: footerPlaceholder(footer) ? (["todo", "法定表示が見本のまま"] as const) : !get("MAIL_FROM") ? (["todo", "送信元が未設定"] as const) : (["ok", "設定済み"] as const),
    smtp: mailMissing.length ? (["todo", `未設定 ${mailMissing.length}項目`] as const) : ([mail.mode === "live" ? "ok" : "warn", `接続設定OK・${mail.mode}`] as const),
    boxes: boxes.error ? (["todo", "JSONエラー"] as const) : (["ok", `追加 ${boxes.rows.length}個`] as const),
    imap: imapConfigured() ? (["ok", "設定済み"] as const) : (["warn", "任意・未設定"] as const),
    form: form.missing.length || !form.browser ? (["todo", form.browser ? `不足 ${form.missing.length}項目` : "ブラウザ無し"] as const) : ([form.mode === "live" ? "ok" : "warn", `OK・${form.mode}`] as const),
    public: !appUrl ? (["warn", "未設定"] as const) : /\/\/(localhost|127\.)/.test(appUrl) ? (["warn", "localhost のまま"] as const) : (["ok", "設定済み"] as const),
    line: (() => {
      const secrets = lineDefs.filter((d) => d.kind === "secret");
      const set = secrets.filter((d) => get(d.key).trim()).length;
      return secrets.length && set === secrets.length ? (["ok", "設定済み"] as const) : (["warn", set ? "一部未設定" : "未設定"] as const);
    })(),
  };

  const nav: [string, string, Level][] = [
    ["ai", SECTION_TITLE.ai, st.ai[0]],
    ["company", SECTION_TITLE.company, st.company[0]],
    ["smtp", SECTION_TITLE.smtp, st.smtp[0]],
    ["imap", SECTION_TITLE.imap, st.imap[0]],
    ["form", SECTION_TITLE.form, st.form[0]],
    ["public", SECTION_TITLE.public, st.public[0]],
    ...(lineDefs.length ? ([["line", SECTION_TITLE.line, st.line[0]]] as [string, string, Level][]) : []),
    ["golive", "本番開始", r.ready ? "ok" : "todo"],
  ];
  let step = 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="初期設定"
        desc="ここで入力した内容は .env.local に保存されます（前の内容は .env.local.bak に残ります）。各項目の「保存してテスト」で接続を確かめてから、最後に本番開始へ進んでください。"
      >
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          司令室へ →
        </Link>
      </PageHeader>

      {restart.length > 0 && (
        <div className="rounded-xl border-2 border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <p className="font-bold">再起動が必要: {restart.join(", ")}</p>
          <p className="mt-1 text-xs">保存はできています。これらはサーバーの起動時に読み込まれるため、サーバーを止めて起動し直すと反映されます（それまでは前の値で動きます）。</p>
        </div>
      )}

      <nav className="flex flex-wrap gap-2">
        {nav.map(([id, label, level], i) => (
          <a key={id} href={`#${id}`} className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">
            <span className={`h-2 w-2 rounded-full ${level === "ok" ? "bg-emerald-500" : level === "warn" ? "bg-amber-400" : "bg-rose-500"}`} />
            {i + 1}. {label}
          </a>
        ))}
      </nav>

      <Card id="ai" step={++step} title={SECTION_TITLE.ai} level={st.ai[0]} chip={st.ai[1]} desc="発掘・調査・文面作成・返信の判定に使います。テストはごく短い問い合わせを1回送ります（費用は1円未満）。">
        <SectionForm section="ai" fields={toView(SECTIONS.ai, get)} />
      </Card>

      <Card
        id="company"
        step={++step}
        title={SECTION_TITLE.company}
        level={st.company[0]}
        chip={st.company[1]}
        desc="営業メールには、特定電子メール法により送信者の名称・住所・連絡先の表示が必要です。全メールの末尾に自動で付きます。"
      >
        <SectionForm section="company" fields={toView(COMPANY_FIELDS, get)} footer={splitFooter(footer)} />
      </Card>

      <Card
        id="smtp"
        step={++step}
        title={SECTION_TITLE.smtp}
        level={st.smtp[0]}
        chip={st.smtp[1]}
        desc={
          <>
            テストはサーバーへの接続とログインだけを確かめます（メールは送りません）。送信モードは
            <b> dry（送らない）→ test（自分にだけ）→ live（本番）</b> の順に切り替えてください。
          </>
        }
      >
        <SectionForm section="smtp" fields={toView(SECTIONS.smtp, get)} />
        <div className="mt-6 border-t border-slate-100 pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black text-slate-800">追加の送信ボックス（任意・MAIL_ACCOUNTS）</h3>
            <Chip level={st.boxes[0]}>{st.boxes[1]}</Chip>
          </div>
          <p className="mb-3 text-xs leading-relaxed text-slate-500">
            1アカウントの上限を越えて送るときに、別ドメインの送信ボックスを足します。ドメインごとに SPF・DKIM・DMARC の設定が必要です。運用状況は{" "}
            <Link href="/autopilot/mailboxes" className="font-bold text-brand-700 underline">
              送信ボックス画面
            </Link>
            で確認できます。
          </p>
          <MailboxesEditor initial={boxes.rows} error={boxes.error} />
        </div>
      </Card>

      <Card
        id="imap"
        step={++step}
        title={SECTION_TITLE.imap}
        level={st.imap[0]}
        chip={st.imap[1]}
        desc="設定すると、返信を自動で取り込み、アポ登録・配信停止・不達の処理まで自動化します。未設定でも /inbox に貼り付ければ使えます。テストはログインしてフォルダの件数を数えるだけです（既読にしません）。"
      >
        <SectionForm section="imap" fields={toView(SECTIONS.imap, get)} />
      </Card>

      <Card
        id="form"
        step={++step}
        title={SECTION_TITLE.form}
        level={st.form[0]}
        chip={st.form[1]}
        desc="メールアドレスが無い会社へ、問い合わせフォームから送るときに入力する自社情報です。事業ごとの会社情報（事業定義）があればそちらが優先されます。テストでは実際に入力される内容を表示します。"
      >
        <SectionForm section="form" fields={toView(SECTIONS.form, get)} />
      </Card>

      <Card
        id="public"
        step={++step}
        title={SECTION_TITLE.public}
        level={st.public[0]}
        chip={st.public[1]}
        desc="メール内の予約リンク・配信停止リンクの先頭になるURLです。テストでは、このURLの予約ページ（/book/…）に外から届くかを確かめます。"
      >
        <SectionForm section="public" fields={toView(SECTIONS.public, get)} />
      </Card>

      {lineDefs.length > 0 && (
        <Card id="line" step={++step} title={SECTION_TITLE.line} level={st.line[0]} chip={st.line[1]} desc={
            <>
              LINE 公式アカウント（Messaging API）の設定です。テストはボット情報を取得するだけで、メッセージは送りません。LINE Developers の Webhook URL には{" "}
              <code className="break-all rounded bg-slate-100 px-1 text-xs">{(appUrl || "http://localhost:4322").replace(/\/+$/, "")}/api/line/webhook</code> を登録してください。
            </>
          }
        >
          <SectionForm section="line" fields={toView(lineDefs, get)} />
        </Card>
      )}

      <Card
        id="golive"
        step={++step}
        title="本番開始"
        level={r.ready ? "ok" : "todo"}
        chip={r.ready ? "準備OK" : `未設定 ${r.todo}件`}
        desc="稼働チェックがすべて揃ったら、自動化をONにします。メール・フォームが実際に送られるのは、送信モードが live かつ「自動送信」ON のときだけです。"
      >
        <ul className="mb-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {r.checks.map((c) => (
            <li key={c.key} className="flex flex-wrap items-start gap-3 px-3 py-2 text-sm">
              <Chip level={c.level}>{c.level === "ok" ? "OK" : c.level === "warn" ? "注意" : "未設定"}</Chip>
              <div className="min-w-0 flex-1">
                <p className="font-bold text-slate-800">{c.label}</p>
                <p className="break-all text-xs text-slate-500">{c.detail}</p>
              </div>
              {c.href && c.href !== "/setup" && (
                <Link href={c.href} className="text-xs font-bold text-brand-700 hover:underline">
                  開く →
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div className="mb-4 flex flex-wrap gap-2">
          <TestButton section="ai" label="AIをテスト" />
          <TestButton section="smtp" label="SMTPをテスト" />
          {imapConfigured() && <TestButton section="imap" label="IMAPをテスト" />}
        </div>
        <GoLiveForm settings={{ autopilot: s.autopilot, autoApprove: s.autoApprove, autoSend: s.autoSend, runHour: s.runHour }} mailMode={mail.mode} formMode={form.mode} ready={r.ready} />
      </Card>

      <p className="text-xs leading-relaxed text-slate-500">
        設定が終わったら、.env.local に <code className="rounded bg-slate-100 px-1">SETUP_LOCKED=1</code> を書いてサーバーを再起動すると、この画面をロックできます。
      </p>
    </div>
  );
}
