import { readFile } from "node:fs/promises";
import path from "node:path";
import { SHOT_DIR } from "@/lib/auto/form/engine";

export const runtime = "nodejs";

/** フォーム送信時のスクリーンショット（data/form-shots/<id>.png）。id は英数字とハイフンのみ。 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) return new Response("bad id", { status: 400 });
  const file = path.resolve(SHOT_DIR, `${id}.png`);
  if (path.dirname(file) !== path.resolve(SHOT_DIR)) return new Response("bad id", { status: 400 });
  try {
    const buf = await readFile(file);
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
