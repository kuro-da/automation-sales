"use client";

/**
 * 分析画面のチャート部品（SVG/HTML、依存なし）。
 * 色はチャート用トークン（下の VIZ）だけを使う。アプリはライトテーマ固定（globals.css の color-scheme: light）。
 *  - 系列1（実績）= 青、目標ペース = 中立グレー。カテゴリ色は固定順（構成比の帯）。
 *  - 文字は文字色トークン。色だけで識別させず、凡例・直接ラベル・表を併用。
 */
import { useMemo, useRef, useState, type ReactNode } from "react";

export const VIZ = {
  surface: "#fcfcfb",
  ink: "#0b0b0b",
  ink2: "#52514e",
  muted: "#898781",
  grid: "#e1e0d9",
  axis: "#c3c2b7",
  series1: "#2a78d6",
  track: "#cde2fb",
  target: "#898781",
  categorical: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
};

const fmt = (n: number) => n.toLocaleString("ja-JP");
const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;

/* ------------------------------- tooltip ------------------------------- */

function useTip() {
  const ref = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const show = (e: { clientX: number; clientY: number }, content: ReactNode) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, content });
  };
  const hide = () => setTip(null);
  const node = tip ? (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 min-w-[8rem] rounded-lg border px-3 py-2 text-xs shadow-md"
      style={{
        left: Math.min(tip.x + 12, (ref.current?.clientWidth ?? 400) - 180),
        top: tip.y + 12,
        background: VIZ.surface,
        borderColor: "rgba(11,11,11,0.10)",
        color: VIZ.ink,
      }}
    >
      {tip.content}
    </div>
  ) : null;
  return { ref, show, hide, node };
}

function TipRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span style={{ color: VIZ.ink2 }}>{k}</span>
      <span className="font-semibold tabular-nums">{v}</span>
    </div>
  );
}

/* ------------------------------- funnel ------------------------------- */

