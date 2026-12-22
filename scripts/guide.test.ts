/**
 * 使い方ガイドの試験（ファイルを読むだけ・DB/外部送信なし）。
 *   npm run test:guide
 * - /guide（src/app/guide/*.tsx|ts）と docs/使い方ガイド.md の中の画面リンクが、実在する画面・API に対応しているか
 * - docs/使い方ガイド.md があり、10章の見出しがそろっているか
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const APP = join(ROOT, "src", "app");
const GUIDE_DIR = join(APP, "guide");
const MD = join(ROOT, "docs", "使い方ガイド.md");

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

/** src/app 以下の page.tsx / route.ts から、ルートの区切り配列を作る（(group) は除き、[x] は動的） */
function routes(): string[][] {
  const out: string[][] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/^(page\.(tsx|ts|jsx|js)|route\.(ts|js))$/.test(name)) {
        const rel = relative(APP, dir);
        out.push(rel ? rel.split(sep).filter((seg) => !/^\(.*\)$/.test(seg)) : []);
      }
    }
  };
  walk(APP);
  return out;
}

const ROUTES = routes();

function routeExists(path: string): boolean {
  const segs = path.replace(/\/+$/, "").split("/").filter(Boolean);
  return ROUTES.some(
    (r) =>
      r.length === segs.length &&
      r.every((seg, i) => (/^\[\[?\.\.\./.test(seg) ? true : /^\[.+\]$/.test(seg) ? segs[i].length > 0 : seg === segs[i])),
  ) || ROUTES.some((r) => r.length > 0 && /^\[\[?\.\.\./.test(r[r.length - 1]) && r.slice(0, -1).every((seg, i) => seg === segs[i]));
}

/** TSX/TS の href="/…"・href: "/…"・{ href: "/…" }・["/…", "…"]（リンク一覧の配列） */
function linksInCode(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/\bhref\s*[:=]\s*\{?\s*["'`](\/[^"'`#?\s]*)/g)) out.add(m[1]);
  for (const m of src.matchAll(/\[\s*"(\/[^"#?\s]*)"\s*,\s*"[^"]*"\s*\]/g)) out.add(m[1]);
  return [...out];
}

/** Markdown の [文字](/…) と `/api/…` 形式のパス */
function linksInMarkdown(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/\]\((\/[^)#?\s]*)\)/g)) out.add(m[1]);
  for (const m of src.matchAll(/`(\/api\/[a-z0-9/_-]+)`/g)) out.add(m[1]);
  return [...out];
}

const guideFiles = readdirSync(GUIDE_DIR).filter((f) => /\.(tsx|ts)$/.test(f));

step("/guide の画面が存在する", () => {
  assert.ok(existsSync(join(GUIDE_DIR, "page.tsx")));
  assert.ok(routeExists("/guide"));
});

step("ルート判定の自己確認（動的な区切り・存在しないパス）", () => {
  assert.ok(routeExists("/"));
  assert.ok(routeExists("/b/oa"));
  assert.ok(routeExists("/book/abc"));
  assert.ok(routeExists("/api/orders/webhook"));
  assert.ok(!routeExists("/no-such-page"));
  assert.ok(!routeExists("/autopilot/no-such"));
});

step("ガイド（アプリ版）のリンクがすべて実在する画面", () => {
  const all: string[] = [];
  for (const f of guideFiles) {
    const links = linksInCode(readFileSync(join(GUIDE_DIR, f), "utf8"));
    for (const l of links) {
      all.push(l);
      assert.ok(routeExists(l), `${f}: ${l} に対応する画面がありません`);
    }
  }
  assert.ok(all.length >= 30, `リンクが少なすぎます（${all.length}件）。抽出の正規表現を確認`);
});

step("左メニューと司令室から /guide へのリンクがある", () => {
  const nav = readFileSync(join(ROOT, "src", "components", "Nav.tsx"), "utf8");
  assert.ok(/href:\s*"\/guide",\s*label:\s*"使い方"/.test(nav), "Nav に「使い方」がありません");
  const ap = readFileSync(join(APP, "autopilot", "page.tsx"), "utf8");
  assert.ok(ap.includes('["/guide", "使い方ガイド"]'), "司令室のリンク列に「使い方ガイド」がありません");
  // 左メニューの各項目が「画面ごとの説明」に載っている
  const screens = readFileSync(join(GUIDE_DIR, "screens.ts"), "utf8");
  for (const m of nav.matchAll(/\{\s*href:\s*"(\/[^"]*)",\s*label:/g)) {
    assert.ok(screens.includes(`href: "${m[1]}"`), `画面ごとの説明に ${m[1]} がありません`);
  }
});

step("docs/使い方ガイド.md があり、10章の見出しがそろっている", () => {
  assert.ok(existsSync(MD), "docs/使い方ガイド.md がありません");
  const md = readFileSync(MD, "utf8").replaceAll("\r\n", "\n");
  const headings = [
    "1. このアプリでできること",
    "2. ゴール（何を成果とするか）",
    "3. はじめにやること（1回だけ）",
    "4. 毎日やること（10分）",
    "5. 毎週やること",
    "6. 画面ごとの説明",
    "7. アポを他のアプリで管理する",
    "8. 勝手に送られないための安全装置",
    "9. 困ったとき（よくある質問）",
    "10. 用語集",
  ];
  for (const h of headings) assert.ok(md.includes(`\n## ${h}\n`), `見出し「## ${h}」がありません`);
  // アプリ版の目次も同じ10章
  const page = readFileSync(join(GUIDE_DIR, "page.tsx"), "utf8");
  for (const h of headings) assert.ok(page.includes(`"${h.replace(/^\d+\. /, "")}"`), `アプリ版の目次に「${h}」がありません`);
});

step("docs/使い方ガイド.md のリンクがすべて実在する画面", () => {
  const links = linksInMarkdown(readFileSync(MD, "utf8"));
  assert.ok(links.length >= 30, `リンクが少なすぎます（${links.length}件）`);
  for (const l of links) assert.ok(routeExists(l), `使い方ガイド.md: ${l} に対応する画面がありません`);
});

console.log(`\nguide: ${passed} 件すべて合格`);
