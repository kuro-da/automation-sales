import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { listLeads } from "@/lib/crm";
import { availableSlots, getRules, groupByWeek, labelJst, listBookings, METHOD_LABEL, type BookingMethod } from "@/lib/auto/booking";
import { makeTestLinkAction, saveBookingRulesAction } from "../../auto-actions/booking-actions";

export const dynamic = "force-dynamic";

const WD = ["日", "月", "火", "水", "木", "金", "土"];
const STATUS_JA: Record<string, string> = { scheduled: "予定", done: "実施済み", no_show: "不在", canceled: "取消" };

export default async function BookingAdminPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string; biz?: string; link?: string }> }) {
  const { msg, ok, biz, link } = await searchParams;
  const list = BUSINESSES.filter((b) => !b.draft);
  const b = list.find((x) => x.id === biz) ?? list[0];
  const r = getRules(b.id);
  const weeks = groupByWeek(availableSlots(b.id, { rules: r }));
  const bookings = listBookings({ limit: 100 });
  const leads = listLeads({ businessId: b.id, limit: 300 }) // 全件を読んでから切らない;
  const num = "w-20 rounded-lg border border-slate-300 px-2 py-1";

  return (
    <div className="space-y-6">
      <PageHeader
        title="セルフ予約"
        desc="見込み客がメール・フォーム文面のリンクから日時を選ぶと、その場でアポが登録されます（返信→日程調整の手作業なし）。事業ごとの受付ルールをここで決めます。祝日・年末年始は自動で除外されます。"
      >
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← オートパイロットへ
        </Link>
      </PageHeader>

      <Flash msg={msg} ok={ok !== "0"} />
      {link && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm">
          <p className="mb-1 font-bold text-sky-900">テスト用リンク</p>
          <a href={link} target="_blank" rel="noreferrer" className="break-all text-sky-700 underline">
            {link}
          </a>
          <p className="mt-1 text-xs text-sky-800">開いて予約すると本当にアポが登録されます（確認メールは MAIL_MODE に従います）。</p>
        </div>
      )}

      <nav className="flex flex-wrap gap-2">
        {list.map((x) => (
          <Link
            key={x.id}
            href={`/autopilot/booking?biz=${x.id}`}
            className={`rounded-full border px-3 py-1 text-sm font-bold ${x.id === b.id ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}
          >
            {x.name}
          </Link>
        ))}
      </nav>

      <form action={saveBookingRulesAction} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <input type="hidden" name="businessId" value={b.id} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-800">
            {b.name} の受付ルール <span className="ml-2 text-xs font-normal text-slate-500">ゴール: {b.cta}</span>
          </h2>
          <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
            <input type="checkbox" name="enabled" defaultChecked={r.enabled} className="h-4 w-4 accent-brand-600" />
            予約を受け付ける
          </label>
        </div>
        <div className="flex flex-wrap gap-4 text-sm text-slate-700">
          <span>受付曜日</span>
          {WD.map((w, i) => (
            <label key={i} className="flex items-center gap-1">
              <input type="checkbox" name="weekdays" value={i} defaultChecked={r.weekdays.includes(i)} className="h-4 w-4" />
              {w}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-3 text-sm text-slate-700">
          <label>
            開始 <input name="startHour" type="number" min={0} max={23} defaultValue={r.startHour} className={num} /> 時
          </label>
          <label>
            終了 <input name="endHour" type="number" min={1} max={24} defaultValue={r.endHour} className={num} /> 時
          </label>
          <label>
            1枠 <input name="slotMinutes" type="number" min={10} max={240} step={5} defaultValue={r.slotMinutes} className={num} /> 分
          </label>
          <label>
            枠の間隔 <input name="bufferMinutes" type="number" min={0} max={240} step={5} defaultValue={r.bufferMinutes} className={num} /> 分
          </label>
          <label>
            同時枠数 <input name="maxPerSlot" type="number" min={1} max={50} defaultValue={r.maxPerSlot} className={num} /> 件
          </label>
          <label>
            受付締切 <input name="leadHours" type="number" min={0} max={336} defaultValue={r.leadHours} className={num} /> 時間前（かつ翌営業日以降）
          </label>
          <label>
            受付期間 <input name="horizonDays" type="number" min={1} max={90} defaultValue={r.horizonDays} className={num} /> 日先まで
          </label>
        </div>
        <div className="flex flex-wrap gap-4 text-sm text-slate-700">
          <span>方法</span>
          {(Object.keys(METHOD_LABEL) as BookingMethod[]).map((m) => (
            <label key={m} className="flex items-center gap-1">
              <input type="checkbox" name="methods" value={m} defaultChecked={r.methods.includes(m)} className="h-4 w-4" />
              {METHOD_LABEL[m]}
            </label>
          ))}
        </div>
        <label className="block text-sm text-slate-700">
          休業日（祝日以外。YYYY-MM-DD か毎年の MM-DD をカンマ区切り）
          <input name="closedDates" defaultValue={r.closedDates.join(", ")} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
        </label>
        <button className="rounded-lg bg-brand-600 px-6 py-2 text-sm font-bold text-white shadow hover:bg-brand-700">保存</button>
      </form>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">
          今の空き枠（{b.name}・{weeks.reduce((a, w) => a + w.days.reduce((x, d) => x + d.slots.length, 0), 0)} 枠）
        </h2>
        {weeks.length === 0 ? (
          <p className="text-sm text-slate-500">受付できる枠がありません。</p>
        ) : (
          <div className="space-y-3">
            {weeks.map((w) => (
              <div key={w.weekStart}>
                <p className="mb-1 text-xs font-bold text-slate-500">{labelJst(w.weekStart)} の週</p>
                <div className="space-y-1">
                  {w.days.map((d) => (
                    <p key={d.date} className="text-xs text-slate-700">
                      <span className="mr-2 inline-block w-24 font-semibold">{labelJst(d.date)}</span>
                      <span className="tabular-nums">{d.slots.map((s) => s.time).join("  ")}</span>
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">テスト用リンクを作る</h2>
        <form action={makeTestLinkAction} className="flex flex-wrap items-center gap-2">
          <select name="leadId" className="min-w-[16rem] rounded-lg border border-slate-300 px-2 py-1.5 text-sm" defaultValue="">
            <option value="" disabled>
              {b.name} のリードを選ぶ（{leads.length} 件）
            </option>
            {leads.map((l) => (
              <option key={l.id} value={l.id}>
                {l.company}
                {l.email ? `（${l.email}）` : ""}
              </option>
            ))}
          </select>
          <button className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 text-sm font-bold text-slate-700 hover:bg-slate-50">リンクを作る</button>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">予約ページ経由のアポ（全事業・新しい順）</h2>
        {bookings.length === 0 ? (
          <p className="text-sm text-slate-500">まだありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">日時</th>
                  <th className="py-2 pr-3 font-medium">会社</th>
                  <th className="py-2 pr-3 font-medium">事業</th>
                  <th className="py-2 pr-3 font-medium">方法</th>
                  <th className="py-2 pr-3 font-medium">状態</th>
                  <th className="py-2 font-medium">メモ</th>
                </tr>
              </thead>
              <tbody>
                {bookings.map((a) => (
                  <tr key={a.id} className={`border-t border-slate-100 ${a.status === "canceled" ? "text-slate-400" : ""}`}>
                    <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{a.scheduledAt ? labelJst(a.scheduledAt.slice(0, 16)) : "—"}</td>
                    <td className="py-2 pr-3">
                      <Link href={`/leads/${a.leadId}`} className="font-semibold hover:underline">
                        {a.company ?? a.leadId}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3">{BUSINESSES.find((x) => x.id === a.businessId)?.name ?? a.businessId}</td>
                    <td className="whitespace-nowrap py-2 pr-3">{a.method || "—"}</td>
                    <td className="whitespace-nowrap py-2 pr-3">{STATUS_JA[a.status] ?? a.status}</td>
                    <td className="py-2 text-xs text-slate-500">{a.notes}</td>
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
