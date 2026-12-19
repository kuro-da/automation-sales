import Link from "next/link";
import { BizBadge, PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { BUSINESSES } from "@/lib/businesses";
import { SEQUENCE } from "@/lib/sequences";
import {
  APPT_METRIC_MIN,
  CONCLUDE_PROB,
  DEFAULT_MIN_SAMPLE,
  EXPERIMENT_PRESETS,
  WARMUP_PER_VARIANT,
  experimentStats,
  listExperiments,
  type Experiment,
} from "@/lib/auto/experiments";
import { autoConcludeAction, concludeExperimentAction, createExperimentAction, stopExperimentAction } from "../../auto-actions/experiment-actions";
import { RateBars } from "../../analytics/charts";

export const dynamic = "force-dynamic";

const STATUS: Record<Experiment["status"], { label: string; cls: string }> = {
  running: { label: "実行中", cls: "bg-sky-100 text-sky-800" },
  concluded: { label: "勝者確定", cls: "bg-emerald-100 text-emerald-800" },
  stopped: { label: "停止", cls: "bg-slate-100 text-slate-600" },
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const input = "mt-1 block w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800";

function ExperimentCard({ exp }: { exp: Experiment }) {
  const st = experimentStats(exp);
  const stepLabel = SEQUENCE.find((s) => s.key === exp.stepKey)?.label ?? "";
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <BizBadge id={exp.businessId} />
        <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${STATUS[exp.status].cls}`}>{STATUS[exp.status].label}</span>
        <h2 className="text-sm font-bold text-slate-800">{exp.name}</h2>
        <span className="text-xs text-slate-500">
          {exp.stepKey} {stepLabel}・最小サンプル {exp.minSample} 通/案・開始 {exp.createdAt.slice(0, 10)}
        </span>
      </div>
      <p className="mt-2 text-xs text-slate-600">
        比べる指標: <b>{st.metric === "appointment" ? "アポ率" : "返信率"}</b>
        {st.metric === "reply" ? `（アポが合計${APPT_METRIC_MIN}件に届くまでは返信率で代用）` : ""}・{exp.status === "running" ? st.reason : exp.note}
        {exp.winner && <span className="ml-1 font-bold text-emerald-700">勝者: 案{exp.winner}（以後この書き方が既定）</span>}
      </p>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 pr-2 font-medium">案</th>
              <th className="py-1 pr-2 font-medium">書き方</th>
              <th className="py-1 pr-2 text-right font-medium">割当</th>
              <th className="py-1 pr-2 text-right font-medium">送信</th>
              <th className="py-1 pr-2 text-right font-medium">返信</th>
              <th className="py-1 pr-2 text-right font-medium">アポ</th>
              <th className="py-1 pr-2 text-right font-medium">返信率</th>
              <th className="py-1 text-right font-medium">アポ率</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {exp.variants.map((v) => {
              const s = st.variants.find((x) => x.key === v.key)!;
              return (
                <tr key={v.key} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 font-bold text-slate-800">{v.key}</td>
                  <td className="py-1.5 pr-2 text-slate-700">
                    <div className="font-semibold">{v.label}</div>
                    <div className="text-[11px] text-slate-500">{v.directive}</div>
                    {v.subjectTemplate && <div className="text-[11px] text-slate-500">件名テンプレ: {v.subjectTemplate}</div>}
                  </td>
                  <td className="py-1.5 pr-2 text-right">{s.assigned}</td>
                  <td className="py-1.5 pr-2 text-right">{s.sent}</td>
                  <td className="py-1.5 pr-2 text-right">{s.replies}</td>
                  <td className="py-1.5 pr-2 text-right">{s.appointments}</td>
                  <td className="py-1.5 pr-2 text-right">{s.sent ? pct(s.replyRate) : "—"}</td>
                  <td className="py-1.5 text-right">{s.sent ? pct(s.apptRate) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4">
        <div className="mb-1 text-xs font-bold text-slate-600">最良である確率（{st.metric === "appointment" ? "アポ率" : "返信率"}の Beta 事後分布）</div>
        <RateBars
          max={1}
          rows={st.variants.map((v) => ({
            label: `案${v.key} ${v.label}`,
            rate: v.pBest,
            extra: [
              ["送信", String(v.sent)],
              [st.metric === "appointment" ? "アポ" : "返信", String(st.metric === "appointment" ? v.appointments : v.replies)],
            ],
          }))}
        />
      </div>

      {exp.status === "running" && (
        <div className="mt-4 flex flex-wrap gap-2">
          <form action={concludeExperimentAction} className="flex items-center gap-2">
            <input type="hidden" name="id" value={exp.id} />
            <select name="winner" defaultValue={st.leader ?? ""} className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs">
              {exp.variants.map((v) => (
                <option key={v.key} value={v.key}>
                  案{v.key}
                </option>
              ))}
            </select>
            <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500">この案で確定</button>
          </form>
          <form action={stopExperimentAction}>
            <input type="hidden" name="id" value={exp.id} />
            <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">停止（勝者なし）</button>
          </form>
        </div>
      )}
    </section>
  );
}

export default async function ExperimentsPage({ searchParams }: { searchParams: Promise<{ biz?: string; msg?: string; ok?: string }> }) {
  const { biz, msg, ok } = await searchParams;
  const active = BUSINESSES.filter((b) => !b.draft);
  const bizId = active.some((b) => b.id === biz) ? biz! : "";
  const all = listExperiments({ businessId: bizId || undefined });
  const running = all.filter((e) => e.status === "running");
  const past = all.filter((e) => e.status !== "running");
  const steps = SEQUENCE.filter((s) => s.channel === "primary");

  return (
    <div className="space-y-6">
      <PageHeader
        title="文面のA/Bテスト"
        desc={`事業×ステップごとに書き方を2〜3案で比べます。割当は配信1件ごとに決まり、データが溜まると成果の良い案に多く配分します（Thompson サンプリング）。合計が「案の数×最小サンプル」に達し、ある案が最良である確率が${CONCLUDE_PROB * 100}%以上になると自動で勝者を確定し、以後の既定の書き方にします。`}
      >
        <div className="flex gap-2">
          <Link href="/analytics" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
            営業分析
          </Link>
          <Link href="/autopilot" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
            ← オートパイロットへ
          </Link>
        </div>
      </PageHeader>

      <Flash msg={msg} ok={ok !== "0"} />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/autopilot/experiments" className={`rounded-full px-3 py-1 ${!bizId ? "bg-slate-900 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}>
          全事業
        </Link>
        {active.map((b) => (
          <Link
            key={b.id}
            href={`/autopilot/experiments?biz=${b.id}`}
            className={`rounded-full px-3 py-1 ${bizId === b.id ? "bg-slate-900 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}
          >
            {b.name}
          </Link>
        ))}
        <form action={autoConcludeAction} className="ml-auto">
          <input type="hidden" name="businessId" value={bizId} />
          <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">自動判定を今すぐ実行</button>
        </form>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-bold text-slate-800">新しい実験</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          同じ事業×ステップで実行できる実験は1つだけです。最初の各案{WARMUP_PER_VARIANT}通までは均等に割り当てます。件名テンプレは APIキーが無いときもそのまま使われます（差し込み: {"{会社名} {業種} {エリア} {事業名} {フック商材}"}）。
        </p>
        <form action={createExperimentAction} className="mt-4 space-y-4">
          <div className="grid gap-3 md:grid-cols-4">
            <label className="text-xs text-slate-500">
              事業
              <select name="businessId" defaultValue={bizId || active[0]?.id} className={input}>
                {active.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-slate-500">
              ステップ
              <select name="stepKey" defaultValue="A1" className={input}>
                {steps.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.key} {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-slate-500">
              最小サンプル（通/案）
              <input type="number" name="minSample" min={10} defaultValue={DEFAULT_MIN_SAMPLE} className={input} />
            </label>
            <label className="text-xs text-slate-500">
              実験名（任意）
              <input name="name" placeholder="例: 件名 質問型 vs メリット型" className={input} />
            </label>
          </div>
          <label className="block text-xs text-slate-500">
            ひな形から作る
            <select name="preset" defaultValue={EXPERIMENT_PRESETS[0].id} className={input}>
              {EXPERIMENT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="">自由に入力する（下の案A〜C を使う）</option>
            </select>
          </label>
          <details className="rounded-xl border border-slate-200 p-3">
            <summary className="cursor-pointer text-xs font-bold text-slate-600">自由入力の案（「自由に入力する」を選んだときに使います。案Cは空欄なら2案で実施）</summary>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {["A", "B", "C"].map((k) => (
                <div key={k} className="space-y-2 rounded-lg bg-slate-50 p-3">
                  <div className="text-xs font-bold text-slate-700">案{k}</div>
                  <input name={`v${k}.label`} placeholder="名前（例: 件名 質問型）" className={input} />
                  <textarea name={`v${k}.directive`} rows={3} placeholder="ライターへの書き方の指示" className={input} />
                  <input name={`v${k}.subject`} placeholder="件名テンプレ（任意）" className={input} />
                </div>
              ))}
            </div>
          </details>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">実験を開始</button>
        </form>
      </section>

      <div className="space-y-4">
        <h2 className="text-sm font-bold text-slate-800">実行中（{running.length}）</h2>
        {running.length ? running.map((e) => <ExperimentCard key={e.id} exp={e} />) : <p className="text-sm text-slate-500">実行中の実験はありません。</p>}
      </div>
      {past.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-sm font-bold text-slate-800">終了した実験（{past.length}）</h2>
          {past.map((e) => (
            <ExperimentCard key={e.id} exp={e} />
          ))}
        </div>
      )}
    </div>
  );
}
