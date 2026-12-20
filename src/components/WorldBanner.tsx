import type { CoreWorld } from "@/lib/core-ui";

/**
 * 社内UIの「世界地図へ戻る」紋章（サーバーコンポーネント）。CORE_UI=internal のときだけ layout から渡される。
 * 七福神の宝船: 深紅の帆・金の船体・3本の黒旗すべてに白い mb。
 */
export function ShipEmblem() {
  const flag = (x: number) => (
    <g key={x}>
      <line x1={x} y1="4" x2={x} y2="26" stroke="#e9c77f" strokeWidth="1.2" />
      <rect x={x} y="3" width="9" height="6" fill="#0b0b0f" stroke="#e9c77f" strokeWidth=".4" />
      <text x={x + 4.5} y="7.6" fill="#fff" fontSize="4.6" fontWeight="700" fontFamily="Arial,sans-serif" textAnchor="middle">mb</text>
    </g>
  );
  return (
    <svg viewBox="0 0 48 40" aria-hidden="true">
      {[10, 22, 34].map(flag)}
      <path d="M11 11h9l-1 13h-8z M23 10h10l-1 14h-9z M35 12h8l-2 12h-6z" fill="#b3202c" stroke="#e9c77f" strokeWidth=".6" />
      <path d="M3 27h42l-5 8H8z" fill="#d4a24c" stroke="#fff2b9" strokeWidth=".8" />
      <path d="M8 31h32" stroke="#8a5a1c" strokeWidth=".8" />
      <path d="M2 38c4-2 8 2 12 0s8 2 12 0 8 2 12 0 6 2 8 0" fill="none" stroke="#7fb4c8" strokeWidth="1" />
    </svg>
  );
}

export function WorldBanner({ world }: { world: CoreWorld }) {
  return (
    <>
      <ShipEmblem />
      <span className="mb-txt">
        <b>{world.region}</b>
        <small>{world.app}</small>
        <span className="mb-back">✦ 世界地図へ戻る</span>
      </span>
    </>
  );
}
