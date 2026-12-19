import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { getMailConfig } from "@/lib/mailer";
import { accountsConfigError, checkDomainDns, mailCapacityToday, poolPolicy, RAMP, type BoxStatus, type DnsCheck } from "@/lib/auto/mailboxes";
import { resumeMailboxAction, toggleMailboxAction, verifyMailboxAction } from "../../auto-actions/mailbox-actions";

export const dynamic = "force-dynamic";

const MODE = { dry: "ドライラン（送らない）", test: "テスト送信（MAIL_TEST_TO のみ）", live: "本番送信" } as const;

function statusBadge(b: BoxStatus, pool: boolean) {
  if (!b.enabled) return { t: "停止中", cls: "bg-slate-200 text-slate-700" };
  if (b.autoPaused) return { t: "本日自動停止", cls: "bg-rose-100 text-rose-700" };
  if (!b.configured) return { t: pool ? "未設定" : "未設定（dryは可）", cls: "bg-amber-100 text-amber-800" };
  if (b.rampCap != null) return { t: "慣らし運転中", cls: "bg-sky-100 text-sky-800" };
  return { t: "稼働中", cls: "bg-emerald-100 text-emerald-800" };
}

function Found({ ok, label, hint }: { ok: boolean | null; label: string; hint: string }) {
  return (
    <li className="flex items-start gap-2">
      <span
        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-bold ${
          ok == null ? "bg-slate-100 text-slate-400" : ok ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"
        }`}
      >
        {ok == null ? "?" : ok ? "✓" : "!"}
      </span>
      <div>
        <div className="font-semibold text-slate-800">{label}</div>
        <div className="break-all text-xs text-slate-500">{hint}</div>
      </div>
    </li>
  );
}

export default async function MailboxesPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const mail = getMailConfig();
  const cap = mailCapacityToday();
  const policy = poolPolicy();
  const cfgErr = accountsConfigError();

  // 送信ドメインごとの SPF / DMARC（DKIM は selector 指定時のみ）
  const domains = new Map<string, string>();
  for (const b of cap.boxes) if (b.domain && !domains.has(b.domain)) domains.set(b.domain, b.dkimSelector);
  const dns: DnsCheck[] = await Promise.all([...domains].map(([d, sel]) => checkDomainDns(d, sel)));

  return (
    <div className="space-y-6">
      <PageHeader title="送信メールボックス" desc="複数の送信ボックスで1日の送信枠を増やします。新しいボックスは少ない通数から慣らし、失敗が続く箱はその日自動で止めます。パスワードは .env.local にだけ書き、画面には出しません。">
        <Link href="/autopilot" className="text-sm font-bold text-slate-600 hover:text-slate-900">
          ← 司令室へ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />
      {cfgErr && <Flash msg={cfgErr} ok={false} />}

      <section className="grid gap-3 sm:grid-cols-4">
        {[
          ["本日の送信枠", `${cap.total} 通`, cap.ceiling != null && cap.ceiling < cap.boxTotal ? `ボックス合計 ${cap.boxTotal}・天井 ${cap.ceiling}` : cap.pool ? `ボックス合計 ${cap.boxTotal}` : "MAIL_DAILY_LIMIT（単一アカウント）"],
          ["本日の送信", `${cap.used} 通`, `残り ${cap.left} 通`],
          ["稼働ボックス", `${cap.active} / ${cap.boxes.length}`, cap.warming ? `うち慣らし中 ${cap.warming}` : "慣らし中なし"],
          ["モード", MODE[mail.mode], `同一ドメイン ${policy.perDomainDaily ? `1日${policy.perDomainDaily}通まで` : "制限なし"}`],
        ].map(([k, v, d]) => (
          <div key={k} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold text-slate-500">{k}</div>
            <div className="mt-1 text-xl font-black text-slate-900">{v}</div>
            <div className="mt-0.5 text-xs text-slate-500">{d}</div>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-slate-900">ボックス一覧</h2>
          <form action={verifyMailboxAction} className="ml-auto">
            <button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-700">全ボックスの接続テスト</button>
          </form>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-2 pr-3">送信元</th>
                <th className="py-2 pr-3">状態</th>
                <th className="py-2 pr-3">慣らし</th>
                <th className="py-2 pr-3">本日</th>
                <th className="py-2 pr-3">失敗（本日）</th>
                <th className="py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cap.boxes.map((b) => {
                const s = statusBadge(b, cap.pool);
                return (
                  <tr key={b.id} className="align-top">
                    <td className="py-3 pr-3">
                      <div className="font-semibold text-slate-900">{b.from || "（MAIL_FROM 未設定）"}</div>
                      <div className="text-xs text-slate-500">
                        {b.id === "main" ? "#1 SMTP_*" : `MAIL_ACCOUNTS: ${b.id}`}・{b.host || "host 未設定"}
                      </div>
                      {b.pauseReason && <div className="mt-1 text-xs text-rose-600">{b.pauseReason}</div>}
                    </td>
                    <td className="py-3 pr-3">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${s.cls}`}>{s.t}</span>
                    </td>
                    <td className="py-3 pr-3 text-xs text-slate-600">
                      {b.warmupDay == null ? "なし（温まり済み）" : b.warmupDay === 0 ? "開始前" : b.rampCap != null ? `${b.warmupDay}日目・段階上限 ${b.rampCap}通` : `${b.warmupDay}日目・完了`}
                      <div className="text-slate-400">最大 {b.dailyMax} 通/日</div>
                    </td>
                    <td className="py-3 pr-3">
                      <div className="font-bold text-slate-900">
                        {b.used} / {b.cap} 通
                      </div>
                      <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full bg-emerald-500" style={{ width: `${b.cap ? Math.min(100, (b.used / b.cap) * 100) : 0}%` }} />
                      </div>
                    </td>
                    <td className="py-3 pr-3 text-xs text-slate-600">
                      {b.failsToday} / {b.attemptsToday} 件
                    </td>
                    <td className="py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <form action={toggleMailboxAction}>
                          <input type="hidden" name="id" value={b.id} />
                          <input type="hidden" name="enable" value={b.enabled ? "0" : "1"} />
                          <button className={`rounded-md px-2.5 py-1 text-xs font-bold ${b.enabled ? "bg-slate-100 text-slate-700 hover:bg-slate-200" : "bg-emerald-600 text-white hover:bg-emerald-700"}`}>
                            {b.enabled ? "停止" : "再開"}
                          </button>
                        </form>
                        {b.autoPaused && (
                          <form action={resumeMailboxAction}>
                            <input type="hidden" name="id" value={b.id} />
                            <button className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-rose-700">自動停止を解除</button>
                          </form>
                        )}
                        <form action={verifyMailboxAction}>
                          <input type="hidden" name="id" value={b.id} />
                          <button className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-200">接続テスト</button>
                        </form>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          送る箱は「使用率の低い順 → 最後に使ったのが古い順」で順番に選びます。一度送ったリードには以後も同じ箱から送り（返信のスレッドを保つため）、その箱が本日上限・自動停止なら翌日に回します。箱を手動で停止すると、そのリードは別の箱へ付け替えます。
        </p>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-black text-slate-900">到達率チェック（送信ドメインごと）</h2>
        <p className="mt-1 text-xs text-slate-500">DNS の TXT レコードを確認しています（10分キャッシュ）。営業メールは送信ドメインごとに SPF・DKIM・DMARC がそろっていないと迷惑メール扱いになりやすくなります。</p>
        {dns.length === 0 && <p className="mt-3 text-sm text-slate-500">送信元アドレスが未設定です。</p>}
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {dns.map((d) => (
            <div key={d.domain} className="rounded-xl bg-slate-50 p-4">
              <div className="font-black text-slate-900">{d.domain}</div>
              <ul className="mt-2 space-y-2 text-sm">
                <Found ok={!!d.spf} label="SPF" hint={d.spf ?? "見つかりません。送信SMTPサーバーを許可する v=spf1 レコードを追加してください"} />
                <Found
                  ok={d.dkimSelector ? !!d.dkim : null}
                  label="DKIM"
                  hint={d.dkimSelector ? (d.dkim ? `${d.dkimSelector}._domainkey に公開鍵あり` : `${d.dkimSelector}._domainkey.${d.domain} が見つかりません`) : "メール事業者の管理画面で DKIM 署名を有効化（確認するにはボックス設定に dkimSelector を書く）"}
                />
                <Found ok={!!d.dmarc} label="DMARC" hint={d.dmarc ?? `_dmarc.${d.domain} が見つかりません。まず v=DMARC1; p=none; rua=mailto:… から`} />
              </ul>
            </div>
          ))}
        </div>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600">
          <li>営業用の送信ドメインは本社ドメインと分ける（例: 本社 example.co.jp → 送信用 example-sales.jp）。評判が落ちても本業のメールに響きません。</li>
          <li>新しい箱は1日{RAMP[0]}通から始め、{RAMP.join("→")}通…と日ごとに増やします（開始日は warmupStart、省略時は最初の本番送信日）。</li>
          <li>全メールに List-Unsubscribe（返信で配信停止{process.env.APP_URL ? "＋ワンクリック停止リンク" : "。APP_URL を設定するとワンクリック停止リンクも付きます"}）と、送信ドメインの Message-ID を付けています。本文はプレーンテキストのみ。</li>
          <li>
            失敗が本日 {policy.failPauseMin || "—"} 件以上かつ {Math.round(policy.failPauseRate * 100)}% 以上の箱は、その日自動停止します{policy.failPauseMin ? "" : "（単一アカウントでは無効。MAIL_FAIL_PAUSE_MIN で有効化）"}。
          </li>
          <li>返信を取りこぼさないよう、各箱の受信を IMAP で読む受信箱へ転送するか、replyTo を設定してください。</li>
        </ul>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 text-xs leading-relaxed text-slate-600 shadow-sm">
        <div className="font-bold text-slate-700">ボックスの追加（.env.local）</div>
        <p className="mt-1">#1 は従来の SMTP_* / MAIL_FROM。2個目以降は MAIL_ACCOUNTS に JSON 配列で1行に書き、開発サーバーを再起動します。</p>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] text-slate-100">
          {`MAIL_ACCOUNTS=[{"id":"b2","host":"smtp.example-sales.jp","port":587,"user":"sales2@example-sales.jp","passEnv":"SMTP_B2_PASS","from":"sales2@example-sales.jp","dailyMax":50,"warmupStart":"2026-12-21","dkimSelector":"default"}]
SMTP_B2_PASS=…`}
        </pre>
      </section>
    </div>
  );
}
