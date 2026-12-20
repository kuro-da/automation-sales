import Link from "next/link";
import { BUSINESSES } from "@/lib/businesses";
import { countAppointments, countMonthAppointmentsByBusiness, getSettings, listAppointments, monthStartJst, type AppointmentStatus } from "@/lib/auto/store";
import { resultDueSet } from "@/lib/auto/reminders";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { LeadPicker } from "@/components/LeadPicker";
import { Pager, pageParam } from "@/components/Pager";
import { appointmentStatusAction, manualAppointmentAction } from "../auto-actions/inbox-actions";

export const dynamic = "force-dynamic";

const SOURCE_JA: Record<string, string> = { email_reply: "メール返信", line: "LINE", call: "架電", form: "フォーム", booking: "予約ページ", manual: "手動" };
const STATUS_JA: Record<AppointmentStatus, string> = { scheduled: "予定", done: "実施済み", no_show: "不在・すっぽかし", canceled: "キャンセル" };
const STATUS_CLS: Record<AppointmentStatus, string> = {
  scheduled: "bg-sky-100 text-sky-800",
  done: "bg-emerald-100 text-emerald-800",
  no_show: "bg-amber-100 text-amber-800",
  canceled: "bg-slate-100 text-slate-500",
};

function Bar({ value, target, color }: { value: number; target: number; color: string }) {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
    </div>
  );
}

/** 月の経過割合（JST）。ペース判定に使う。 */
function monthProgress(): number {
  const now = Date.now();
  const start = new Date(monthStartJst()).getTime();
  const j = new Date(now + 9 * 3_600_000);
  const days = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.min(1, (now - start) / (days * 86_400_000));
}

const PER_PAGE = 50;

