import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { STAFF, type Staff } from "@/lib/staff";
import { partyPortrait } from "@/lib/partyArt";
import { CAST } from "@/lib/cast";
import { BOSS } from "@/lib/boss";
import { getMailConfig } from "@/lib/mailer";
import { planAll, type Pace, type PaceStatus } from "@/lib/auto/pacing";
import { cycleStatus } from "@/lib/auto/orchestrator";
import { businessName, getSettings, GOAL_LABEL, listAgentRuns, monthStartJst, type AgentName, type AgentRun } from "@/lib/auto/store";
import { countClicksByBusiness } from "@/lib/auto/orders";
import { runCycleAction } from "../auto-actions/autopilot-actions";
import { readiness, type CheckLevel } from "@/lib/auto/readiness";

export const dynamic = "force-dynamic";

const STATUS: Record<PaceStatus, { label: string; chip: string; bar: string }> = {
  "on-track": { label: "順調", chip: "bg-emerald-100 text-emerald-800", bar: "bg-emerald-500" },
  "at-risk": { label: "要注意", chip: "bg-amber-100 text-amber-800", bar: "bg-amber-500" },
  behind: { label: "遅れ", chip: "bg-rose-100 text-rose-800", bar: "bg-rose-500" },
};

/** AI社員 ↔ 実行ログのエージェント名 */
const STAFF_AGENTS: Record<Staff["id"], { agents: AgentName[]; job: string }> = {
  scout: { agents: ["scout"], job: "新規候補の発掘" },
  analyzer: { agents: ["analyzer"], job: "実在・連絡先の裏取り" },
  planner: { agents: ["inbox"], job: "返信の仕分けと次の一手" },
  writer: { agents: ["writer"], job: "ドラフト生成・個別化" },
  manager: { agents: ["manager"], job: "目標からの逆算・日次計画" },
  reviewer: { agents: ["reviewer", "sender", "form", "line"], job: "送信前チェック・送信" },
};

const AGENT_LABEL: Record<AgentName, string> = {
  manager: "計画",
  scout: "発掘",
  analyzer: "調査",
  form: "フォーム送信",
  line: "LINE送信",
  writer: "文面",
  reviewer: "確認",
  sender: "送信",
  inbox: "受信",
  cycle: "サイクル",
};

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const r1 = (v: number) => Math.round(v * 10) / 10;

function Bar({ value, target, projected, color }: { value: number; target: number; projected: number; color: string }) {
  const max = Math.max(target, projected, value, 1);
  return (
    <div className="relative h-3 overflow-hidden rounded-full bg-slate-100">
      <div className="absolute inset-y-0 left-0 rounded-full bg-slate-300/70" style={{ width: `${Math.min(100, (projected / max) * 100)}%` }} />
      <div className={`absolute inset-y-0 left-0 rounded-full ${color}`} style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      {target > 0 && <div className="absolute inset-y-0 w-0.5 bg-slate-900" style={{ left: `${Math.min(99.5, (target / max) * 100)}%` }} title="目標" />}
    </div>
  );
}

