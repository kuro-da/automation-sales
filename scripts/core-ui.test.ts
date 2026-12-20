/**
 * 社内UI（メディアブレインの世界）切り替えの試験（DB/外部送信なし）。
 *   npm run test:coreui
 * - CORE_UI 未設定・standard・不正値は標準UI、internal だけ社内UI
 * - 地図URL（CORE_MAP_URL）の検証と既定値
 * - 社内向けの文言・地図URLが、お客様にも配られるクライアント側コードに書かれていないこと
 * - 印刷では社内装飾を隠すこと
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { coreMapUrl, coreUiMode, coreWorld, DEFAULT_MAP_URL, worldCss } from "../src/lib/core-ui";

let passed = 0;
function step(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

step("未設定は標準UI", () => {
  assert.equal(coreUiMode({}), "standard");
  assert.equal(coreWorld({}), null);
});
step("standard は標準UI", () => assert.equal(coreWorld({ CORE_UI: "standard" }), null));
step("不正な値・大文字・URLっぽい値は標準UI", () => {
  for (const v of ["", "INTERNAL", "internal1", "1", "true", "?ui=internal", "internal;x"]) assert.equal(coreWorld({ CORE_UI: v }), null, v);
});
step("internal だけ社内UI（前後の空白は許容）", () => {
  for (const v of ["internal", " internal "]) {
    const w = coreWorld({ CORE_UI: v });
    assert.ok(w);
    assert.equal(w.area, "ship");
    assert.equal(w.region, "七福神の宝船");
    assert.equal(w.mapUrl, DEFAULT_MAP_URL);
    assert.equal(w.shipImage, "http://127.0.0.1:8780/assets/ship.webp");
  }
});
step("地図URL: LANの配備先を指定でき、ルートなら #atlas を補う", () => {
  assert.equal(coreMapUrl({ CORE_MAP_URL: "http://192.168.1.20:8780" }), "http://192.168.1.20:8780/#atlas");
  assert.equal(coreMapUrl({ CORE_MAP_URL: "https://core.example.local/#atlas" }), "https://core.example.local/#atlas");
  const w = coreWorld({ CORE_UI: "internal", CORE_MAP_URL: "http://192.168.1.20:8780/#atlas" });
  assert.equal(w?.shipImage, "http://192.168.1.20:8780/assets/ship.webp");
});
step("地図URL: 不正・危険なURLは既定に戻す", () => {
  for (const v of ["javascript:alert(1)", "file:///C:/x", "http://u:p@host/", "not a url", "   "]) assert.equal(coreMapUrl({ CORE_MAP_URL: v }), DEFAULT_MAP_URL, v);
});
step("印刷では社内装飾を出さない・画面だけに効かせる", () => {
  const css = worldCss(coreWorld({ CORE_UI: "internal" })!);
  assert.match(css, /@media print\{a\.mb-home\{display:none!important\}\}/);
  assert.match(css, /^\s*@media screen \{/);
  assert.match(css, /prefers-reduced-motion/);
});
step("クライアント側コードに社内向けの文言・地図URLを書かない", () => {
  for (const f of ["src/components/Shell.tsx", "src/components/Nav.tsx"]) {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    for (const word of ["七福神", "宝船", "8780", "atlas", "ship.webp", "automation-sales"]) assert.ok(!src.includes(word), `${f} に ${word}`);
  }
  // 社内UIの紋章・CSSはサーバー側（"use client" なし）
  for (const f of ["src/components/WorldBanner.tsx", "src/lib/core-ui.ts"]) {
    assert.ok(!readFileSync(join(process.cwd(), f), "utf8").includes('"use client"'), f);
  }
});

console.log(`core-ui: ${passed} 件 OK`);
