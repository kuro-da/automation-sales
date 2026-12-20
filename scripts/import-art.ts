/**
 * assets/import の画像を DB に取り込む（画面の「assets/import から取り込む」と同じ処理。ログイン不要の手元用）。
 * 使い方: npm run import:art -- web food meat   （ワールドID省略で全部）
 */
import { join } from "node:path";
import { importArtFolder } from "../src/lib/artImport";

async function main() {
  const only = process.argv.slice(2).filter(Boolean);
  const { done, skipped } = await importArtFolder(join(process.cwd(), "assets", "import"), only.length ? only : undefined);
  console.log(`取り込み完了：${done.length}件`);
  for (const d of done) console.log("  ✓", d);
  for (const s of skipped) console.log("  ✗", s);
  if (skipped.length) process.exitCode = 1;
}

void main();
