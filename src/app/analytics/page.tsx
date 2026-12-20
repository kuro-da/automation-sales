import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { analyticsBusinesses, getAnalytics, resolvePeriod, DIMENSION_LABEL, type Dimension, type SegmentRow } from "@/lib/auto/analytics";
import { bestSendHours, scoutFocusHints } from "@/lib/auto/learning";
import { FunnelChart, PaceChart, RateBars, SegmentedBar } from "./charts";

export const dynamic = "force-dynamic";

const fmt = (n: number) => n.toLocaleString("ja-JP");
const pct = (x: number | null, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);

function Tile({ label, value, sub, hero }: { label: string; value: string; sub?: string; hero?: boolean }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 font-semibold text-slate-900 ${hero ? "text-5xl" : "text-2xl"}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

function Card({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-sm font-bold text-slate-800">{title}</h2>
      {desc && <p className="mt-0.5 text-xs text-slate-500">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** 表に出す区分の上限（区分が多い次元で、画面が重くならないように。並びは各次元の既定順＝アポの多い順など） */
const TABLE_MAX = 30;

function SegmentTable({ rows: all }: { rows: SegmentRow[] }) {
  const rows = all.slice(0, TABLE_MAX);
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-xs font-bold text-slate-500 hover:text-slate-700">表で見る</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2 font-medium">区分</th>
              <th className="py-1 pr-2 text-right font-medium">接触数</th>
              <th className="py-1 pr-2 text-right font-medium">接触社数</th>
              <th className="py-1 pr-2 text-right font-medium">返信</th>
              <th className="py-1 pr-2 text-right font-medium">アポ</th>
              <th className="py-1 pr-2 text-right font-medium">返信率</th>
              <th className="py-1 text-right font-medium">アポ率</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-slate-100">
                <td className="py-1 pr-2 text-slate-700">{r.label}</td>
                <td className="py-1 pr-2 text-right">{fmt(r.sends)}</td>
                <td className="py-1 pr-2 text-right">{fmt(r.leads)}</td>
                <td className="py-1 pr-2 text-right">{fmt(r.replies)}</td>
                <td className="py-1 pr-2 text-right">{fmt(r.appointments)}</td>
                <td className="py-1 pr-2 text-right">{r.leads ? pct(r.replyRate) : "—"}</td>
                <td className="py-1 text-right">{r.leads ? pct(r.apptRate) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {all.length > rows.length && <p className="mt-1 text-[11px] text-slate-400">上位 {rows.length} 区分を表示（全 {all.length} 区分）</p>}
      </div>
    </details>
  );
}

const DIMS: { dim: Dimension; note: string }[] = [
  { dim: "channel", note: "アポ・返信は直前の接触チャネルに帰属" },
  { dim: "step", note: "どのステップの後にアポになったか" },
  { dim: "type", note: "業種ごとのアポ率（接触社数あたり）" },
  { dim: "area", note: "都道府県ごと" },
  { dim: "rank", note: "調査ランク A/B/C" },
  { dim: "source", note: "リードの獲得元" },
  { dim: "importJob", note: "取込ジョブごと" },
  { dim: "weekday", note: "送信した曜日（メール・フォーム・LINE）" },
  { dim: "hour", note: "送信した時刻（JST）" },
];

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ biz?: string; period?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const businesses = analyticsBusinesses();
  const biz = businesses.some((b) => b.id === sp.biz) ? sp.biz! : "";
  const period = resolvePeriod({ kind: sp.period, from: sp.from, to: sp.to });
  const r = getAnalytics({ businessId: biz || null, period });
  const k = r.kpi;
  const paceRatio = k.paceTarget > 0 ? k.appointments / k.paceTarget : null;
  const now = new Date(); // 学習ヒントと送信時刻で同じ期間＝同じデータ（描画中は1回だけ読む）
  const hints = biz ? scoutFocusHints(biz, { now }) : null;
  const hours = biz ? bestSendHours(biz, { now }) : [];

  return (
    <div className="space-y-6">
      <PageHeader title="営業分析" desc="発掘から実施済みまでの流れと、どの切り口がアポにつながっているかを見ます。返信・アポは直前の接触（ラストタッチ）に帰属させています。">
        <Link href="/autopilot/experiments" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
          文面のA/Bテスト →
        </Link>
      </PageHeader>

      {/* フィルタ（1行） */}
      <form method="get" className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <label className="text-xs text-slate-500">
          事業
          <select name="biz" defaultValue={biz} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800">
            <option value="">全事業</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-500">
          期間
          <select name="period" defaultValue={sp.period === "30d" || sp.period === "custom" ? sp.period : "month"} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800">
            <option value="month">今月</option>
            <option value="30d">直近30日</option>
            <option value="custom">期間を指定</option>
          </select>
        </label>
        <label className="text-xs text-slate-500">
          開始日
          <input type="date" name="from" defaultValue={sp.from ?? ""} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800" />
        </label>
        <label className="text-xs text-slate-500">
          終了日
          <input type="date" name="to" defaultValue={sp.to ?? ""} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800" />
        </label>
        <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">表示</button>
        <span className="ml-auto text-xs text-slate-500">{r.period.label}（開始日・終了日は「期間を指定」のときだけ使います）</span>
      </form>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile hero label="アポ（期間内）" value={fmt(k.appointments)} sub={`月間目標 ${fmt(k.targetMonthly)} 件`} />
        <Tile
          label="目標ペース比"
          value={paceRatio == null ? "—" : `${Math.round(paceRatio * 100)}%`}
          sub={`期間末の目標累計 ${k.paceTarget.toFixed(1)} 件${k.projectedMonth != null ? `・今月の着地見込み ${fmt(k.projectedMonth)} 件` : ""}`}
        />
        <Tile label="1アポあたりの送信数" value={k.sendsPerAppointment == null ? "—" : String(k.sendsPerAppointment)} sub={`送信 ${fmt(k.sends)} 通（少ないほど効率的）`} />
        <Tile label="返信 → アポ" value={pct(k.replyToAppointment)} sub={`接触 → 返信 ${pct(k.contactToReply)}`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="ファネル" desc="期間内に起きた件数（括弧は前の段からの割合）。新規・調査済みは期間内に登録されたリード。">
          <FunnelChart stages={r.funnel.filter((x) => x.key !== "clicked" && x.key !== "ordered")} />
        </Card>
        {r.kpi.orders && (
          <Card
            title="注文ファネル"
            desc={`価格表・注文サイトがゴールの事業。接触 → 計測リンク（/go/）を開いたリード → 注文（Webhook・手入力）。注文金額 ${fmt(r.kpi.orders.amount)} 円・月間注文目標 ${fmt(r.kpi.orders.target)} 件。`}
          >
            <FunnelChart stages={r.funnel.filter((x) => x.key === "contacted" || x.key === "clicked" || x.key === "ordered")} />
          </Card>
        )}
        <Card title="アポの累計と目標ペース" desc="月間目標を日割りした累計と比べます（キャンセルを除く）。">
          <PaceChart points={r.series} />
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="架電の結果" desc="期間内の架電記録の内訳">
          <SegmentedBar parts={r.calls.map((c) => ({ label: c.label, value: c.count }))} />
          <details className="mt-3">
            <summary className="cursor-pointer text-xs font-bold text-slate-500 hover:text-slate-700">表で見る</summary>
            <table className="mt-2 w-full text-xs tabular-nums">
              <tbody>
                {r.calls.map((c) => (
                  <tr key={c.outcome} className="border-b border-slate-100">
                    <td className="py-1 text-slate-700">{c.label}</td>
                    <td className="py-1 text-right">{fmt(c.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </Card>
        <Card title="学習ループ（実績から）" desc="アポ率を平滑化し、接触20社以上の区分だけで判定。発掘エージェント（ジョージ）は業種・エリアのヒントを検索の半分で優先します。">
          {!biz ? (
            <p className="text-sm text-slate-500">事業を選ぶと、その事業で効いている業種・エリア・送信時刻が出ます。</p>
          ) : (
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">発掘で優先する業種</dt>
                <dd className="font-semibold text-slate-800">{hints?.industries.length ? hints.industries.join("、") : "まだ判定できるだけの実績がありません"}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">発掘で優先するエリア</dt>
                <dd className="font-semibold text-slate-800">{hints?.areas.length ? hints.areas.join("、") : "まだ判定できるだけの実績がありません"}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">アポにつながりやすい送信時刻</dt>
                <dd className="font-semibold text-slate-800">
                  {hours.length ? hours.map((h) => `${h.label}（${(h.smoothedRate * 100).toFixed(1)}%）`).join("、") : "まだ判定できるだけの実績がありません"}
                </dd>
              </div>
            </dl>
          )}
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        {DIMS.map(({ dim, note }) => {
          const rows = r.breakdowns[dim];
          const shown = rows.filter((x) => x.leads > 0).slice(0, 12);
          return (
            <Card key={dim} title={`${DIMENSION_LABEL[dim]}別 アポ率`} desc={note}>
              <RateBars
                rows={shown.map((x) => ({
                  label: x.label,
                  rate: x.apptRate,
                  extra: [
                    ["接触社数", fmt(x.leads)],
                    ["返信", `${fmt(x.replies)}（${pct(x.replyRate)}）`],
                    ["アポ", fmt(x.appointments)],
                  ],
                }))}
              />
              {rows.length > 0 && <SegmentTable rows={rows} />}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
