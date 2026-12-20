import sharp from "sharp";

/**
 * 表示用に画像を縮小して WebP にする（元画像は assets/originals に残す前提）。
 * キャラ（正方形1254px・約3MB）→ 長辺768px・数百KB。サムネイル → 幅1600px。
 * 縮小に失敗したとき（壊れた画像・未対応形式）は元のまま返す。GIF はアニメの可能性があるので触らない。
 */
export async function shrinkForDisplay(data: Uint8Array, mime: string, kind: "char" | "thumb"): Promise<{ data: Uint8Array; mime: string }> {
  if (mime === "image/gif") return { data, mime };
  try {
    const img = sharp(data, { failOn: "none" }).rotate();
    const resized = kind === "char" ? img.resize(768, 768, { fit: "inside", withoutEnlargement: true }) : img.resize({ width: 1600, withoutEnlargement: true });
    const out = await resized.webp({ quality: 82 }).toBuffer();
    return out.length < data.length ? { data: new Uint8Array(out), mime: "image/webp" } : { data, mime };
  } catch {
    return { data, mime };
  }
}