function BusinessCard({ p, running, clicks }: { p: Pace; running: boolean; clicks?: { order: number; price: number; leads: number } }) {
  const unit = p.goal === "order" ? p.conversionLabel || "注文" : p.goal === "both" ? "成果" : p.goal === "reservation" ? "予約" : "アポ";
  const st = STATUS[p.status];
  return (
    <section className={`overflow-hidden rounded-2xl border bg-white shadow-sm ${p.enabled ? "border-slate-200" : "border-dashed border-slate-300 opacity-70"}`}>
      <div className="h-1.5" style={{ backgroundColor: p.hex }} />
      <div className="space-y-3 p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-slate-900">
              {p.name}
              <span className={`ml-2 rounded px-1.5 py-0.5 align-middle text-[10px] font-bold ${p.orders ? "bg-orange-100 text-orange-800" : "bg-slate-100 text-slate-600"}`}>
                ゴール: {GOAL_LABEL[p.goal]}
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">{p.enabled ? `初回接触: ${p.primaryChannel === "email" ? "メール（自動送信可）" : "LINE（人が送信）"}` : "オートパイロット対象外"}</p>
          </div>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${st.chip}`}>{st.label}</span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-3xl font-black text-slate-900">{p.actual}</span>
          <span className="text-sm text-slate-500">/ {p.target} 件{p.goal !== "appointment" ? `（${unit}）` : ""}</span>
          <span className="ml-auto text-xs text-slate-500">月末見込み <b className="text-slate-800">{p.projected}</b> 件</span>
        </div>
        <Bar value={p.actual} target={p.target} projected={p.projected} color={st.bar} />
        <p className="text-[11px] text-slate-500">
          残り {p.remaining} 件 ÷ 残り営業日 {p.bizDaysLeft} 日 = 1日 <b>{r1(p.perDayNeeded)}</b> 件の{unit}が必要
        </p>
        {p.orders && (
          <div className="rounded-xl bg-orange-50 px-3 py-2 text-[11px] text-orange-900">
            <b>注文</b>（今月）: 価格表を開いた {clicks?.price ?? 0}回・注文サイトを開いた {clicks?.order ?? 0}回 → {p.conversionLabel || "注文"} <b>{p.orders.actual}</b> / {p.orders.target} 件
            {p.goal === "both" && <span className="ml-1">・アポ {p.appointments.actual} / {p.appointments.target} 件</span>}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            ["新規候補", p.daily.newLeads, "AI"],
            ["初回配信", p.daily.firstTouches, p.primaryChannel === "email" ? "AI" : "人"],
            ["架電", p.daily.calls, "人"],
          ].map(([label, v, who]) => (
            <div key={label as string} className="rounded-xl bg-slate-50 px-2 py-2">
              <div className="text-xl font-black text-slate-900">{v}</div>
              <div className="text-[11px] text-slate-500">
                {label}/日 <span className={who === "AI" ? "text-brand-600" : "text-amber-600"}>（{who}）</span>
              </div>
            </div>
          ))}
        </div>
        <details className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 text-xs text-slate-600">
          <summary className="cursor-pointer font-semibold text-slate-700">なぜこの件数か</summary>
          <ul className="mt-2 list-disc space-y-1 pl-4 leading-relaxed">
            {p.why.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
          <table className="mt-3 w-full text-[11px]">
            <thead className="text-slate-400">
              <tr>
                <th className="text-left font-medium">転換率</th>
                <th className="text-right font-medium">実績(60日)</th>
                <th className="text-right font-medium">事前値</th>
                <th className="text-right font-medium">採用</th>
              </tr>
            </thead>
            <tbody>
              {Object.values(p.rates).map((r) => (
                <tr key={r.key} className="border-t border-slate-100">
                  <td className="py-1">{r.label}</td>
                  <td className="text-right">{r.trials > 0 ? `${r.successes}/${r.trials}` : "—"}</td>
                  <td className="text-right">{pct(r.prior)}</td>
                  <td className="text-right font-bold text-slate-800">{pct(r.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
        {p.enabled && (
          <form action={runCycleAction}>
            <input type="hidden" name="businessId" value={p.businessId} />
            <button disabled={running} className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              この事業だけ1サイクル実行
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

function StaffCard({ s, runs }: { s: Staff; runs: AgentRun[] }) {
  const map = STAFF_AGENTS[s.id];
  const last = runs.find((r) => map.agents.includes(r.agent));
  // 新規開拓は天下開拓陣のキャストが担う（旧マスコットは使わない）
  const name = CAST.war?.[s.id]?.name ?? s.name;
  return (
    <div className="flex gap-3 rounded-2xl border border-amber-400/40 bg-slate-950 p-3 text-amber-50 shadow-sm">
      <img src={partyPortrait("war", s.id) ?? `/staff/${s.id}-portrait.png`} alt={name} className="h-16 w-16 shrink-0 rounded-xl border border-amber-300/60 bg-slate-900 object-cover object-top" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="font-serif font-bold text-amber-100">{name}</span>
          <span className="truncate text-[11px] text-amber-200/60">{map.job}</span>
        </div>
        {last ? (
          <>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-amber-100/60">
              <span className={`h-2 w-2 rounded-full ${!last.finishedAt ? "animate-pulse bg-sky-500" : last.ok ? "bg-emerald-500" : "bg-rose-500"}`} />
              {fmt(last.startedAt)}・{AGENT_LABEL[last.agent]}
              {last.businessId && `・${businessName(last.businessId)}`}
            </div>
            <p className="mt-1 line-clamp-2 text-xs text-amber-50/90">{last.finishedAt ? last.summary : "実行中…"}</p>
          </>
        ) : (
          <p className="mt-1 text-xs text-amber-100/50">まだ実行していません</p>
        )}
      </div>
    </div>
  );
}

export default async function AutopilotPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string }> }) {
  const { msg, ok } = await searchParams;
  const settings = getSettings();
  const { businesses, group } = planAll();
  const clicksByBiz = countClicksByBusiness(monthStartJst());
  const port = Number(process.env.CORE_PORT || 8780);
  const map = process.env.CORE_UI === "internal" && Number.isInteger(port) && port >= 1 && port <= 65535
    ? "http://127.0.0.1:" + port
    : null;
  const status = cycleStatus();
  const runs = listAgentRuns({ limit: 300 });
  const mail = getMailConfig();
  const gst = STATUS[group.status];
  const active = businesses.filter((b) => b.enabled);
  const sum = (k: keyof Pace["daily"]) => active.reduce((a, p) => a + p.daily[k], 0);

  return (
    <div className="space-y-6">
      {map && (
        <a href={map + "/#atlas"} className="flex min-h-28 items-center justify-between rounded-2xl border border-amber-400/60 bg-slate-950 px-5 text-amber-100 shadow-sm focus-visible:outline-2 focus-visible:outline-amber-500"
           style={{ backgroundImage: "linear-gradient(90deg,#0b142bf2,#0b142b88), url(" + map + "/assets/world.webp)", backgroundPosition: "center 70%", backgroundSize: "cover" }}>
          <span>
            <span className="block text-xs tracking-widest">MEDIA BRAIN　 /　 新規開拓</span>
            <span className="mt-1 block font-serif text-xl font-bold">七福神の宝船</span>
            <span className="mt-1 block text-sm">← 世界地図へ戻る</span>
          </span>
          <span aria-hidden="true" className="h-28 w-28 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: "url(" + map + "/assets/ship.webp)" }} />
        </a>
      )}
      <PageHeader title="オートパイロット" desc="各事業の月間アポ目標から毎日の必要件数を逆算し、AI社員が発掘 → 調査 → 文面 → 確認 → 送信 → 受信仕分けまでを1日1回まとめて実行します。">
        <div className="flex flex-wrap gap-2">
          <Link href="/autopilot/settings" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">
            設定
          </Link>
          <form action={runCycleAction}>
            <input type="hidden" name="dryRun" value="1" />
            <button disabled={status.running} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              計画だけ更新
            </button>
          </form>
          <form action={runCycleAction}>
            <button disabled={status.running} className="rounded-lg border border-amber-200 bg-gradient-to-b from-amber-100 to-amber-400 px-5 py-2 text-sm font-bold text-slate-950 shadow hover:from-amber-50 hover:to-amber-300 disabled:opacity-50">
              {status.running ? "実行中…" : "今すぐ1サイクル実行"}
            </button>
          </form>
        </div>
      </PageHeader>

      <Flash msg={msg} ok={ok !== "0"} />

      <Readiness />

      <nav className="flex flex-wrap gap-2 text-xs font-bold">
        {[
          ["/guide", "使い方ガイド"],
          ["/autopilot/settings", "目標・自動化の設定"],
          ["/autopilot/booking", "予約ページの受付枠"],
          ["/autopilot/mailboxes", "送信元メールボックス"],
          ["/forms", "フォーム送信"],
          ["/autopilot/line", "LINE連携"],
          ["/calls/session", "架電セッション"],
          ["/setup", "本番設定"],
          ["/analytics", "営業分析"],
          ["/autopilot/experiments", "A/Bテスト"],
          ["/leads/import", "リスト一括取り込み"],
          ["/orders", "注文"],
          ["/autopilot/integrations-out", "外部連携（カレンダー・通知）"],
          ["/autopilot/suite", "営業スイート連携"],
          ["/autopilot/reminders", "リマインド"],
          ["/reports/weekly", "週次レポート"],
          ["/calls", "架電リスト"],
          ["/inbox", "受信箱"],
          ["/appointments", "アポ一覧"],
        ].map(([href, label]) => (
          <Link key={href} href={href} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-slate-700 hover:border-brand-400 hover:text-brand-700">
            {label}
          </Link>
        ))}
      </nav>

      <div className="flex flex-wrap gap-2 text-xs">
        <span className={`rounded-full px-3 py-1 font-bold ${settings.autopilot ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
          自動実行 {settings.autopilot ? `ON（毎日 ${settings.runHour}:00 以降）` : "OFF"}
        </span>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-600">最終の定時実行: {status.lastScheduledRun ?? "—"}</span>
        <span className={`rounded-full px-3 py-1 ${settings.autoApprove ? "bg-sky-100 text-sky-800" : "bg-slate-100 text-slate-600"}`}>自動承認 {settings.autoApprove ? "ON" : "OFF"}</span>
        <span className={`rounded-full px-3 py-1 ${settings.autoSend ? "bg-sky-100 text-sky-800" : "bg-slate-100 text-slate-600"}`}>自動送信 {settings.autoSend ? "ON" : "OFF"}</span>
        <span className={`rounded-full px-3 py-1 font-bold ${mail.mode === "live" ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-600"}`}>
          MAIL_MODE={mail.mode}・1日上限 {mail.dailyLimit} 通
        </span>
        {status.running && <span className="animate-pulse rounded-full bg-sky-100 px-3 py-1 font-bold text-sky-800">サイクル実行中（{fmt(status.since)} 開始）</span>}
      </div>

      {/* グループ全体 */}
      <section className="relative overflow-hidden rounded-3xl border border-amber-400/50 bg-gradient-to-br from-[#0b142b] via-slate-950 to-[#2a1606] p-6 text-white shadow-xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-widest text-amber-300">MEDIA BRAIN GROUP　/　七福神の宝船</p>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-sm text-slate-300">今月のアポ</span>
              <span className="text-5xl font-black">{group.actual}</span>
              <span className="text-lg text-slate-300">/ {group.target}</span>
              <span className={`ml-2 rounded-full px-2.5 py-0.5 text-xs font-bold ${gst.chip}`}>{gst.label}</span>
            </div>
            <p className="mt-1 text-sm text-slate-300">
              今のペースの月末見込み <b className="text-white">{group.projected}</b> 件・残り営業日 {businesses[0]?.bizDaysLeft ?? 0} 日
              {group.orders != null && businesses.some((b) => b.orders) && (
                <>
                  ・今月の注文 <b className="text-white">{group.orders}</b> 件
                </>
              )}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            {[
              ["新規候補/日", sum("newLeads")],
              ["初回配信/日", sum("firstTouches")],
              ["架電/日", sum("calls")],
            ].map(([l, v]) => (
              <div key={l as string} className="rounded-xl border border-amber-300/30 bg-white/5 px-4 py-2">
                <div className="text-2xl font-black">{v}</div>
                <div className="text-[11px] text-slate-300">{l}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-4 h-3 overflow-hidden rounded-full bg-white/10">
          <div className={`h-full rounded-full ${gst.bar}`} style={{ width: `${Math.min(100, (group.actual / Math.max(1, group.target)) * 100)}%` }} />
        </div>
      </section>

      {/* 事業ごと */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {businesses.map((p) => (
          <BusinessCard key={p.businessId} p={p} running={status.running} clicks={clicksByBiz[p.businessId]} />
        ))}
      </div>

      {/* AI社員 */}
      <section>
        <div className="mb-3 flex items-center gap-3 rounded-2xl border border-amber-400/50 bg-slate-950 p-3 text-amber-50">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={BOSS.image} alt={BOSS.name} className="h-14 w-14 rounded-full border-2 border-amber-400 object-cover object-top" />
          <div>
            <p className="text-[11px] font-bold tracking-widest text-amber-300">{BOSS.title}　{BOSS.name}　が率いる 天下開拓陣</p>
            <h2 className="font-serif text-base font-bold text-amber-100">AI社員の稼働状況</h2>
            <p className="text-[11px] text-amber-100/60">{BOSS.tagline}</p>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {STAFF.map((s) => (
            <StaffCard key={s.id} s={s} runs={runs} />
          ))}
        </div>
      </section>

      {/* 人が担うこと */}
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
        <h2 className="mb-2 font-bold">まだ人の手が必要なこと（正直な現状）</h2>
        <ul className="list-disc space-y-1 pl-5 leading-relaxed">
          <li>
            <b>架電は人が行います。</b>AIは架電リストと台本メモを用意するだけです。上の「架電/日」は人が担う件数です（<Link href="/calls" className="underline">架電リスト</Link>で結果を記録するとアポに反映）。
          </li>
          <li>
            <b>LINE は自動送信しません。</b>LINE が初回接触の事業（{businesses.filter((b) => b.primaryChannel === "line").map((b) => b.name).join("・") || "なし"}）は、配信キューのドラフトを人が送ってください。
          </li>
          <li>
            <b>メールの実送信は MAIL_MODE 次第です。</b>現在は <code className="rounded bg-white/70 px-1">MAIL_MODE={mail.mode}</code>
            {mail.mode === "live" ? "（リード宛に実際に届きます）" : mail.mode === "test" ? "（テスト宛先にだけ届きます）" : "（送らず記録のみ）"}。自動送信は設定でONにした場合だけ、1日 {mail.dailyLimit} 通までです。
          </li>
          <li>返信からのアポ確定・日程調整は<Link href="/inbox" className="underline">受信</Link>と<Link href="/appointments" className="underline">アポ</Link>で人が最終確認してください。</li>
        </ul>
      </section>

      {/* 実行ログ */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold text-slate-800">実行ログ（直近40件）</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-slate-400">まだ実行記録がありません。「今すぐ1サイクル実行」で始められます。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">開始</th>
                  <th className="py-2 pr-3 font-medium">工程</th>
                  <th className="py-2 pr-3 font-medium">事業</th>
                  <th className="py-2 pr-3 text-right font-medium">件数</th>
                  <th className="py-2 font-medium">結果</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 40).map((r) => (
                  <tr key={r.id} className={`border-t border-slate-100 ${r.agent === "cycle" ? "bg-slate-50 font-semibold" : ""}`}>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-slate-500">{fmt(r.startedAt)}</td>
                    <td className="whitespace-nowrap py-2 pr-3">{AGENT_LABEL[r.agent] ?? r.agent}</td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-slate-500">{r.businessId ? businessName(r.businessId) : "全体"}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.count}</td>
                    <td className="py-2 text-xs">
                      <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${!r.finishedAt ? "bg-sky-500" : r.ok ? "bg-emerald-500" : "bg-rose-500"}`} />
                      {r.finishedAt ? r.summary : "実行中…"}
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

const LEVEL: Record<CheckLevel, { mark: string; cls: string }> = {
  ok: { mark: "✓", cls: "bg-emerald-100 text-emerald-700" },
  warn: { mark: "!", cls: "bg-amber-100 text-amber-700" },
  todo: { mark: "×", cls: "bg-rose-100 text-rose-700" },
};

/** 本番稼働チェック: 実際にアポを取るまでに足りない設定 */
function Readiness() {
  const r = readiness();
  return (
    <details open={!r.ready} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <summary className="cursor-pointer text-sm font-bold text-slate-800">
        本番稼働チェック{" "}
        <span className={`ml-2 rounded-full px-2.5 py-0.5 text-xs ${r.ready ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
          {r.ready ? "必須設定は完了" : `必須の未設定 ${r.todo}件`}
        </span>
      </summary>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {r.checks.map((c) => (
          <li key={c.key} className="flex gap-3 rounded-xl border border-slate-100 p-3">
            <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-black ${LEVEL[c.level].cls}`}>{LEVEL[c.level].mark}</span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-800">
                {c.href ? (
                  <Link href={c.href} className="hover:underline">
                    {c.label}
                  </Link>
                ) : (
                  c.label
                )}
              </span>
              <span className="block break-words text-xs text-slate-500">{c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
