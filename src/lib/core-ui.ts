/**
 * 社内向け「メディアブレインの世界」表示の切り替え（サーバー側だけで判定）。
 *
 * - CORE_UI=internal のときだけ社内UI。未設定・standard・それ以外の値はすべて標準UI（お客様向けの今の画面のまま）。
 *   URLパラメーターやブラウザ保存値では切り替わらない。
 * - CORE_MAP_URL … 「世界地図へ戻る」の行き先（既定 http://127.0.0.1:8780/#atlas）。別端末・LANでは実際の配備先を入れる。
 *   http/https 以外・認証情報付き・壊れたURLは既定に戻す。
 * - 宝船の背景画は Core-system の配信（<地図のオリジン>/assets/ship.webp）を使う。取れないときは CSS のグラデーションのまま。
 * 業務ロジック・データ・権限は共通。ここは見た目とナビゲーションだけ。
 */

export const DEFAULT_MAP_URL = "http://127.0.0.1:8780/#atlas";

export type CoreWorld = {
  area: "ship";
  /** 地域名 */
  region: string;
  /** 正式な機能名 */
  app: string;
  mapUrl: string;
  shipImage: string;
};

type Env = Record<string, string | undefined>;

export function coreUiMode(env: Env = process.env): "internal" | "standard" {
  return env.CORE_UI?.trim() === "internal" ? "internal" : "standard";
}

export function coreMapUrl(env: Env = process.env): string {
  const raw = env.CORE_MAP_URL?.trim();
  if (!raw) return DEFAULT_MAP_URL;
  try {
    const u = new URL(raw);
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return DEFAULT_MAP_URL;
    if (!u.hash && (u.pathname === "/" || u.pathname === "")) u.hash = "atlas";
    return u.toString();
  } catch {
    return DEFAULT_MAP_URL;
  }
}

/** 社内UIの設定。標準UIなら null（お客様向けの配信物には何も足さない）。 */
export function coreWorld(env: Env = process.env): CoreWorld | null {
  if (coreUiMode(env) !== "internal") return null;
  const mapUrl = coreMapUrl(env);
  return {
    area: "ship",
    region: "七福神の宝船",
    app: "新規開拓（automation-sales）",
    mapUrl,
    shipImage: new URL("/assets/ship.webp", mapUrl).toString(),
  };
}

/**
 * 社内UIの見た目。サーバーで <style> として埋め込むので、標準UIのJS/CSSの配布物には入らない。
 * 画面（screen）だけに効かせ、印刷には出さない。表・入力欄には背景画を重ねない（ヘッダー/サイドバーのみ）。
 */
export function worldCss(world: CoreWorld): string {
  const img = JSON.stringify(world.shipImage);
  return `
@media screen {
[data-world]{--mb-night:#101d34;--mb-gold:#ffdb98;--mb-ivory:#fff4d8;--mb-crimson:#9b1b25;--mb-line:#c09b57}
[data-world] main :is(h1,h2){font-family:"Yu Mincho","YuMincho","Hiragino Mincho ProN","Noto Serif JP",serif;letter-spacing:.03em}
[data-world] aside.mb-side{background:var(--mb-night);border-right:1px solid var(--mb-line);color:#e1e6f0}
[data-world] aside.mb-side nav a[aria-current=page]{background:#304463;color:var(--mb-gold)}
[data-world] aside.mb-side .mb-logo{background:linear-gradient(135deg,#fff2b9,#c49247);color:var(--mb-night);box-shadow:none}
a.mb-home{position:relative;display:flex;flex-shrink:0;align-items:center;gap:10px;margin:12px 12px 0;padding:10px 12px;min-height:48px;
 border:1px solid var(--mb-line);border-radius:10px;color:var(--mb-ivory);text-decoration:none;overflow:hidden;
 background:linear-gradient(100deg,#101d34f2 35%,#5a1016b3),url(${img}) right center/cover,linear-gradient(120deg,#101d34,#6d141c)}
a.mb-home:hover{border-color:var(--mb-gold)}
a.mb-home:focus-visible{outline:2px solid var(--mb-gold);outline-offset:2px}
a.mb-home svg{flex-shrink:0;width:40px;height:34px}
a.mb-home .mb-txt{display:flex;flex-direction:column;line-height:1.25;min-width:0;text-shadow:0 1px 3px #000}
a.mb-home b{font:700 16px "Yu Mincho","YuMincho","Hiragino Mincho ProN",serif;letter-spacing:.06em;color:var(--mb-gold)}
a.mb-home small{font-size:11px;color:var(--mb-ivory)}
a.mb-home .mb-back{font-size:11px;color:#f0e4cd}
a.mb-home.mb-float{position:fixed;z-index:60;left:auto;right:12px;bottom:12px;margin:0;box-shadow:0 6px 20px #0008}
a.mb-home.mb-float{min-height:0;padding:5px 10px;gap:6px}a.mb-home.mb-float svg{width:26px;height:22px}a.mb-home.mb-float b{font-size:13px}a.mb-home.mb-float small{display:none}
@media(max-width:1023px){a.mb-home{margin:8px 12px 0;min-height:40px;padding:6px 10px}a.mb-home svg{width:30px;height:26px}a.mb-home b{font-size:14px}}
@media(prefers-reduced-motion:reduce){[data-world] *{transition:none!important}}
}
@media print{a.mb-home{display:none!important}}
`;
}
