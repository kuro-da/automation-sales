import { ImportError, MAX_BYTES, parseFile, stageUpload } from "@/lib/auto/importer";

export const runtime = "nodejs";

/**
 * ファイルを受け取り、読み取った表をサーバー側に一時保存して stageId を返す。
 * Server Action は本文1MBまでのため、10MBまで受けられる Route Handler で受ける。
 */
export async function POST(req: Request) {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES + 64 * 1024) return Response.json({ error: "ファイルが大きすぎます（上限 10MB）" }, { status: 413 });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "ファイルを受け取れませんでした" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "ファイルを選んでください" }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "ファイルが大きすぎます（上限 10MB）" }, { status: 413 });
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const table = await parseFile(buf, file.name);
    if (table.rows.length === 0) return Response.json({ error: "見出し行の下にデータがありません" }, { status: 400 });
    const stageId = stageUpload(table, file.name);
    return Response.json({ stageId, rows: table.rows.length, encoding: table.encoding });
  } catch (e) {
    const msg = e instanceof ImportError ? e.message : `読み取りに失敗しました: ${(e as Error).message}`;
    return Response.json({ error: msg }, { status: 400 });
  }
}
