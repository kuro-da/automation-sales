import Link from "next/link";
import { mapWorlds, WorldMap, legends } from "./WorldMap";
import { partyBackdrop } from "@/lib/partyArt";
import { getAllWorldStats, listWorldArtVersions, worldStatsOf } from "@/lib/crm";
import { rosterOf } from "@/lib/team";
import { AllStars, PeekFan, type StarItem } from "@/components/AllStars";
import css from "./portal.module.css";

export const dynamic = "force-dynamic";

export default function WorldSelectPage() {
  const all = getAllWorldStats();
  const art = listWorldArtVersions();
  const worlds = mapWorlds().map(b => ({ ...b, stats: worldStatsOf(all, b.id) }));
  const rosters = new Map(worlds.map((b) => [b.id, rosterOf(b)]));
  const stars: StarItem[] = worlds.flatMap((b) =>
    (rosters.get(b.id) ?? []).map((m) => ({ key: `${b.id}-${m.key}`, name: m.name, portrait: m.portrait, world: b.theme.title, accent: b.theme.accent, accent2: b.theme.accent2 })),
  );

  return (
    <main className={css.portal}>
      <header className={css.header}>
        <h1><b>MB</b> SALES UNIVERSE</h1>
        <div className={css.boss}><span>BOSS</span>ヒカリ</div>
        <small>TEAM LV.{all.total.level}　承認待ち {all.total.drafts}</small>
        <nav>
          <a href="/login/voyage/index.html">宝船、出航</a>
          <Link href="/dashboard">ダッシュボード</Link>
          <Link href="/prospects" className="font-bold text-amber-200">新規開拓</Link>
          <Link href="/deals" className="font-bold text-amber-200">商談ボード</Link>
          <Link href="/ads">広告効果</Link>
          <Link href="/today">今日の活動</Link>
          <Link href="/automation">自動化フロー</Link>
          <Link href="/leads">リード</Link>
          <Link href="/outbox">配信キュー</Link>
        </nav>
      </header>
      <WorldMap worlds={worlds} />
      <AllStars items={stars} />
      <section className={css.stats}>
        <h2>ワールド別の進捗</h2>
        <div>
          {worlds.map(({id,index,title,name,theme,stats:s}) => (
            <Link key={id} className="group" href={`/b/${id}`} prefetch={false}>
              {rosters.get(id)?.length && (
                <div className="relative h-28">
                  <div className="absolute inset-0 translate-y-[104px]">
                    <PeekFan items={(rosters.get(id) ?? [])} accent={theme.accent} accent2={theme.accent2} />
                  </div>
                </div>
              )}
              {partyBackdrop(id, art[id]) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt="" loading="lazy" src={partyBackdrop(id, art[id])}/>
              )}
              <b>{index>=0 && `0${index+1}　`}{legends[id]?.[0] ?? title} ›</b>
              {title !== legends[id]?.[0] && <span>{title}</span>}
              <span>{name}</span>
              <span>RANK {s.rank}　LV.{s.level}　{s.xp} XP</span>
              <i style={{background:theme.accent2,width:s.levelProgress+"%"}}/>
              <span>リード {s.leads}　承認待ち {s.drafts}{s.streak>0 && `　連続${s.streak}日`}</span>
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
}
