import Link from "next/link";
import type { CSSProperties } from "react";
import { allWorlds } from "@/lib/worlds";
import { getAllWorldStats, listWorldArtVersions, worldStatsOf } from "@/lib/crm";
import { rosterOf } from "@/lib/team";
import { AllStars, PeekFan, type StarItem } from "@/components/AllStars";
import css from "./portal.module.css";

// Shared edges tile the uncropped illustration. Label anchors are percentages.
const map = [
  ["agency", 11, 32, "0 0,22% 0,21% 26%,19% 42%,0 40%"],
  ["sports", 30, 32, "22% 0,42% 0,39% 20%,35% 43%,19% 42%,21% 26%"],
  ["war", 50, 55, "42% 0,58% 0,61% 20%,65% 43%,68% 100%,32% 100%,35% 43%,39% 20%"],
  ["oa", 69, 32, "58% 0,78% 0,78% 26%,81% 42%,65% 43%,61% 20%"],
  ["web", 89, 33, "78% 0,100% 0,100% 44%,81% 42%,78% 26%"],
  ["meat", 17, 83, "0 40%,19% 42%,35% 43%,32% 100%,0 100%"],
  ["food", 83, 83, "65% 43%,81% 42%,100% 44%,100% 100%,68% 100%"],
] as const;

const legends: Record<string, [string, string, string]> = {
  agency: ["翠風の開拓団", "パートナー開拓", "提携開拓"],
  sports: ["メディコス", "健康・スポーツ", "メディコス"],
  war: ["天下開拓陣", "新規開拓", "天下開拓陣"],
  oa: ["緑影のゲンジ", "OA・コスト削減", "コスト削減"],
  web: ["星詠みの魔法宮", "Web制作・DX", "Web・DX"],
  meat: ["とことん海賊団", "豚肉", "豚肉"],
  food: ["のれん街道", "飲食・宴会", "飲食"],
};

export const dynamic = "force-dynamic";

export default function WorldSelectPage() {
  const all = getAllWorldStats();
  const art = listWorldArtVersions();
  const worlds = allWorlds().map(b => {
    const index = map.findIndex(([id]) => id === b.id);
    const title = b.id === "meat" && b.theme.title === "とことんアリーナ" ? "とことん海賊団" : b.theme.title;
    return { ...b, index, title, stats: worldStatsOf(all,b.id) };
  }).sort((a,b) => a.index - b.index);
  const rosters = new Map(worlds.map((b) => [b.id, rosterOf(b)]));
  // 画像のあるキャラ（登録・差し替え済み）を全ワールドから集めて帯に流す
  const stars: StarItem[] = worlds.flatMap((b) =>
    (rosters.get(b.id) ?? []).filter((m) => m.custom).map((m) => ({ key: `${b.id}-${m.key}`, name: m.name, portrait: m.portrait, world: b.theme.title, accent: b.theme.accent, accent2: b.theme.accent2 })),
  );

  return (
    <main className={css.portal}>
      <header className={css.header}>
        <h1><b>MB</b> SALES UNIVERSE</h1>
        <div className={css.boss}><span>BOSS</span>ヒカリ</div>
        <small>TEAM LV.{all.total.level}　承認待ち {all.total.drafts}</small>
        <nav>
          <Link href="/dashboard">ダッシュボード</Link>
          <Link href="/leads">リード</Link>
          <Link href="/outbox">配信キュー</Link>
        </nav>
      </header>
      <nav className={css.scene} aria-label="ワールドを選択">
        {worlds.map(({id,title,index,short}) => {
          if (index < 0) return null;
          const [,x,y,area] = map[index];
          const [legend, subtitle, compact] = legends[id];
          return (
            <Link key={id} href={`/b/${id}`} prefetch={false} aria-label={`${legend}（${title}・${short}）`}
              className={css.region} data-world={id}
              style={{"--area":`polygon(${area})`, "--x":x+"%", "--y":y+"%"} as CSSProperties}>
              <span className={css.label}>
                <small>0{index+1}<span>{subtitle}</span></small>
                <strong>{legend}</strong><em>{compact}</em>
              </span>
            </Link>
          );
        })}
      </nav>
      <AllStars items={stars} />
      <section className={css.stats}>
        <h2>ワールド別の進捗</h2>
        <div>
          {worlds.map(({id,index,title,name,theme,stats:s}) => (
            <Link key={id} className="group" href={`/b/${id}`} prefetch={false}>
              {rosters.get(id)?.some(m => m.custom) && (
                <div className="relative h-28">
                  <div className="absolute inset-0 translate-y-[104px]">
                    <PeekFan items={(rosters.get(id) ?? []).filter(m => m.custom)} accent={theme.accent} accent2={theme.accent2} />
                  </div>
                </div>
              )}
              {art[id] && (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt="" loading="lazy" src={`/api/world-art/${id}?v=${encodeURIComponent(art[id])}`}/>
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
