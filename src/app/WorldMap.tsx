import Link from "next/link";
import type { CSSProperties } from "react";
import { allWorlds } from "@/lib/worlds";
import css from "./portal.module.css";

// Shared edges tile the uncropped illustration. Label anchors are percentages.
const map = [
  ["agency", 11, 32, "0 0,22% 0,21% 26%,19% 42%,0 40%"],
  ["sports", 30, 32, "22% 0,42% 0,39% 20%,35% 43%,19% 42%,21% 26%"],
  ["war", 50, 55, "42% 0,58% 0,61% 20%,65% 43%,66.21% 66%,33.79% 66%,35% 43%,39% 20%"],
  ["oa", 69, 32, "58% 0,78% 0,78% 26%,81% 42%,65% 43%,61% 20%"],
  ["web", 89, 33, "78% 0,100% 0,100% 44%,81% 42%,78% 26%"],
  ["meat", 17, 83, "0 40%,19% 42%,35% 43%,32% 100%,0 100%"],
  ["food", 83, 83, "65% 43%,81% 42%,100% 44%,100% 100%,68% 100%"],
  ["agri", 50, 90, "33.79% 66%,66.21% 66%,68% 100%,32% 100%"],
] as const;

export const legends: Record<string, [string, string, string]> = {
  agri: ["アグリの冒険", "フルーツ販売・農業", "アグリの冒険"],
  agency: ["翠風の開拓団", "パートナー開拓", "提携開拓"],
  sports: ["メディコス", "健康・スポーツ", "メディコス"],
  war: ["天下開拓陣", "新規開拓", "天下開拓陣"],
  oa: ["縁ノ刃 直販隊", "店舗機器・OA・ICT", "縁ノ刃"],
  web: ["星詠みの魔法宮", "Web制作・DX", "Web・DX"],
  meat: ["とことん海賊団", "豚肉", "豚肉"],
  food: ["のれん街道", "肉処 千与・予約", "千与"],
};

export function mapWorlds() {
  return allWorlds().map(b => {
    const index = map.findIndex(([id]) => id === b.id);
    const title = b.theme.title;
    return { ...b, index, title };
  }).sort((a,b) => a.index - b.index);
}

export function WorldMap({ worlds }: { worlds: ReturnType<typeof mapWorlds> }) {
  const farm = worlds.find(w => w.id === "agri");
  return (
    <nav aria-label="ワールドを選択">
      <div className={css.scene}>
        {worlds.map(({id,title,index,short}) => {
          if (index < 0 || index >= map.length) return null;
          const [,x,y,area] = map[index];
          const [legend, subtitle, compact] = legends[id];
          return (
            <Link key={id} href={`/b/${id}`} prefetch={false} aria-label={`${legend}（${title === legend ? short : title}）`}
              className={css.region} data-world={id}
              style={{"--area":`polygon(${area})`, "--x":x+"%", "--y":y+"%"} as CSSProperties}>
              <span className={css.label}>
                <small>0{index+1}<span>{subtitle}</span></small>
                <strong>{legend}</strong><em>{compact}</em>
              </span>
            </Link>
          );
        })}
      </div>
      {farm && (
        <Link className={css.farm} href="/b/agri" prefetch={false}>
          <img src="/agri_map.webp" alt="" loading="lazy" />
          <span><small>{legends.agri[1]}</small><strong>{farm.title}</strong></span>
          <span aria-hidden="true">→</span>
        </Link>
      )}
    </nav>
  );
}
