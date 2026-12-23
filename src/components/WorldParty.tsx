import {Insignia} from "./Treasury";
import type { CSSProperties } from "react";
import type { Theme } from "@/lib/businesses";
import { BOSS } from "@/lib/boss";
import type { TeamMember } from "@/lib/team";
import { worldBackground, worldFont } from "@/lib/worldArt";

type Member = Pick<TeamMember, "key" | "name" | "role" | "move" | "rarity" | "portrait">;

/** ワールドの模様に合わせたキャラの額縁（padding の部分が枠になる） */
export function frameStyle(t: Theme): CSSProperties {
  switch (t.pattern) {
    case "ichimatsu":
      return { background: `repeating-conic-gradient(#16a34a 0 25%, #0b0f0c 0 50%) 0 0/14px 14px`, boxShadow: `0 10px 30px -8px ${t.accent}aa` };
    case "holo":
      return { background: "linear-gradient(135deg,#ff5fa2,#ffd84d,#5ef0ff,#a78bfa,#ff5fa2)", boxShadow: "0 0 24px -2px #ffffffaa, 0 12px 30px -10px #a78bfa" };
    case "walls":
      return { background: `linear-gradient(160deg, ${t.accent2}, #5b4320 60%, ${t.accent2})`, boxShadow: "0 12px 28px -10px #000" };
    case "neon":
      return { background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})`, boxShadow: `0 0 22px ${t.accent}, 0 0 44px -6px ${t.accent2}` };
    case "lantern":
      return { background: `linear-gradient(180deg, #b91c1c, ${t.accent2} 50%, #b91c1c)`, boxShadow: "0 0 26px -4px #f59e0bcc" };
    case "slash":
      return { background: `linear-gradient(115deg, ${t.accent} 0 60%, ${t.accent2} 60%)`, boxShadow: `0 12px 30px -10px ${t.accent}` };
    default:
      return { background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})`, boxShadow: `0 12px 30px -10px ${t.accent}` };
  }
}

/** 左右に3人ずつ、扇形に並べる位置（中央はボス）。left/right は %、bottom は px、tilt は傾き */
const SLOTS: { side: "left" | "right"; x: number; y: number; tilt: number; z: number; size: string }[] = [
  { side: "left", x: 2, y: 34, tilt: -9, z: 1, size: "w-32 lg:w-36" },
  { side: "left", x: 14, y: 96, tilt: -5, z: 2, size: "w-32 lg:w-36" },
  { side: "left", x: 26, y: 18, tilt: -2, z: 3, size: "w-36 lg:w-40" },
  { side: "right", x: 26, y: 18, tilt: 2, z: 3, size: "w-36 lg:w-40" },
  { side: "right", x: 14, y: 96, tilt: 5, z: 2, size: "w-32 lg:w-36" },
  { side: "right", x: 2, y: 34, tilt: 9, z: 1, size: "w-32 lg:w-36" },
];

const SPARKS = [
  [8, 14], [22, 8], [40, 20], [61, 10], [78, 16], [92, 8], [50, 4], [70, 30], [30, 34],
] as const;

/**
 * ワールドの見せ場：中央にボス（ヒカリ）、左右にAI社員6人が扇形に並び、ふわっと浮く。
 * 額縁・背景・文字はワールドの模様に合わせる。画像は背景込みなので額縁の中に正方形で見せる。
 */
export function WorldParty({ t, members, artUrl, label }: { t: Theme; members: Member[]; artUrl?: string; label: string }) {
  const frame = frameStyle(t);
  const font = worldFont(t);
  const six = members.slice(0, 6);
  return (
    <section className="relative isolate overflow-hidden rounded-3xl text-white shadow-xl ring-1 ring-black/10" style={worldBackground(t)}>
      {artUrl && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={artUrl} alt="" className="pointer-events-none absolute inset-0 -z-10 h-full w-full object-cover opacity-40" />
          <span className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-black/80 via-black/30 to-black/40" />
        </>
      )}
      {SPARKS.map(([x, y], i) => (
        <span key={i} className="mb-spark pointer-events-none absolute h-1.5 w-1.5 rounded-full" style={{ left: `${x}%`, top: `${y}%`, background: t.accent2, boxShadow: `0 0 10px ${t.accent2}`, animationDelay: `${i * 0.37}s` }} />
      ))}

      <div className="relative px-5 pt-5 sm:px-8 sm:pt-6">
        <div className="text-[11px] font-black tracking-[0.35em]" style={{ color: t.accent2 }}>{t.world} · PARTY</div>
        <div className="mt-1 text-2xl font-black sm:text-3xl" style={{ ...font, textShadow: `0 0 24px ${t.accent}` }}>{label}</div>
        <p className="mt-1 text-sm text-white/75">{t.tagline}</p>
      </div>

      {/* 広い画面：扇形の配置 */}
      <div className="relative hidden h-[400px] md:block">
        {/* ボスの後光 */}
        <span className="mb-glow pointer-events-none absolute bottom-6 left-1/2 h-72 w-72 -translate-x-1/2 rounded-full blur-2xl" style={{ background: `radial-gradient(circle, ${t.accent2}cc, ${t.accent}55 45%, transparent 70%)` }} />
        <div className="absolute bottom-0 left-1/2 z-10 -translate-x-1/2">
          <div className="mb-enter" style={{ animationDelay: "0.1s" }}>
            <div className="mb-float" style={{ animationDuration: "6s" }}>
              <div className="relative mx-auto w-56 lg:w-64">
                <div className="absolute -top-14 left-1/2 w-max max-w-[18rem] -translate-x-1/2 rounded-2xl bg-white px-3 py-1.5 text-center text-xs font-bold text-slate-800 shadow-lg">
                  「{t.motto}」
                  <span className="absolute -bottom-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 bg-white" />
                </div>
                <div className="rounded-[22px] p-1.5" style={{ background: "linear-gradient(135deg,#fde68a,#f59e0b,#fde68a)", boxShadow: `0 0 40px ${t.accent2}88` }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={BOSS.image} alt={BOSS.name} className="aspect-square w-full rounded-2xl object-cover" />
                </div>
                <div className="-mt-4 flex justify-center">
                  <span className="rounded-full bg-amber-500 px-3 py-1 text-xs font-black tracking-widest shadow">BOSS {BOSS.name}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {six.map((m, i) => {
          const s = SLOTS[i];
          return (
            <div key={m.key} className="absolute" style={{ [s.side]: `${s.x}%`, bottom: s.y, zIndex: s.z } as CSSProperties}>
              <div className="mb-enter" style={{ animationDelay: `${0.25 + i * 0.12}s` }}>
                <div className="mb-float" style={{ "--tilt": `${s.tilt}deg`, animationDelay: `${i * -0.8}s`, animationDuration: `${4.5 + (i % 3) * 0.7}s` } as CSSProperties}>
                  <PartyCard m={m} frame={frame} font={font} size={s.size} accent={t.accent} />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* スマホ：ボス＋3列 */}
      <div className="relative px-4 pb-5 pt-4 md:hidden">
        <div className="mx-auto mb-4 w-40">
          <div className="rounded-[18px] p-1" style={{ background: "linear-gradient(135deg,#fde68a,#f59e0b,#fde68a)" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={BOSS.image} alt={BOSS.name} className="aspect-square w-full rounded-2xl object-cover" />
          </div>
          <div className="-mt-3 text-center"><span className="rounded-full bg-amber-500 px-2.5 py-0.5 text-[11px] font-black">BOSS {BOSS.name}</span></div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {six.map((m, i) => (
            <div key={m.key} className="mb-enter" style={{ animationDelay: `${i * 0.08}s` }}>
              <PartyCard m={m} frame={frame} font={font} size="w-full" accent={t.accent} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function PartyCard({ m, frame, font, size, accent }: { m: Member; frame: CSSProperties; font: CSSProperties; size: string; accent: string }) {
  return (
    <div className={`group relative ${size} transition duration-300 hover:z-20 hover:-translate-y-3 hover:scale-110`}>
      <div className="relative rounded-2xl p-1" style={frame}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={m.portrait} alt={m.name} className="aspect-square w-full rounded-xl bg-slate-900 object-cover" loading="lazy" /><Insignia who={m.key}/>
      </div>
      <div className="-mt-3 flex justify-center">
        <span className="max-w-full truncate rounded-full bg-black/80 px-2.5 py-0.5 text-xs text-white ring-1 ring-white/30" style={font}>
          {m.name}
        </span>
      </div>
      <div className="pointer-events-none absolute -top-9 left-1/2 w-max max-w-[12rem] -translate-x-1/2 rounded-lg px-2 py-1 text-[11px] font-bold text-white opacity-0 shadow-lg transition group-hover:opacity-100" style={{ backgroundColor: accent }}>
        {m.role}｜{m.move}
      </div>
    </div>
  );
}
