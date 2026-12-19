import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { getMailConfig } from "@/lib/mailer";
import { lineConfig } from "@/lib/auto/line";
import { labelJst } from "@/lib/auto/booking";
import {
  getReminderSettings,
  labelEpoch,
  listReminders,
  listResultDue,
  countResultDue,
  listUpcoming,
  REMINDER_KIND_LABEL,
  remindersEnvEnabled,
  type ReminderRecord,
} from "@/lib/auto/reminders";
import { runRemindersNowAction, toggleRemindersAction } from "../../auto-actions/reminder-actions";

export const dynamic = "force-dynamic";

const MODE_JA: Record<string, string> = { dry: "ドライラン", test: "テスト宛", live: "送信", skip: "送らず", task: "社内タスク", draft: "下書き" };
const CH_JA: Record<string, string> = { line: "LINE", email: "メール", none: "—", internal: "社内" };

function RecBadge({ rec, dueAt, now }: { rec?: ReminderRecord; dueAt: number; now: number }) {
  if (rec)
    return (
      <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${rec.ok ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-700"}`} title={rec.detail}>
        {rec.ok ? MODE_JA[rec.mode] ?? rec.mode : "失敗"}・{CH_JA[rec.channel] ?? rec.channel}
      </span>
    );
  return <span className="text-[11px] text-slate-500">{dueAt > now ? `${labelEpoch(dueAt)} 予定` : "対象外"}</span>;
}

export default async function RemindersPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const now = Date.now();
  const settings = getReminderSettings();
  const envOn = remindersEnvEnabled();
  const mail = getMailConfig();
  const line = lineConfig();
  // 性能: 一覧は先頭だけ（件数は別に数える）
  const upcoming = listUpcoming(new Date(now), 50);
  const due = listResultDue({ limit: 50 });
  const dueTotal = due.length < 50 ? due.length : countResultDue();
  const log = listReminders({ limit: 50 });

  return (
    <div className="space-y-6">
      <PageHeader
        title="リマインド・すっぽかし防止"
        desc="予定中のアポに、前日18時と1時間前に自動でお知らせを送ります（LINE 連携済みなら LINE、なければメール）。本文には日時・方法・連絡先と、日時の変更・取り消しができる予約リンクが入ります。開始から3時間たっても結果が未記録なら「結果を記録」の要対応に、不在（すっぽかし）にすると再調整の下書きを自動で作ります。"
      >
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← オートパイロットへ
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-[1fr_auto] sm:items-center">
        <div className="space-y-1 text-sm">
          <div className="font-bold text-slate-800">
            状態:{" "}
            {envOn && settings.enabled ? (
              <span className="text-emerald-600">オン</span>
            ) : (
              <span className="text-amber-600">オフ{!envOn && "（REMINDERS_ENABLED=0）"}</span>
            )}
          </div>
          <div className="text-xs text-slate-500">
            メール: MAIL_MODE={mail.mode}
            {mail.mode === "dry" && "（記録だけ・送りません）"}／LINE: {line.configured ? `LINE_MODE=${line.mode}` : "未設定（メールで送ります）"}
            {line.configured && line.mode === "dry" && "（記録だけ）"}
          </div>
          <div className="text-xs text-slate-500">本番送信（live）は設定の「自動送信」オンのときだけ。10分ごとの定時チェックで送ります。</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={toggleRemindersAction}>
            <input type="hidden" name="enabled" value={settings.enabled ? "0" : "1"} />
            <button className={`rounded-lg px-4 py-2 text-sm font-bold text-white ${settings.enabled ? "bg-slate-500 hover:bg-slate-600" : "bg-emerald-600 hover:bg-emerald-700"}`}>
              {settings.enabled ? "オフにする" : "オンにする"}
            </button>
          </form>
          <form action={runRemindersNowAction}>
            <button className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-bold text-white hover:bg-sky-700">今すぐ確認して送る</button>
          </form>
        </div>
      </section>

      {dueTotal > 0 && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
          <h2 className="mb-2 text-sm font-bold text-amber-900">結果を記録（{dueTotal}件{dueTotal > due.length ? `・先頭 ${due.length} 件を表示` : ""}）</h2>
          <p className="mb-3 text-xs text-amber-800">開始から3時間たっても「予定」のままです。アポ管理で 実施済み・不在・キャンセル を記録してください（不在にすると再調整の下書きを作ります）。</p>
          <ul className="space-y-1 text-sm">
            {due.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-800">{a.company || a.leadId}</span>
                <span className="text-slate-600">{a.scheduledAt ? labelJst(a.scheduledAt.slice(0, 16)) : ""}</span>
                <Link href={`/appointments?biz=${a.businessId}`} className="text-xs font-bold text-sky-700 underline">
                  結果を記録 →
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-slate-800">これからのアポ（{upcoming.length}）</h2>
        {upcoming.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">日時の決まった予定中のアポはありません。</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-2">日時</th>
                  <th className="px-3 py-2">会社</th>
                  <th className="px-3 py-2">方法</th>
                  <th className="px-3 py-2">送り先</th>
                  <th className="px-3 py-2">前日</th>
                  <th className="px-3 py-2">1時間前</th>
                </tr>
              </thead>
              <tbody>
                {upcoming.map((u) => (
                  <tr key={u.appointment.id} className="border-t border-slate-100">
                    <td className="whitespace-nowrap px-3 py-2 font-bold text-slate-800">{labelJst(u.appointment.scheduledAt!.slice(0, 16))}</td>
                    <td className="px-3 py-2">
                      <Link href={`/leads/${u.appointment.leadId}`} className="text-sky-700 hover:underline">
                        {u.appointment.company || u.appointment.leadId}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{u.method || "—"}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{u.channel.kind === "none" ? <span className="text-amber-600">{u.channel.reason}</span> : CH_JA[u.channel.kind]}</td>
                    <td className="px-3 py-2">
                      <RecBadge rec={u.records.day_before} dueAt={u.timing.at - u.timing.dayBeforeAt > 3 * 3_600_000 ? u.timing.dayBeforeAt : 0} now={now} />
                    </td>
                    <td className="px-3 py-2">
                      <RecBadge rec={u.records.hour_before} dueAt={u.timing.hourBeforeAt} now={now} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-slate-800">最近の記録</h2>
        {log.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">まだ記録はありません。</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-2">記録</th>
                  <th className="px-3 py-2">種類</th>
                  <th className="px-3 py-2">会社</th>
                  <th className="px-3 py-2">アポ日時</th>
                  <th className="px-3 py-2">結果</th>
                </tr>
              </thead>
              <tbody>
                {log.map((r) => (
                  <tr key={`${r.appointmentId}-${r.kind}`} className="border-t border-slate-100">
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{labelEpoch(Date.parse(r.updatedAt))}</td>
                    <td className="px-3 py-2">{REMINDER_KIND_LABEL[r.kind] ?? r.kind}</td>
                    <td className="px-3 py-2">
                      <Link href={`/leads/${r.leadId}`} className="text-sky-700 hover:underline">
                        {r.company || r.leadId}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">{r.scheduledAt ? labelJst(r.scheduledAt.slice(0, 16)) : "—"}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      <span className={r.ok ? "" : "font-bold text-rose-700"}>
                        {MODE_JA[r.mode] ?? r.mode}・{CH_JA[r.channel] ?? r.channel}
                      </span>{" "}
                      {r.detail}
                      {r.outboxId && (
                        <Link href="/outbox" className="ml-1 text-sky-700 underline">
                          下書きを見る
                        </Link>
                      )}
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
