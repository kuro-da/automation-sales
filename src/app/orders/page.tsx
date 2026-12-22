import Link from "next/link";
import { BUSINESSES } from "@/lib/businesses";
import { getSettings, goalHasOrders, GOAL_LABEL, monthStartJst } from "@/lib/auto/store";
import { appUrl } from "@/lib/auto/booking";
import {
  countClicksByBusiness,
  countMonthOrdersByBusiness,
  countOrders,
  listOrderIntents,
  listOrders,
  ORDER_SOURCE_LABEL,
  orderSetupIssues,
} from "@/lib/auto/orders";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { LeadPicker } from "@/components/LeadPicker";
import { Pager, pageParam } from "@/components/Pager";
import { manualOrderAction } from "../auto-actions/order-actions";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;
const yen = (n: number | null) => (n == null ? "—" : `${n.toLocaleString("ja-JP")}円`);
const jst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string; all?: string; biz?: string; page?: string }> }) {
  const { msg, ok, all, biz, page: rawPage } = await searchParams;
  const settings = getSettings();
  const since = monthStartJst();
  const monthByBiz = countMonthOrdersByBusiness();
  const clicks = countClicksByBusiness(since);
  const orderBiz = BUSINESSES.filter((b) => !b.draft && goalHasOrders(settings.targets[b.id]?.goal));
  const filter = { since: all ? undefined : since, businessId: biz || undefined };
  const total = countOrders(filter);
  const { page, offset } = pageParam(rawPage, total, PER_PAGE);
  const orders = listOrders({ ...filter, limit: PER_PAGE, offset });
  const intents = listOrderIntents(20);
  const issues = orderSetupIssues(settings);
  const params = { all: all ? "1" : undefined, biz: biz || undefined };
  const webhookConfigured = Boolean(process.env.ORDER_WEBHOOK_SECRET?.trim());

  return (
    <div className="space-y-6">
      <PageHeader
        title="注文"
        desc="価格表・注文サイトがゴールの事業の成果（注文・サンプル請求）を記録します。文面の注文リンクのクリック、注文サイトからの Webhook、手入力の注文がここに集計されます。"
      >
        <Link href="/ads" className="rounded-lg bg-slate-900 px-4 py-2 font-bold text-white">広告効果</Link>
          <Link href="/autopilot/settings" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          ゴール・注文URLの設定
        </Link>
      </PageHeader>
      <Flash msg={msg} ok={ok !== "0"} />

      {issues.length > 0 && (
        <div className="space-y-2">
          {issues.map((w, i) => (
            <div key={i} className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              注意：{w}
            </div>
          ))}
        </div>
      )}

      <section className="grid gap-4 sm:grid-cols-2">
        {orderBiz.length === 0 && (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
            ゴールが「注文」の事業はありません（/autopilot/settings で設定できます）。
          </p>
        )}
        {orderBiz.map((b) => {
          const t = settings.targets[b.id];
          const n = monthByBiz[b.id] ?? 0;
          const c = clicks[b.id] ?? { order: 0, price: 0, leads: 0 };
          return (
            <Link key={b.id} href={`/orders?biz=${b.id}`} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:bg-slate-50">
              <div className="flex items-center gap-2">
                <BizBadge id={b.id} />
                <span className="text-sm font-bold text-slate-800">{b.name}</span>
                <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800">{GOAL_LABEL[t.goal]}</span>
                <span className="ml-auto text-sm font-black text-slate-900">
                  {n}
                  <span className="text-xs font-semibold text-slate-400"> / {t.monthlyOrders} 件</span>
                </span>
              </div>
              <div className="mt-2 text-xs text-slate-500">
                今月: 価格表を開いた {c.price}回・注文サイトを開いた {c.order}回（{c.leads}社）→ {t.conversionLabel} {n}件
              </div>
            </Link>
          );
        })}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">注文の記録（手入力）</h2>
        <form action={manualOrderAction} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr] sm:items-end">
          <label className="text-xs text-slate-500">
            リード
            <LeadPicker required className="mt-1" />
          </label>
          <label className="text-xs text-slate-500">
            金額（円・任意）
            <input name="amount" inputMode="numeric" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs text-slate-500">
            経路
            <select name="source" defaultValue="manual" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800">
              <option value="manual">{ORDER_SOURCE_LABEL.manual}</option>
              <option value="phone">{ORDER_SOURCE_LABEL.phone}</option>
              <option value="order_site">{ORDER_SOURCE_LABEL.order_site}</option>
            </select>
          </label>
          <label className="text-xs text-slate-500">
            日時（任意・既定は今）
            <input type="datetime-local" name="at" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs text-slate-500">
            注文番号（任意・二重登録防止）
            <input name="externalId" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" name="won" className="h-4 w-4 accent-brand-600" />
            成約にする（全配信を停止）
          </label>
          <input name="note" placeholder="メモ（例: 初回 10ケース・FAX注文）" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:col-span-2" />
          <button className="rounded-lg bg-orange-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-orange-700">注文を記録</button>
        </form>
        <p className="mt-2 text-xs text-slate-400">初回の注文で、そのリードへの Stage A（売り込み）の未送信分は取り下げられます。成約にするのはチェックしたときだけです。</p>
      </section>

      {intents.length > 0 && (
        <section className="rounded-2xl border border-orange-200 bg-orange-50 p-5">
          <h2 className="mb-2 text-sm font-bold text-orange-900">注文希望の返信（注文の記録待ち）</h2>
          <ul className="space-y-1 text-sm">
            {intents.map((x) => (
              <li key={x.id} className="flex items-center gap-2">
                <BizBadge id={x.businessId} />
                <Link href={`/leads/${x.id}`} className="font-semibold text-brand-700 hover:underline">
                  {x.company}
                </Link>
                <span className="text-xs text-slate-500">{x.at ? jst(x.at) : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
          <h2 className="mr-2 text-sm font-bold text-slate-800">注文一覧（{total}）</h2>
          <Link href="/orders" className={`rounded-full px-3 py-1 ${!all && !biz ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
            今月
          </Link>
          <Link href="/orders?all=1" className={`rounded-full px-3 py-1 ${all ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
            すべて
          </Link>
          {biz && <span className="rounded-full bg-slate-900 px-3 py-1 text-white">事業で絞り込み中</span>}
        </div>
        {orders.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">該当する注文はまだありません。</p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="px-4 pt-3">
              <Pager basePath="/orders" params={params} page={page} perPage={PER_PAGE} total={total} />
            </div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2">会社</th>
                  <th className="px-4 py-2">経路</th>
                  <th className="px-4 py-2">金額</th>
                  <th className="px-4 py-2">日時</th>
                  <th className="px-4 py-2">注文番号</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.id} className="align-top">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <BizBadge id={o.businessId} />
                        {o.leadId ? (
                          <Link href={`/leads/${o.leadId}`} className="font-semibold text-brand-700 hover:underline">
                            {o.company ?? "（削除済み）"}
                          </Link>
                        ) : (
                          <span className="text-xs font-semibold text-amber-700">リード未特定</span>
                        )}
                      </div>
                      {o.note && <div className="mt-1 text-xs text-slate-500">{o.note}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{ORDER_SOURCE_LABEL[o.source] ?? o.source}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{yen(o.amount)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{jst(o.at)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-400">{o.externalId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="px-4 pb-3">
              <Pager basePath="/orders" params={params} page={page} perPage={PER_PAGE} total={total} />
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-sm">
        <h2 className="mb-2 text-sm font-bold text-slate-800">注文サイトとの連携（Webhook）</h2>
        <p className="text-xs leading-relaxed">
          Shopify・BASE・STORES・Square・Googleフォーム等の注文を、Zapier / Make から次の宛先へ POST すると自動で記録します
          {webhookConfigured ? "（ORDER_WEBHOOK_SECRET 設定済み）" : "（ORDER_WEBHOOK_SECRET が未設定のため、今は受け付けません）"}。
        </p>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">{`POST ${appUrl()}/api/orders/webhook
x-order-secret: <ORDER_WEBHOOK_SECRET>
Content-Type: application/json

{ "orderId": "1001", "ref": "<注文リンクの ?ref= の値>", "email": "buyer@example.jp",
  "phone": "03-1234-5678", "company": "株式会社〇〇", "amount": 12000, "businessId": "meat" }`}</pre>
        <p className="mt-2 text-xs text-slate-500">
          リードは ref → メール → 電話番号の順で特定します。同じ orderId の再送は二重に数えません。特定できない注文は businessId の事業に「リード未特定」として記録します。
        </p>
      </section>
    </div>
  );
}