/** ファネル：横棒（単一系列）。値は棒の先端、前段からの転換率を併記。 */
export function FunnelChart({ stages }: { stages: { label: string; value: number }[] }) {
  const t = useTip();
  const max = Math.max(1, ...stages.map((s) => s.value));
  return (
    <div ref={t.ref} className="relative">
      <ul className="space-y-2">
        {stages.map((s, i) => {
          const prev = i > 0 ? stages[i - 1].value : null;
          const conv = prev ? s.value / prev : null;
          const w = (s.value / max) * 100;
          return (
            <li
              key={s.label}
              className="grid grid-cols-[6.5rem_1fr] items-center gap-3 rounded-md py-0.5"
              onMouseMove={(e) =>
                t.show(
                  e,
                  <>
                    <div className="mb-1 font-bold">{s.label}</div>
                    <TipRow k="件数" v={fmt(s.value)} />
                    {conv != null && <TipRow k={`${stages[i - 1].label}から`} v={pct(conv)} />}
                  </>,
                )
              }
              onMouseLeave={t.hide}
            >
              <span className="text-right text-xs" style={{ color: VIZ.ink2 }}>
                {s.label}
              </span>
              <span className="flex items-center gap-2">
                <span
                  className="block h-5 rounded-r"
                  style={{ width: `max(${w}%, ${s.value > 0 ? 3 : 0}px)`, maxWidth: "calc(100% - 7rem)", background: VIZ.series1 }}
                />
                <span className="whitespace-nowrap text-xs tabular-nums" style={{ color: VIZ.ink }}>
                  <b>{fmt(s.value)}</b>
                  {conv != null && <span style={{ color: VIZ.muted }}> （{pct(conv, 0)}）</span>}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {t.node}
    </div>
  );
}

/* ------------------------------ rate bars ------------------------------ */

export interface RateRow {
  label: string;
  rate: number; // 0..1
  sub?: string; // 例: "アポ 3 / 接触 42社"
  extra?: [string, string][];
}

/** 率の横棒（単一系列）。行ごとに値ラベル。表と併用する前提の小さい棒。 */
export function RateBars({ rows, max }: { rows: RateRow[]; max?: number }) {
  const t = useTip();
  const top = max ?? Math.max(0.0001, ...rows.map((r) => r.rate));
  if (!rows.length) return <p className="text-xs" style={{ color: VIZ.muted }}>データがまだありません</p>;
  return (
    <div ref={t.ref} className="relative">
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li
            key={r.label}
            className="grid grid-cols-[minmax(5rem,9rem)_1fr_3.5rem] items-center gap-2"
            onMouseMove={(e) =>
              t.show(
                e,
                <>
                  <div className="mb-1 font-bold">{r.label}</div>
                  <TipRow k="率" v={pct(r.rate)} />
                  {(r.extra ?? []).map(([k, v]) => (
                    <TipRow key={k} k={k} v={v} />
                  ))}
                </>,
              )
            }
            onMouseLeave={t.hide}
          >
            <span className="truncate text-xs" style={{ color: VIZ.ink2 }} title={r.label}>
              {r.label}
            </span>
            <span className="block h-3 rounded-full" style={{ background: VIZ.grid }}>
              <span className="block h-3 rounded-full" style={{ width: `${Math.min(100, (r.rate / top) * 100)}%`, background: VIZ.series1 }} />
            </span>
            <span className="text-right text-xs tabular-nums" style={{ color: VIZ.ink }}>
              {pct(r.rate)}
            </span>
          </li>
        ))}
      </ul>
      {t.node}
    </div>
  );
}

/* ------------------------------ pace chart ------------------------------ */

/** アポ累計（実績）と目標ペース（累計）の折れ線。1軸・2系列（凡例＋終点ラベル）・クロスヘア＋ツールチップ。 */
export function PaceChart({ points }: { points: { date: string; appointments: number; cumulative: number; pace: number }[] }) {
  const t = useTip();
  const [hover, setHover] = useState<number | null>(null);
  const W = 720,
    H = 260,
    L = 40,
    R = 92,
    T = 14,
    B = 28;
  const iw = W - L - R,
    ih = H - T - B;
  const maxY = useMemo(() => {
    const m = Math.max(1, ...points.map((p) => Math.max(p.cumulative, p.pace)));
    const step = m <= 10 ? 2 : m <= 50 ? 10 : m <= 200 ? 50 : 100;
    return Math.ceil(m / step) * step;
  }, [points]);
  if (!points.length) return <p className="text-xs" style={{ color: VIZ.muted }}>データがまだありません</p>;
  const x = (i: number) => L + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => T + ih - (v / maxY) * ih;
  const path = (k: "cumulative" | "pace") => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(maxY * f));
  const last = points[points.length - 1];
  const xLabels = points.length <= 8 ? points.map((_, i) => i) : [0, Math.floor((points.length - 1) / 2), points.length - 1];
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  // 終点ラベルが重なる場合はずらさず、凡例とツールチップに任せる
  const labelsCollide = Math.abs(y(last.cumulative) - y(last.pace)) < 14;

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const svg = e.currentTarget.ownerSVGElement!;
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(points.length - 1, Math.round(((px - L) / iw) * (points.length - 1))));
    setHover(i);
    const p = points[i];
    t.show(
      e,
      <>
        <div className="mb-1 font-bold">{p.date}</div>
        <TipRow k="当日のアポ" v={fmt(p.appointments)} />
        <TipRow k="累計（実績）" v={fmt(p.cumulative)} />
        <TipRow k="目標ペース" v={p.pace.toFixed(1)} />
        <TipRow k="差" v={`${p.cumulative - p.pace >= 0 ? "+" : ""}${(p.cumulative - p.pace).toFixed(1)}`} />
      </>,
    );
  };

  return (
    <div ref={t.ref} className="relative">
      <div className="mb-2 flex flex-wrap gap-4 text-xs" style={{ color: VIZ.ink2 }}>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: VIZ.series1 }} />
          アポ累計（実績）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: VIZ.target }} />
          目標ペース（月間目標を日割り）
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`アポ累計 ${last.cumulative} 件、目標ペース ${last.pace.toFixed(1)} 件`}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={L + iw} y1={y(v)} y2={y(v)} stroke={v === 0 ? VIZ.axis : VIZ.grid} strokeWidth={1} />
            <text x={L - 6} y={y(v)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill={VIZ.muted} style={{ fontVariantNumeric: "tabular-nums" }}>
              {fmt(v)}
            </text>
          </g>
        ))}
        {xLabels.map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill={VIZ.muted}>
            {md(points[i].date)}
          </text>
        ))}
        <path d={path("pace")} fill="none" stroke={VIZ.target} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <path d={path("cumulative")} fill="none" stroke={VIZ.series1} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(points.length - 1)} cy={y(last.cumulative)} r={4} fill={VIZ.series1} stroke={VIZ.surface} strokeWidth={2} />
        {!labelsCollide && (
          <>
            <text x={x(points.length - 1) + 8} y={y(last.cumulative)} dominantBaseline="middle" fontSize={12} fill={VIZ.ink} fontWeight={600}>
              実績 {fmt(last.cumulative)}
            </text>
            <text x={x(points.length - 1) + 8} y={y(last.pace)} dominantBaseline="middle" fontSize={12} fill={VIZ.ink2}>
              目標 {last.pace.toFixed(0)}
            </text>
          </>
        )}
        {hover != null && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={T + ih} stroke={VIZ.axis} strokeWidth={1} />
            <circle cx={x(hover)} cy={y(points[hover].pace)} r={4} fill={VIZ.target} stroke={VIZ.surface} strokeWidth={2} />
            <circle cx={x(hover)} cy={y(points[hover].cumulative)} r={4} fill={VIZ.series1} stroke={VIZ.surface} strokeWidth={2} />
          </g>
        )}
        <rect
          x={L}
          y={T}
          width={iw}
          height={ih}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => {
            setHover(null);
            t.hide();
          }}
        />
      </svg>
      {t.node}
    </div>
  );
}

