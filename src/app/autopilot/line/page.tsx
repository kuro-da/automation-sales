import Link from "next/link";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { listLeads, listOutbox } from "@/lib/crm";
import { appUrl } from "@/lib/auto/booking";
import {
  isLineUserId,
  lineConfig,
  lineInviteText,
  lineLinkCode,
  lineTodayStats,
  listLineEvents,
  listLinkCodes,
  listLinkedLeads,
  listPendingFollows,
} from "@/lib/auto/line";
import { checkLineTokenAction, issueLinkCodeAction, linkPendingAction, processLineEventsAction } from "../../auto-actions/line-actions";

export const dynamic = "force-dynamic";

const fmt = (iso: string) => {
  if (!iso) return "—";
  const d = new Date(new Date(iso).getTime() + 9 * 3_600_000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

const EVENT_LABEL: Record<string, string> = {
  follow: "友だち追加",
  unfollow: "ブロック",
  "message:text": "メッセージ",
  "message:sticker": "スタンプ",
  "message:image": "画像",
};

const card = "rounded-2xl border border-slate-200 bg-white p-6 shadow-sm";
const btn = "rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-700";

export default async function LinePage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string; lead?: string }> }) {
  const { msg, ok, lead: selLead } = await searchParams;
  const cfg = lineConfig();
  const stats = lineTodayStats();
  const linked = listLinkedLeads();
  const pending = listPendingFollows();
  const events = listLineEvents(40);
  const codes = listLinkCodes(30);
  const webhook = `${appUrl()}/api/line/webhook`;

  const lineBiz = new Set(BUSINESSES.filter((b) => b.primaryChannel === "line").map((b) => b.id));
  const leads = listLeads()
    .filter((l) => l.stage !== "done")
    .sort((a, b) => Number(lineBiz.has(b.businessId)) - Number(lineBiz.has(a.businessId)) || a.company.localeCompare(b.company, "ja"));
  const approvedLine = listOutbox({ status: "approved" }).filter((i) => i.channel === "line");
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const waitingUnlinked = approvedLine.filter((i) => !isLineUserId(leadById.get(i.leadId)?.lineId)).length;

  const selected = selLead ? leads.find((l) => l.id === selLead) : undefined;
  const selCode = selected ? lineLinkCode(selected.id) : "";
  const selInvite = selected ? lineInviteText(selected.id) : "";

  return (
    <div className="space-y-6">
      <PageHeader
        title="LINE 公式アカウント連携"
        desc="LINE を主チャネルにする事業（スポーツ・フード）の下書きを、友だち連携済みの見込み客へ自動送信します。届いた返信は受付エージェントがアポ・配信停止・お断りに振り分けます。鍵は .env.local にだけ書き、画面には出しません。"
      >
        <Link href="/autopilot" className="text-sm font-bold text-slate-600 hover:text-slate-900">
          ← 司令室へ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      <section className="grid gap-3 sm:grid-cols-4">
        {[
          ["モード", cfg.mode === "live" ? "本番送信" : "ドライラン（送らない）", cfg.mode === "live" ? "LINE_MODE=live" : "LINE_MODE=live で実送信"],
          ["本日の送信", `${stats.pushed} / ${stats.limit} 通`, `ドライラン ${stats.dry}・失敗 ${stats.failed}・返信 ${stats.replies}`],
          ["本日のイベント", `${stats.events} 件`, `新規連携 ${stats.linkedToday} 件`],
          ["送信待ち（承認済み）", `${approvedLine.length} 件`, `うち友だち未連携 ${waitingUnlinked} 件`],
        ].map(([k, v, d]) => (
          <div key={k} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-bold text-slate-500">{k}</div>
            <div className="mt-1 text-xl font-black text-slate-900">{v}</div>
            <div className="mt-0.5 text-xs text-slate-500">{d}</div>
          </div>
        ))}
      </section>

      <section className={card}>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-slate-900">設定</h2>
          <form action={checkLineTokenAction} className="ml-auto">
            <button className={btn}>トークンの接続テスト</button>
          </form>
        </div>
        <ul className="space-y-2 text-sm">
          <li>
            <span className="font-semibold text-slate-800">鍵: </span>
            {cfg.configured ? (
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">設定済み</span>
            ) : (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">未設定: {cfg.missing.join("・")}</span>
            )}
          </li>
          <li>
            <span className="font-semibold text-slate-800">友だち追加URL: </span>
            <span className="break-all text-slate-600">{cfg.addFriendUrl || "未設定（LINE_ADD_FRIEND_URL。案内文に入ります）"}</span>
          </li>
          <li>
            <div className="font-semibold text-slate-800">Webhook URL（LINE Developers → Messaging API 設定に登録し「Webhookの利用」をオン）</div>
            <code className="mt-1 block break-all rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-800">{webhook}</code>
            {/localhost|127\.0\.0\.1/.test(webhook) && <div className="mt-1 text-xs text-amber-700">APP_URL が未設定（localhost）です。LINE から届く公開 https URL を APP_URL に設定してください。</div>}
          </li>
          <li className="text-xs text-slate-500">
            応答メッセージ（LINE Official Account Manager の自動応答）はオフにし、Webhook で返答してください。送信は「自動送信」ON かつ LINE_MODE=live のときだけ行います。
          </li>
        </ul>
      </section>

      <section className={card}>
        <h2 className="mb-1 text-lg font-black text-slate-900">連携コードの発行</h2>
        <p className="mb-3 text-xs text-slate-500">
          LINE は相手が友だち追加するまで送れません。メール・フォーム・名刺などで友だち追加URLとコードを伝え、トークにコードが届くと自動で連携し、予約リンクを返信します。
        </p>
        <form action={issueLinkCodeAction} className="flex flex-wrap items-center gap-2">
          <select name="leadId" defaultValue={selected?.id ?? ""} className="min-w-[280px] rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
            <option value="">リードを選択…</option>
            {leads.map((l) => (
              <option key={l.id} value={l.id}>
                {lineBiz.has(l.businessId) ? "★ " : ""}
                {l.company}
                {l.contactName ? ` ${l.contactName}` : ""}
                {isLineUserId(l.lineId) ? "（連携済み）" : ""}
              </option>
            ))}
          </select>
          <button className={btn}>コードを発行</button>
        </form>
        {selected && (
          <div className="mt-3 rounded-xl bg-slate-50 p-4 text-sm">
            <div>
              {selected.company}: <span className="font-mono text-lg font-black tracking-widest text-slate-900">{selCode}</span>
            </div>
            {selInvite && <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-700">{selInvite}</pre>}
          </div>
        )}
        {codes.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-2 pr-3">コード</th>
                  <th className="py-2 pr-3">リード</th>
                  <th className="py-2 pr-3">発行</th>
                  <th className="py-2">連携</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {codes.map((c) => (
                  <tr key={c.code}>
                    <td className="py-2 pr-3 font-mono font-bold">{c.code}</td>
                    <td className="py-2 pr-3">{c.company || "（削除済み）"}</td>
                    <td className="py-2 pr-3 text-xs text-slate-500">{fmt(c.createdAt)}</td>
                    <td className="py-2 text-xs">{c.usedAt ? <span className="font-bold text-emerald-700">済 {fmt(c.usedAt)}</span> : <span className="text-slate-400">未</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card}>
        <h2 className="mb-3 text-lg font-black text-slate-900">連携済みリード（{linked.length}）</h2>
        {linked.length === 0 ? (
          <p className="text-sm text-slate-500">まだありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-2 pr-3">リード</th>
                  <th className="py-2 pr-3">LINE 表示名</th>
                  <th className="py-2 pr-3">状態</th>
                  <th className="py-2">連携日</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {linked.map((l) => (
                  <tr key={l.leadId}>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <BizBadge id={l.businessId} />
                        <Link href={`/leads/${l.leadId}`} className="font-semibold text-slate-900 hover:underline">
                          {l.company}
                        </Link>
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{l.displayName || "—"}</td>
                    <td className="py-2 pr-3">
                      {l.unsubscribed ? (
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">配信停止</span>
                      ) : l.blocked ? (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-700">ブロック</span>
                      ) : (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">送信可</span>
                      )}
                    </td>
                    <td className="py-2 text-xs text-slate-500">{fmt(l.linkedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card}>
        <h2 className="mb-1 text-lg font-black text-slate-900">友だち追加・未連携（{pending.length}）</h2>
        <p className="mb-3 text-xs text-slate-500">コードを送ってこない人は、誰か分かればここで手動で結び付けられます。</p>
        {pending.length === 0 ? (
          <p className="text-sm text-slate-500">ありません。</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {pending.map((p) => (
              <li key={p.userId} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-[200px]">
                  <div className="font-semibold text-slate-900">{p.displayName || "（表示名未取得）"}</div>
                  <div className="font-mono text-[11px] text-slate-400">
                    {p.userId}・{fmt(p.followedAt)}
                  </div>
                </div>
                <form action={linkPendingAction} className="ml-auto flex items-center gap-2">
                  <input type="hidden" name="userId" value={p.userId} />
                  <select name="leadId" className="rounded-lg border border-slate-300 px-2 py-1 text-xs" required defaultValue="">
                    <option value="" disabled>
                      リードを選択…
                    </option>
                    {leads
                      .filter((l) => !isLineUserId(l.lineId))
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.company}
                        </option>
                      ))}
                  </select>
                  <button className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-200">連携</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={card}>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-slate-900">最近のイベント</h2>
          <form action={processLineEventsAction} className="ml-auto">
            <button className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200">未処理を今すぐ処理</button>
          </form>
        </div>
        {events.length === 0 ? (
          <p className="text-sm text-slate-500">まだ Webhook を受け取っていません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-2 pr-3">受信</th>
                  <th className="py-2 pr-3">種類</th>
                  <th className="py-2 pr-3">相手</th>
                  <th className="py-2 pr-3">内容</th>
                  <th className="py-2">処理</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 align-top">
                {events.map((e) => (
                  <tr key={e.eventId}>
                    <td className="py-2 pr-3 text-xs text-slate-500">
                      {fmt(e.receivedAt)}
                      {e.redelivery && <div className="text-amber-600">再送</div>}
                    </td>
                    <td className="py-2 pr-3 text-xs font-bold text-slate-700">{EVENT_LABEL[e.type] ?? e.type}</td>
                    <td className="py-2 pr-3 text-xs">{e.company || <span className="font-mono text-slate-400">{e.userId.slice(0, 10)}…</span>}</td>
                    <td className="max-w-[280px] py-2 pr-3 text-xs text-slate-700">{e.text ? e.text.slice(0, 120) : "—"}</td>
                    <td className="py-2 text-xs">
                      <span className={e.status === "error" ? "text-rose-700" : e.status === "done" ? "text-slate-700" : "text-amber-700"}>
                        {e.status === "pending" ? "未処理" : e.status === "processing" ? "処理中" : e.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
