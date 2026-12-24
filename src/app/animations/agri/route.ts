import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Keep the standalone preview and the authenticated app on the same set of scenes.
export async function GET() {
  const html = await readFile(join(process.cwd(), "animations/agri/index.html"), "utf8");
  const page = html
    .replace("../ship/gods.png", "/login/voyage/gods.png")
    .replace(/<iframe id="aboard"[^>]*><\/iframe>/, "")
    .replaceAll("../../public/login/voyage/index.html", "/login/voyage/index.html")
    .replace('href="#aboard"', 'href="/login/voyage/index.html"')
    .replace("getElementById('aboard').contentWindow", "getElementById('aboard')?.contentWindow")
    .replace("<body>", '<body><a href="/b/agri#lounge" style="position:fixed;z-index:30;top:8px;left:8px;background:#081626;padding:9px 14px;border-radius:12px">← 仕事場へ戻る</a>');
  return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
