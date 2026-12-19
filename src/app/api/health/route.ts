import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "@/lib/db";
import { lastBackupInfo } from "@/lib/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let version: string | null = null;
function appVersion(): string {
  if (version === null) {
    try {
      version = String(JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version ?? "");
    } catch {
      version = "";
    }
  }
  return version;
}

type Row = Record<string, unknown>;

/**
 * 稼働確認（監視・外形チェック用）。秘密情報は返さない（件数・時刻・成否だけ）。
 * DB が開けないときは 503。
 */
export async function GET() {
  let db: "ok" | "err" = "ok";
  let lastCycle: { startedAt: string; finishedAt: string | null; ok: boolean } | null = null;
  try {
    const d = getDb();
    d.prepare("SELECT 1").get();
    const hasRuns = d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_runs'").get();
    if (hasRuns) {
      const r = d.prepare("SELECT started_at, finished_at, ok FROM agent_runs WHERE agent='cycle' ORDER BY started_at DESC LIMIT 1").get() as Row | undefined;
      if (r) lastCycle = { startedAt: String(r.started_at), finishedAt: r.finished_at ? String(r.finished_at) : null, ok: Number(r.ok) === 1 };
    }
  } catch {
    db = "err";
  }
  let lastBackup: { at: string; bytes: number } | null = null;
  try {
    const b = lastBackupInfo();
    if (b) lastBackup = { at: b.at, bytes: b.bytes };
  } catch {}
  const ok = db === "ok";
  return Response.json(
    { ok, version: appVersion(), uptimeSec: Math.round(process.uptime()), db, lastCycle, lastBackup },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
