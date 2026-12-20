import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getBusiness } from "./businesses";
import { CAST } from "./cast";
import { listCharacters, saveCharacter, saveWorldArt } from "./crm";
import { STAFF } from "./staff";
import { shrinkForDisplay } from "./imageShrink";

/** 画像一括取込の共通処理（/import-art の画面と npm run import:art の両方で使う） */
export const MAX_CHAR_IMAGE = 3 * 1024 * 1024;
export const MAX_WORLD_ART = 5 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MIME_OF: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

export type ArtResult = { ok: true; label: string } | { ok: false; reason: string };

/** 1ファイルを取り込む。ファイル名は {ワールドID}_{役割ID} または {ワールドID}_thumb。理由つきで結果を返す。 */
export async function applyArtFile(name: string, mime: string, size: number, data: Uint8Array): Promise<ArtResult> {
  const m = name.toLowerCase().match(/^([a-z0-9]+)_([a-z]+)\.(png|jpe?g|webp|gif)$/);
  if (!m) return { ok: false, reason: `${name}（ファイル名が規則と違います。例: oa_scout.png / oa_thumb.png）` };
  const biz = getBusiness(m[1]);
  if (!biz) return { ok: false, reason: `${name}（ワールドID「${m[1]}」は登録されていません）` };
  if (!IMAGE_TYPES.includes(mime)) return { ok: false, reason: `${name}（画像形式が未対応です）` };

  if (m[2] === "thumb") {
    if (size > MAX_WORLD_ART) return { ok: false, reason: `${name}（5MBを超えています）` };
    const small = await shrinkForDisplay(data, mime, "thumb");
    saveWorldArt(biz.id, small.data, small.mime);
    return { ok: true, label: `${biz.short}のサムネイル` };
  }
  const st = STAFF.find((s) => s.id === m[2]);
  if (!st) return { ok: false, reason: `${name}（役割ID「${m[2]}」が不明です）` };
  if (size > MAX_CHAR_IMAGE) return { ok: false, reason: `${name}（3MBを超えています）` };
  const cast = CAST[biz.id]?.[st.id];
  const existing = listCharacters(biz.id).find((c) => c.replaces === st.id);
  saveCharacter(
    biz.id,
    {
      name: existing?.name || cast?.name || st.name,
      role: existing?.role || st.role,
      replaces: st.id,
      tagline: existing?.tagline || cast?.tagline || st.tagline,
      rarity: existing?.rarity ?? st.rarity,
      move: existing?.move || cast?.move || st.move,
      stage: existing?.stage || st.stage,
      task: existing?.task || st.task(biz),
      skills: existing && existing.skills.length > 0 ? existing.skills : st.skills,
      image: await shrinkForDisplay(data, mime, "char"),
    },
    existing?.id,
  );
  return { ok: true, label: `${biz.short}／${cast?.name || st.name}` };
}

/** フォルダ内の画像をまとめて取り込む（only を渡すと、そのワールドIDのファイルだけ）。 */
export async function importArtFolder(dir: string, only?: string[]): Promise<{ done: string[]; skipped: string[] }> {
  const done: string[] = [];
  const skipped: string[] = [];
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (!MIME_OF[ext]) continue;
    if (only && !only.includes(name.toLowerCase().split("_")[0])) continue;
    const buf = readFileSync(join(dir, name));
    const r = await applyArtFile(name, MIME_OF[ext], buf.length, new Uint8Array(buf));
    if (r.ok) done.push(r.label);
    else skipped.push(r.reason);
  }
  return { done, skipped };
}
