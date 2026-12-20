import { BOSS } from "@/lib/boss";

/** ボス「ヒカリ」のカード。dark はポータル（黒背景）用、light は各ワールドの名簿用。 */
export function BossCard({ variant = "light", accent = "#6366f1" }: { variant?: "dark" | "light"; accent?: string }) {
  const dark = variant === "dark";
  return (
    <article
      className={`relative flex items-center gap-4 overflow-hidden rounded-2xl p-4 ${dark ? "bg-white/5 ring-1 ring-amber-300/40" : "border border-amber-200 bg-gradient-to-r from-amber-50 to-white shadow-sm"}`}
    >
      <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg, #f59e0b, ${accent})` }} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={BOSS.image} alt={BOSS.name} className="h-28 w-28 shrink-0 rounded-xl bg-slate-900 object-contain sm:h-32 sm:w-32" />
      <div className="min-w-0 text-left">
        <div className="flex items-center gap-2">
          <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-black tracking-widest text-white">{BOSS.title}</span>
          <span className={`text-lg font-black ${dark ? "text-white" : "text-slate-900"}`}>{BOSS.name}</span>
        </div>
        <div className={`text-xs ${dark ? "text-slate-300" : "text-slate-500"}`}>{BOSS.role}</div>
        <p className={`mt-1 text-sm ${dark ? "text-white/80" : "text-slate-700"}`}>{BOSS.tagline}</p>
        <div className="mt-0.5 text-[11px] font-semibold text-amber-500">必殺技：{BOSS.move}</div>
      </div>
    </article>
  );
}
