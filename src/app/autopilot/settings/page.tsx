import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { getMailConfig } from "@/lib/mailer";
import { planAll } from "@/lib/auto/pacing";
import { getSettings, GOAL_LABEL, GOAL_TYPES, goalHasOrders } from "@/lib/auto/store";
import { orderSetupIssues } from "@/lib/auto/orders";
import { saveAutopilotSettingsAction } from "../../auto-actions/autopilot-actions";

export const dynamic = "force-dynamic";

function Toggle({ name, label, desc, checked }: { name: string; label: string; desc: string; checked: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-4 hover:bg-slate-50">
      <input type="checkbox" name={name} defaultChecked={checked} className="mt-1 h-4 w-4 accent-brand-600" />
      <span>
        <span className="block text-sm font-bold text-slate-800">{label}</span>
        <span className="block text-xs leading-relaxed text-slate-500">{desc}</span>
      </span>
    </label>
  );
}

export default async function AutopilotSettingsPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const s = getSettings();
  const mail = getMailConfig();
  const { businesses } = planAll();
  const plan = new Map(businesses.map((p) => [p.businessId, p]));

  const active = businesses.filter((p) => p.enabled);
  const sumTarget = BUSINESSES.filter((b) => !b.draft && s.targets[b.id]?.enabled && s.targets[b.id]?.goal !== "order").reduce((a, b) => a + (s.targets[b.id]?.monthlyAppointments ?? 0), 0);
  // メールで本来必要な初回配信数（上限を考えない場合）と、フォロー分込みの1日送信量
  const wantedEmail = active
    .filter((p) => p.primaryChannel === "email")
    .reduce((a, p) => a + (p.yields.perFirstTouch > 0 ? Math.ceil(p.perDayNeeded / p.yields.perFirstTouch) : 0), 0);
  const warnings: string[] = [];
  if (s.autoSend && mail.mode === "live") warnings.push(`自動送信がONで MAIL_MODE=live です。承認済みのメールがリード宛に実際に送信されます（1日 ${mail.dailyLimit} 通まで）。`);
  if (s.autoSend && !s.autoApprove) warnings.push("自動送信はONですが自動承認はOFFです。人が承認したドラフトだけが送られます。");
  if (wantedEmail * 2 > mail.dailyLimit)
    warnings.push(
      `目標達成にはメール初回配信だけで1日約 ${wantedEmail} 通（フォロー込みで約 ${wantedEmail * 2} 通）が必要ですが、MAIL_DAILY_LIMIT は ${mail.dailyLimit} 通です。不足分は架電（人）で補う計画になります。上限を上げるか、架電体制を確保してください。`,
    );
  warnings.push(...orderSetupIssues(s));
  if (sumTarget < s.groupMonthlyTarget) warnings.push(`有効な事業の目標合計（${sumTarget} 件）がグループ目標（${s.groupMonthlyTarget} 件）を下回っています。`);

  return (
    <div className="space-y-6">
      <PageHeader title="オートパイロット設定" desc="目標・実行時刻・自動化の範囲を決めます。メール送信は常に MAIL_MODE と1日上限が優先されます。">
        <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ← オートパイロットへ
        </Link>
      </PageHeader>

      <Flash msg={msg} ok={ok !== "0"} />

      {warnings.length > 0 && (
        <div className="space-y-2">
          {warnings.map((w, i) => (
            <div key={i} className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              注意：{w}
            </div>
          ))}
        </div>
      )}

      <form action={saveAutopilotSettingsAction} className="space-y-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-bold text-slate-800">全体</h2>
          <div className="grid gap-3 md:grid-cols-3">
            <Toggle name="autopilot" label="毎日の自動サイクル" desc="指定時刻以降、1日1回サイクルを自動で実行します（サーバー起動中のみ）。" checked={s.autopilot} />
            <Toggle name="autoApprove" label="自動承認" desc="品質確認（カントク）に合格したドラフトを人の承認なしで承認済みにします。" checked={s.autoApprove} />
            <Toggle
              name="autoSend"
              label="自動送信（メール）"
              desc={`承認済みメールを自動で送ります。現在 MAIL_MODE=${mail.mode}${mail.mode === "live" ? "（実送信）" : mail.mode === "test" ? "（テスト宛先のみ）" : "（送らず記録のみ）"}。LINE・架電は対象外。`}
              checked={s.autoSend}
            />
          </div>
          <div className="mt-4 flex flex-wrap gap-6 text-sm">
            <label className="text-slate-600">
              実行時刻（JST）
              <select name="runHour" defaultValue={s.runHour} className="ml-2 rounded-lg border border-slate-300 px-2 py-1.5">
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {h}:00
                  </option>
                ))}
              </select>
            </label>
            <label className="text-slate-600">
              グループ月間アポ目標
              <input name="groupMonthlyTarget" type="number" min={0} defaultValue={s.groupMonthlyTarget} className="ml-2 w-24 rounded-lg border border-slate-300 px-2 py-1.5" />
              <span className="ml-1">件</span>
            </label>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-bold text-slate-800">事業ごとの目標</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">対象</th>
                  <th className="py-2 pr-3 font-medium">事業</th>
                  <th className="py-2 pr-3 font-medium">月間アポ・予約目標</th>
                  <th className="py-2 pr-3 font-medium">発掘エリア</th>
                  <th className="py-2 pr-3 font-medium">発掘上限/日</th>
                  <th className="py-2 font-medium">今の計画（1日）</th>
                </tr>
              </thead>
              <tbody>
                {BUSINESSES.filter((b) => !b.draft).map((b) => {
                  const t = s.targets[b.id];
                  const p = plan.get(b.id);
                  const goal = t?.goal ?? "appointment";
                  return [
                    <tr key={b.id} className="border-t border-slate-100">
                      <td className="py-2 pr-3">
                        <input type="checkbox" name={`t.${b.id}.enabled`} defaultChecked={!!t?.enabled} className="h-4 w-4 accent-brand-600" />
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3">
                        <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: b.hex }} />
                        <span className="font-semibold text-slate-800">{b.name}</span>
                        <span className="ml-1 text-[11px] text-slate-400">{b.primaryChannel === "line" ? "LINE" : "メール"}</span>
                      </td>
                      <td className="py-2 pr-3">
                        <input name={`t.${b.id}.target`} type="number" min={0} defaultValue={t?.monthlyAppointments ?? 50} className="w-20 rounded-lg border border-slate-300 px-2 py-1" />
                      </td>
                      <td className="py-2 pr-3">
                        <input name={`t.${b.id}.region`} defaultValue={t?.region ?? ""} className="w-40 rounded-lg border border-slate-300 px-2 py-1" />
                      </td>
                      <td className="py-2 pr-3">
                        <input name={`t.${b.id}.scoutMax`} type="number" min={0} max={500} defaultValue={t?.dailyScoutMax ?? 40} className="w-20 rounded-lg border border-slate-300 px-2 py-1" />
                      </td>
                      <td className="whitespace-nowrap py-2 text-xs text-slate-500">
                        {p ? `候補${p.daily.newLeads}・配信${p.daily.firstTouches}・架電${p.daily.calls}` : "—"}
                      </td>
                    </tr>,
                    <tr key={`${b.id}-goal`}>
                      <td />
                      <td colSpan={5} className="pb-3 pr-3">
                        <div className="flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                          <label>
                            ゴール
                            <select name={`t.${b.id}.goal`} defaultValue={goal} className="ml-1 rounded-lg border border-slate-300 px-2 py-1 text-sm text-slate-800">
                              {GOAL_TYPES.map((g) => (
                                <option key={g} value={g}>
                                  {GOAL_LABEL[g]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            成果の呼び名
                            <input name={`t.${b.id}.label`} defaultValue={t?.conversionLabel ?? ""} placeholder="例: 初回注文" className="ml-1 w-32 rounded-lg border border-slate-300 px-2 py-1 text-sm" />
                          </label>
                          <label>
                            月間注文目標
                            <input name={`t.${b.id}.orders`} type="number" min={0} defaultValue={t?.monthlyOrders ?? 0} className="ml-1 w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm" />
                          </label>
                          <label className="min-w-0 flex-1">
                            注文URL（注文サイト・フォーム）
                            <input name={`t.${b.id}.orderUrl`} type="url" defaultValue={t?.orderUrl ?? ""} placeholder="https://" className="mt-0.5 block w-full min-w-48 rounded-lg border border-slate-300 px-2 py-1 text-sm" />
                          </label>
                          <label className="min-w-0 flex-1">
                            価格表URL（PDF・ページ）
                            <input name={`t.${b.id}.priceUrl`} type="url" defaultValue={t?.priceListUrl ?? ""} placeholder="https://" className="mt-0.5 block w-full min-w-48 rounded-lg border border-slate-300 px-2 py-1 text-sm" />
                          </label>
                          {p?.orders && (
                            <span className="whitespace-nowrap">
                              今月の{t?.conversionLabel || "注文"} {p.orders.actual}/{p.orders.target}
                            </span>
                          )}
                          {!goalHasOrders(goal) && <span className="text-[11px] text-slate-400">注文URL・目標は「注文」「注文＋アポ」のときに使います</span>}
                        </div>
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-400">
            「今の計画」は保存済みの設定で計算した値です。保存後に再計算されます。ゴールが「注文」「注文＋アポ」の事業は、文面に価格表・注文サイトへの計測リンク（/go/…）が入り、開いた回数と注文（/orders）を成果として数えます。「予約」は予約ページ経由でアポと同じく数えます。
          </p>
        </section>

        <button className="rounded-lg bg-brand-600 px-6 py-2.5 text-sm font-bold text-white shadow hover:bg-brand-700">保存</button>
      </form>
    </div>
  );
}
