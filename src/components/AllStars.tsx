import type { CSSProperties } from "react";
import { BOSS } from "@/lib/boss";

export interface StarItem {
  key: string;
  name: string;
  portrait: string;
  world: string;
  accent: string;
  accent2: string;
}

/**
 * トップの見せ場：全ワールドのAI社員が2段で流れ、中央にボス（ヒカリ）。
 * 帯はマウスを乗せると止まる。動きを減らす設定の人には止めて見せる（globals.css）。
 */
export function AllStars({ items }: { items: StarItem[] }) {
  const half = Math.ceil(items.length / 2);
  const rows = [items.slice(0, half), items.slice(half)];
  return (
    <div className="relative mx-auto mt-8 max-w-6xl">
      <div className="space-y-3 overflow-hidden py-2 [mask-image:linear-gradient(90deg,transparent,#000_8%,#000_92%,transparent)]">
        {rows.map((row, r) => (
          <div key={r} className="flex w-max gap-3 mb-marquee" style={{ animationDirection: r ? "reverse" : "normal", animationDuration: `${50 + r * 12}s` }}>
            {[...row, ...row].map((m, i) => (
              <div key={`${m.key}-${i}`} className="group relative w-24 shrink-0 sm:w-28" title={`${m.name}｜${m.world}`}>
                <div className="rounded-xl p-[3px] transition duration-300 group-hover:-translate-y-1 group-hover:scale-105" style={{ background: `linear-gradient(135deg, ${m.accent}, ${m.accent2})`, boxShadow: `0 6px 18px -6px ${m.accent}` }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={m.portrait} alt={m.name} loading="lazy" className="aspect-square w-full rounded-[9px] bg-slate-900 object-cover" />
                </div>
                <div className="mt-1 truncate text-center text-[11px] font-bold text-white/85">{m.name}</div>
                <div className="truncate text-center text-[9px] text-white/40">{m.world}</div>
              </div>
            ))}
          </div>
        ))}
      </div>

      {/* 中央のボス */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="pointer-events-auto relative">
          <span className="mb-glow absolute left-1/2 top-1/2 h-64 w-64 -translate-x-1/2 -translate-y-1/2 rounded-full blur-2xl" style={{ background: "radial-gradient(circle, #fde68acc, #6366f155 50%, transparent 72%)" }} />
          <div className="mb-float relative w-40 sm:w-48" style={{ "--tilt": "0deg", animationDuration: "6s" } as CSSProperties}>
            <div className="rounded-[22px] p-1.5" style={{ background: "linear-gradient(135deg,#fde68a,#f59e0b,#fde68a)", boxShadow: "0 0 50px #fde68a88, 0 20px 40px -12px #000" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={BOSS.image} alt={BOSS.name} className="aspect-square w-full rounded-2xl object-cover" />
            </div>
            <div className="-mt-4 text-center">
              <span className="rounded-full bg-amber-500 px-3 py-1 text-xs font-black tracking-widest text-white shadow">BOSS {BOSS.name}</span>
            </div>
            <div className="mx-auto mt-1.5 w-max rounded-full bg-black/70 px-3 py-0.5 text-center text-[11px] font-semibold text-amber-200 backdrop-blur">{BOSS.tagline}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** ワールドのカードの右上に、そのワールドの仲間を3人、扇形にのぞかせる */
export function PeekFan({ items, accent, accent2 }: { items: { key: string; name: string; portrait: string }[]; accent: string; accent2: string }) {
  const three = items.slice(0, 3);
  const tilt = [-14, 0, 14];
  return (
    <div className="pointer-events-none absolute bottom-[104px] right-5 flex items-end">
      {three.map((m, i) => (
        <div
          key={m.key}
          className="-ml-4 w-14 transition duration-300 first:ml-0 group-hover:-translate-y-2 sm:w-16"
          style={{ zIndex: i === 1 ? 2 : 1, transitionDelay: `${i * 60}ms` }}
        >
          <div className="rounded-xl p-[3px]" style={{ transform: `rotate(${tilt[i]}deg) translateY(${i === 1 ? -10 : 0}px)`, background: `linear-gradient(135deg, ${accent}, ${accent2})`, boxShadow: `0 8px 18px -6px #000` }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={m.portrait} alt={m.name} loading="lazy" className="aspect-square w-full rounded-[9px] bg-slate-900 object-cover" />
          </div>
        </div>
      ))}
    </div>
  );
}
