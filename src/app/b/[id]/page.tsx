import { AgriSales } from "@/components/AgriSales";
import { partyBackdrop } from "@/lib/partyArt";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getWorld } from "@/lib/worlds";
import { countLeads, countOutbox, getWorldStats, listWorldArtVersions, leadBreakdown, listActiveDeals, listBusinessActivities, listLeads } from "@/lib/crm";
import { buildMeeting } from "@/lib/meeting";
import { buildTeam } from "@/lib/team";
import { Flash } from "@/components/Flash";
import { OfficeFloor } from "@/components/OfficeFloor";
import { WorldParty } from "@/components/WorldParty";
import { StageBadge, STATUS_LABEL } from "@/components/badges";
import { importTokotonAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function WorldOfficePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string }> }) {
  const { id } = await params;
  const { msg } = await searchParams;
  const b = getWorld(id);
  if (!b) notFound();
  const t = b.theme;
  const s = getWorldStats(id);
  // 性能: 件数は SQL で数え、リードは表示に使う分だけ読む（全リード・全配信を読み込まない）
  const lb = leadBreakdown({ businessId: id });
  const acts = listBusinessActivities(id, 7);

  const a = lb.A;
  const bb = lb.B;
  const c = lb.C;
  const stalledB = countLeads({ businessId: id, stage: "B", stageEnteredBefore: new Date(Date.now() - 14 * 86_400_000).toISOString() });
  const script = buildMeeting(b, s, { a, b: bb, c, stalledB });

  const team = buildTeam(b, script.working, script.meeting);
  const leadCount = lb.total;
  const dealCount = lb.deals;
  const proposals = countOutbox({ businessId: id });
  const rankA = lb.rankA;
  const leadNames = listLeads({ businessId: id, limit: 30 }).map((l) => l.company); // セリフ用（新しい順に30件で十分）
  const pct = Math.round(25 * (Math.min(leadCount / 50, 1) + Math.min(dealCount / 10, 1) + Math.min(proposals / 5, 1) + Math.min(s.won / 3, 1)));
  const goals = [
    { label: "新規リード 50件", done: leadCount >= 50 },
    { label: "商談化 10件", done: dealCount >= 10 },
    { label: "配信原稿 5件", done: proposals >= 5 },
    { label: "受注 3件", done: s.won >= 3 },
  ];
  const active = listActiveDeals(id, 6);
  const art = listWorldArtVersions();

  return (
    <div className="space-y-5">
      <Flash msg={msg} />

      <OfficeFloor
        worldId={id}
        members={team}
        leadNames={leadNames}
        goals={goals}
        agenda={script.agenda}
        hud={{ rank: s.rank, level: s.level, xp: s.xp, xpNext: s.level * 40, progress: s.levelProgress, streak: s.streak, power: s.xp * 20 + s.level * 100 }}
        quest={{ name: "有望リードを増やす", prospect: [rankA, 20], deal: [dealCount, 3] }}
        logo={{ title: b.id === "meat" ? "とことん871 AI営業オフィス" : `${t.title} AI営業オフィス`, sub: t.world }}
        accent={t.accent}
        accent2={t.accent2}
      />

      <details className="party-view"><summary>仲間の集合絵を見る　＋</summary>
      {id === "agri" ? (
        <img className="block h-auto w-full rounded-2xl" src={partyBackdrop(id, art[id])} alt={t.title} />
      ) : (
        <WorldParty t={t} members={team} label={t.title} artUrl={partyBackdrop(id, art[id])} />
      )}
      </details>

      {id === "agri" && <AgriSales />}
      {id === "agri" && (
        <details className="rounded-2xl bg-gradient-to-r from-blue-950 to-sky-800 text-white">
          <summary className="cursor-pointer px-5 py-4 font-bold">
            <span className="mr-3 text-amber-200">アグリの冒険</span>アグリエールの6人を見る
          </summary>
          <figure className="mx-auto max-w-xl px-4 pb-5">
            <img className="w-full rounded-xl" src="/party/agri_poster.webp" loading="lazy"
              alt="農産物を手にしたアグリエールの6人。紫の衣装の出荷担当が中央に立つ集合ポスター" />
            <figcaption className="mt-3 text-center text-sm">{b.offering}</figcaption>
          </figure>
        </details>
      )}

      <nav aria-label="営業の進捗" className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-950 p-3 text-white sm:grid-cols-5">
        {([
          ["新規開拓", "候補を探す", `/prospects?biz=${id}`],
          ["リード", leadCount, `/leads?biz=${id}`],
          ["定期フォロー", bb, `/leads?biz=${id}&stage=B`],
          ["承認待ち", s.drafts, `/outbox?biz=${id}&s=draft`],
          ["担当キャラ", team.length, `/b/${id}/characters`],
        ] as const).map(([label, value, href]) => (
          <Link key={href} href={href} className="rounded-xl bg-white/10 px-4 py-3 hover:bg-white/20">
            <span className="block text-xs text-slate-200">{label} ›</span>
            <strong className="text-2xl text-amber-200">{value}</strong>
          </Link>
        ))}
      </nav>

      {(id === "food" || id === "meat") && <Link className="block rounded-xl bg-slate-900 p-4 font-bold text-amber-200" href={`/ads?brand=${id}`}>{id === "food" ? "千与の予約件数・人数と広告費" : "とことんの販売点数・売上と広告費"} →</Link>}

      <Link href={`/deals?biz=${id}`} className="block rounded-xl bg-slate-950 px-5 py-3 text-sm font-bold text-amber-200">{b.short}の商談ボード　期限・見積・受注を確認 →</Link>


      {id === "meat" && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white p-4 text-sm">
          <span className="text-slate-600">既存の「とことん871 AI営業オフィス」から候補16件を取り込めます（公式確認前として登録）。</span>
          <form action={importTokotonAction}>
            <button className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700">候補を取り込む</button>
          </form>
          <a href="/tokoton871-office.html" target="_blank" rel="noreferrer" className="text-xs font-bold text-brand-600 hover:underline">3Dバーチャルオフィス（元のHTML）を開く ↗</a>
        </div>
      )}

      {/* 目標の進捗 / 進行中の案件 / お知らせ */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="目標の進捗">
          <div className="flex items-center gap-5">
            <div className="grid h-24 w-24 shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(${t.accent} ${pct}%, #e2e8f0 0)` }}>
              <div className="grid h-[76px] w-[76px] place-items-center rounded-full bg-white text-xl font-black text-slate-900">{pct}%</div>
            </div>
            <dl className="flex-1 space-y-1.5 text-sm">
              {[
                ["新規リード", `${leadCount} / 50`],
                ["商談化", `${dealCount} / 10`],
                ["配信原稿", `${Math.min(proposals, 5)} / 5`],
                ["受注", `${s.won} / 3`],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between border-b border-dashed border-slate-100">
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="font-black text-slate-900">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Card>
        <Card title="進行中の案件">
          {active.length === 0 ? (
            <p className="text-sm text-slate-400">進行中の案件はまだありません。</p>
          ) : (
            <ul className="space-y-2">
              {active.map((l) => (
                <li key={l.id}>
                  <Link href={`/leads/${l.id}`} className="flex items-center gap-2 rounded-lg p-1.5 text-sm hover:bg-slate-50">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold text-slate-900">{l.company}</span>
                      <span className="block truncate text-xs text-slate-500">{l.notes || STATUS_LABEL[l.status]}</span>
                    </span>
                    <StageBadge stage={l.stage} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="お知らせ">
          {acts.length === 0 ? (
            <p className="text-sm text-slate-400">まだ活動はありません。</p>
          ) : (
            <ul className="space-y-2">
              {acts.map((x) => (
                <li key={x.id} className="text-sm">
                  <div className="font-bold text-slate-800">{x.company}</div>
                  <div className="text-xs text-slate-500">{x.text}・{x.createdAt.slice(0, 10)}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      {/* AI社員名簿 */}
      <section>
        <div className="mb-3">
          <div className="text-[10px] font-black tracking-widest text-slate-400">AI ROSTER</div>
          <div className="flex items-center gap-3"><h2 className="text-sm font-bold text-slate-800">AI社員名簿</h2><Link href={`/b/${id}/characters`} className="rounded-full border border-slate-300 px-3 py-0.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">＋ キャラクター登録</Link></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {team.map((st, i) => (
            <article key={st.key} className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg, ${t.accent}, ${t.accent2})` }} />
              <div className="flex gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={st.portrait} alt={st.name} className="h-24 w-24 shrink-0 rounded-xl bg-slate-900 object-contain" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black text-slate-400">{String(i + 1).padStart(2, "0")}</span>
                    <span className="font-black text-slate-900">{st.name}</span>
                    <span className="rounded px-1.5 py-0.5 text-[10px] font-black text-white" style={{ backgroundColor: st.rarity === "SSR" ? t.accent : "#64748b" }}>{st.rarity}</span>
                  </div>
                  <div className="text-xs text-slate-500">{st.role}</div>
                  <div className="mt-0.5 text-[11px] font-semibold" style={{ color: t.accent }}>必殺技：{st.move}</div>
                </div>
              </div>
              <p className="mt-2 text-xs text-slate-600">{st.task}</p>
              <div className="mt-2 text-[10px] font-semibold text-slate-400">担当工程：{st.stage}</div>
            </article>
          ))}
        </div>
      </section>

      <Card title="会議の結論：次のアクション">
        <ol className="space-y-2">
          {script.nextActions.map((x, i) => (
            <li key={x.text}>
              <Link href={x.href} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3 transition hover:border-slate-300 hover:bg-slate-50">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-black text-white" style={{ backgroundColor: t.accent }}>{i + 1}</span>
                <span className="min-w-0 flex-1 text-sm text-slate-800">{x.text}</span>
                <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-600">担当：{x.who}</span>
              </Link>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs text-slate-400">議題と結論は、いまのリード・ドラフトの件数から自動で作られます。実際の送信は人が承認してから行います。</p>
      </Card>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h3 className="mb-3 text-sm font-bold text-slate-800">{title}</h3>
      {children}
    </section>
  );
}