export default async function AppointmentsPage({ searchParams }: { searchParams: Promise<{ msg?: string; all?: string; biz?: string; page?: string }> }) {
  const { msg, all, biz, page: rawPage } = await searchParams;
  const settings = getSettings();
  const bizList = BUSINESSES.filter((b) => !b.draft);
  // 性能: 事業ごとの今月のアポ数は1回の GROUP BY で数える
  const monthByBiz = countMonthAppointmentsByBusiness();
  const groupCount = Object.values(monthByBiz).reduce((a, n) => a + n, 0);
  const groupTarget = settings.groupMonthlyTarget;
  const pace = monthProgress();
  // 一覧は1ページ分だけ読み、「結果を記録」待ちはまとめて判定する
  const filter = { since: all ? undefined : monthStartJst(), businessId: biz || undefined };
  const total = countAppointments(filter);
  const { page, offset } = pageParam(rawPage, total, PER_PAGE);
  const appts = listAppointments({ ...filter, limit: PER_PAGE, offset });
  const resultDue = resultDueSet(appts.filter((a) => a.status === "scheduled").map((a) => a.id));
  const params = { all: all ? "1" : undefined, biz: biz || undefined };

  return (
    <div className="space-y-6">
      <PageHeader
        title="アポ管理"
        desc="今月のアポ数を事業ごとの目標と比べて確認します。メール返信・架電・手動登録で獲得したアポはすべてここに集計されます（キャンセルは除外）。"
      />
      <Flash msg={msg} />
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
        <a href={`/api/appointments/export?format=xlsx${biz ? `&biz=${encodeURIComponent(biz)}` : ""}`} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700">
          Excel 書き出し
        </a>
        <a href={`/api/appointments/export?format=csv${biz ? `&biz=${encodeURIComponent(biz)}` : ""}`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-50">
          CSV
        </a>
        <Link href="/autopilot/integrations-out" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-50">
          カレンダー連携・通知 →
        </Link>
      </div>

      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-500">グループ全体（今月）</div>
            <div className="mt-1 text-3xl font-black text-slate-900">
              {groupCount}
              <span className="ml-1 text-base font-bold text-slate-400">/ {groupTarget} 件</span>
            </div>
          </div>
          <div className="text-xs text-slate-500">
            月の経過 {Math.round(pace * 100)}%・ペース目安 {Math.round(groupTarget * pace)} 件
          </div>
        </div>
        <div className="mt-3">
          <Bar value={groupCount} target={groupTarget} color={groupCount >= groupTarget * pace ? "#059669" : "#f59e0b"} />
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {bizList.map((b) => {
            const t = settings.targets[b.id];
            const target = t?.monthlyAppointments ?? 50;
            const n = monthByBiz[b.id] ?? 0;
            const behind = n < target * pace;
            return (
              <Link key={b.id} href={`/appointments?biz=${b.id}`} className="rounded-2xl border border-slate-200 p-4 hover:bg-slate-50">
                <div className="flex items-center gap-2">
                  <BizBadge id={b.id} />
                  <span className="text-sm font-bold text-slate-800">{b.name}</span>
                  {t && !t.enabled && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">自動化オフ</span>}
                  <span className={`ml-auto text-sm font-black ${behind ? "text-amber-600" : "text-emerald-600"}`}>
                    {n}
                    <span className="text-xs font-semibold text-slate-400"> / {target}</span>
                  </span>
                </div>
                <div className="mt-2">
                  <Bar value={n} target={target} color={b.hex} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {n >= target ? "目標達成" : `残り ${target - n} 件${behind ? `・ペース遅れ（目安 ${Math.round(target * pace)} 件）` : "・ペース順調"}`}
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">アポ登録（手動）</h2>
        <form action={manualAppointmentAction} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr] sm:items-end">
          <label className="text-xs text-slate-500">
            リード
            <LeadPicker required className="mt-1" />
          </label>
          <label className="text-xs text-slate-500">
            日時
            <input type="datetime-local" name="scheduledAt" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs text-slate-500">
            経路
            <select name="source" defaultValue="manual" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800">
              {Object.entries(SOURCE_JA).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <input name="notes" placeholder="メモ（例: 紹介経由・決裁者同席）" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:col-span-2" />
          <button className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-sky-700">アポ登録</button>
        </form>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
          <h2 className="mr-2 text-sm font-bold text-slate-800">アポ一覧（{total}）</h2>
          <Link href="/appointments" className={`rounded-full px-3 py-1 ${!all && !biz ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
            今月
          </Link>
          <Link href="/appointments?all=1" className={`rounded-full px-3 py-1 ${all ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
            すべて
          </Link>
          {biz && <span className="rounded-full bg-slate-900 px-3 py-1 text-white">事業で絞り込み中</span>}
        </div>
        {appts.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">該当するアポはまだありません。</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="px-4 pt-3">
              <Pager basePath="/appointments" params={params} page={page} perPage={PER_PAGE} total={total} />
            </div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2">会社</th>
                  <th className="px-4 py-2">経路</th>
                  <th className="px-4 py-2">日時</th>
                  <th className="px-4 py-2">状態</th>
                  <th className="px-4 py-2">結果を記録</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {appts.map((a) => (
                  <tr key={a.id} className="align-top">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <BizBadge id={a.businessId} />
                        <Link href={`/leads/${a.leadId}`} className="font-semibold text-brand-700 hover:underline">
                          {a.company ?? "（削除済み）"}
                        </Link>
                      </div>
                      {a.notes && <div className="mt-1 text-xs text-slate-500">{a.notes}</div>}
                      <div className="mt-0.5 text-[11px] text-slate-400">登録 {a.createdAt.slice(0, 10)}</div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{SOURCE_JA[a.source] ?? a.source}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{a.scheduledAt ? a.scheduledAt.slice(0, 16).replace("T", " ") : "未定"}</td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${STATUS_CLS[a.status]}`}>{STATUS_JA[a.status]}</span>
                      {a.status === "scheduled" && resultDue.has(a.id) && <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-xs font-bold text-rose-700">結果を記録</span>}
                    </td>
                    <td className="px-4 py-2.5">
                      {/* 1行1フォーム（押したボタンの status を送る） */}
                      <form action={appointmentStatusAction} className="flex flex-wrap gap-1">
                        <input type="hidden" name="id" value={a.id} />
                        {(["done", "no_show", "canceled", "scheduled"] as AppointmentStatus[])
                          .filter((st) => st !== a.status)
                          .map((st) => (
                            <button
                              key={st}
                              name="status"
                              value={st}
                              className="rounded-md border border-slate-300 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              {st === "scheduled" ? "予定に戻す" : STATUS_JA[st]}
                            </button>
                          ))}
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="px-4 pb-3">
              <Pager basePath="/appointments" params={params} page={page} perPage={PER_PAGE} total={total} />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
