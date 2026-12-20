/**
 * 全ワールド共通のボス（AI社員6役のさらに上でチームを率いる）。
 * 画像の元は assets/originals/boss_hikari.png、表示用は public/staff/boss-hikari.webp（768px に縮小）。
 */
export const BOSS = {
  name: "ヒカリ",
  title: "BOSS",
  role: "全ワールドの総大将",
  tagline: "月の光で、全員の道を照らす。",
  move: "月光の采配",
  image: "/staff/boss-hikari.webp",
} as const;