/* ---------------------------- segmented bar ---------------------------- */

/** 構成比の帯（1本・高さ28px・各ブロック角丸4px・2pxの隙間）。凡例はブロック順。 */
export function SegmentedBar({ parts }: { parts: { label: string; value: number }[] }) {
  const t = useTip();
  const total = parts.reduce((a, p) => a + p.value, 0);
  if (!total) return <p className="text-xs" style={{ color: VIZ.muted }}>この期間の架電記録はありません</p>;
  return (
    <div ref={t.ref} className="relative">
      <div className="flex h-7 w-full gap-[2px]" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}件`).join("、")}>
        {parts.map((p, i) =>
          p.value > 0 ? (
            <div
              key={p.label}
              className="flex h-7 items-center overflow-hidden rounded px-1.5 text-[11px] font-semibold"
              style={{
                flexGrow: p.value,
                flexBasis: 0,
                background: VIZ.categorical[i % VIZ.categorical.length],
                color: VIZ.categorical[i] === "#eda100" ? VIZ.ink : "#ffffff",
              }}
              onMouseMove={(e) =>
                t.show(
                  e,
                  <>
                    <div className="mb-1 font-bold">{p.label}</div>
                    <TipRow k="件数" v={fmt(p.value)} />
                    <TipRow k="構成比" v={pct(p.value / total)} />
                  </>,
                )
              }
              onMouseLeave={t.hide}
            >
              {p.value / total >= 0.12 ? pct(p.value / total, 0) : ""}
            </div>
          ) : null,
        )}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" style={{ color: VIZ.ink2 }}>
        {parts.map((p, i) => (
          <li key={p.label} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: VIZ.categorical[i % VIZ.categorical.length] }} />
            {p.label}
          </li>
        ))}
      </ul>
      {t.node}
    </div>
  );
}
