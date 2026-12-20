/**
 * 使い方ガイド（/guide）の部品。サーバー部品だけ（クリック処理なし）。
 * 図は HTML と Tailwind の箱と矢印で描く。
 */
import Link from "next/link";
import type { ReactNode } from "react";

/** 章（目次のアンカー先） */
export function Section({ id, n, title, lead, children }: { id: string; n: number; title: string; lead?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <h2 className="flex items-center gap-3 text-xl font-black text-slate-900">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-900 text-sm text-white">{n}</span>
        {title}
      </h2>
      {lead && <p className="mt-2 text-[15px] leading-relaxed text-slate-600">{lead}</p>}
      <div className="mt-5 space-y-5 text-[15px] leading-relaxed text-slate-700">{children}</div>
    </section>
  );
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="text-base font-black text-slate-900">{children}</h3>;
}

const CALLOUT = {
  大事: { cls: "border-rose-300 bg-rose-50 text-rose-900", icon: "!" , mark: "bg-rose-600" },
  注意: { cls: "border-amber-300 bg-amber-50 text-amber-900", icon: "△", mark: "bg-amber-500" },
  ヒント: { cls: "border-sky-300 bg-sky-50 text-sky-900", icon: "i", mark: "bg-sky-600" },
} as const;

/** 大事／注意／ヒントの囲み */
export function Callout({ kind, children }: { kind: keyof typeof CALLOUT; children: ReactNode }) {
  const c = CALLOUT[kind];
  return (
    <div className={`flex gap-3 rounded-xl border-l-4 px-4 py-3 text-sm leading-relaxed ${c.cls}`}>
      <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-black text-white ${c.mark}`}>{c.icon}</span>
      <div>
        <b className="mr-1">{kind}：</b>
        {children}
      </div>
    </div>
  );
}

/** 画面へのリンク（太字・下線） */
export function L({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-bold text-brand-700 underline decoration-brand-300 underline-offset-2 hover:text-brand-900">
      {children}
    </Link>
  );
}

export type Who = "auto" | "human" | "both";
const WHO: Record<Who, { label: string; cls: string }> = {
  auto: { label: "自動", cls: "bg-emerald-100 text-emerald-800" },
  human: { label: "人", cls: "bg-amber-100 text-amber-800" },
  both: { label: "自動＋人", cls: "bg-sky-100 text-sky-800" },
};

export function WhoChip({ who }: { who: Who }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${WHO[who].cls}`}>{WHO[who].label}</span>;
}

/** 箱と矢印の流れ図（スマホでは縦、広い画面では折り返し横並び） */
export function Flow({ steps }: { steps: { title: string; sub: string; who: Who }[] }) {
  return (
    <ol className="flex flex-col items-stretch gap-1 md:flex-row md:flex-wrap md:items-center">
      {steps.map((s, i) => (
        <li key={s.title} className="flex flex-col items-center md:flex-row">
          <div className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 md:w-44">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-black text-slate-900">
                {i + 1}. {s.title}
              </span>
              <WhoChip who={s.who} />
            </div>
            <p className="mt-1 text-[12px] leading-snug text-slate-500">{s.sub}</p>
          </div>
          {i < steps.length - 1 && (
            <span aria-hidden className="px-1 py-0.5 text-lg font-black text-slate-300">
              <span className="md:hidden">↓</span>
              <span className="hidden md:inline">→</span>
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** 番号付きの手順 */
export function Steps({ items }: { items: { title: string; href?: string; linkLabel?: string; body: ReactNode }[] }) {
  return (
    <ol className="space-y-3">
      {items.map((it, i) => (
        <li key={it.title} className="flex gap-3 rounded-xl border border-slate-200 p-4">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-600 text-sm font-black text-white">{i + 1}</span>
          <div className="min-w-0">
            <p className="font-black text-slate-900">
              {it.title}
              {it.href && (
                <Link href={it.href} className="ml-2 whitespace-nowrap text-sm font-bold text-brand-700 hover:underline">
                  {it.linkLabel ?? it.href} →
                </Link>
              )}
            </p>
            <div className="mt-1 text-sm leading-relaxed text-slate-600">{it.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** 毎日・毎週のチェックリスト（印刷して使える見た目の □） */
export function Checklist({ items }: { items: { href: string; label: string; body: ReactNode }[] }) {
  return (
    <ul className="space-y-2">
      {items.map((it) => (
        <li key={it.label} className="flex gap-3 rounded-xl border border-slate-200 px-4 py-3">
          <span aria-hidden className="mt-0.5 h-5 w-5 shrink-0 rounded border-2 border-slate-400" />
          <div className="min-w-0 text-sm">
            <Link href={it.href} className="font-black text-slate-900 hover:text-brand-700 hover:underline">
              {it.label}
            </Link>
            <span className="ml-2 text-xs text-slate-400">{it.href}</span>
            <div className="mt-0.5 leading-relaxed text-slate-600">{it.body}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 画面の説明カード */
export function ScreenCard({ href, name, what, when, point }: { href: string; name: string; what: string; when: string; point: string }) {
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link href={href} className="font-black text-slate-900 hover:text-brand-700 hover:underline">
          {name}
        </Link>
        <code className="text-[11px] text-slate-400">{href}</code>
      </div>
      <dl className="mt-2 space-y-1 text-[13px] leading-relaxed">
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-slate-500">できる</dt>
          <dd className="text-slate-700">{what}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-slate-500">いつ</dt>
          <dd className="text-slate-700">{when}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-slate-500">ポイント</dt>
          <dd className="text-slate-700">{point}</dd>
        </div>
      </dl>
    </div>
  );
}

/** シンプルな表 */
export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            {head.map((h) => (
              <th key={h} className="whitespace-nowrap px-3 py-2 font-bold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-slate-100 align-top">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-2 leading-relaxed">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
