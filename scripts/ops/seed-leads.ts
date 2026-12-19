/**
 * 性能測定・試験用に大量のリードを直接 SQL で作る（使い捨てDB専用。本番DBには使わない）。
 * 事業・ステージ・連絡手段（メール／フォーム／LINE）・配信停止・既存の下書きをばらつかせる。
 */
import type { DatabaseSync } from "node:sqlite";

const DAY = 86_400_000;
const BIZ = ["agency", "sports", "oa", "web", "food", "meat", "war", "unknown-biz"];

/** 再現性のある疑似乱数（mulberry32） */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedLeads(db: DatabaseSync, n: number, now = new Date(), seed = 42): string[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const hex = (len: number) => Array.from({ length: len }, () => Math.floor(r() * 16).toString(16)).join("");
  const insLead = db.prepare(
    `INSERT INTO leads (id, business_id, company, contact_name, email, phone, line_id, source, status, stage, stage_entered_at, notes, lost_reason, created_at, meta, unsubscribed)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const insOut = db.prepare(
    `INSERT INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
     VALUES (?,?,?,?,?,NULL,'既存','既存','sent',?,?)`,
  );
  const ids: string[] = [];
  db.exec("BEGIN");
  try {
    for (let i = 0; i < n; i++) {
      const id = `bench-${seed}-${String(i).padStart(6, "0")}-${hex(8)}`;
      ids.push(id);
      const biz = r() < 0.02 ? "unknown-biz" : pick(BIZ.slice(0, 7));
      const x = r();
      const stage = x < 0.6 ? "A" : x < 0.8 ? "B" : x < 0.95 ? "C" : "done";
      const status = stage === "A" ? "new" : stage === "B" ? (r() < 0.5 ? "appointed" : "negotiating") : stage === "C" ? "lost" : "won";
      const hasEmail = r() < 0.5;
      const meta: Record<string, string | number> = { verified: "yes" };
      if (!hasEmail && r() < 0.6) meta.contactForm = `https://co${i}.example/contact`;
      if (r() < 0.1) meta.formBlocked = "captcha";
      const ly = r();
      const lineId = ly < 0.15 ? `U${hex(32)}` : ly < 0.25 ? `@line${i}` : "";
      if (r() < 0.05) meta.lineBlocked = 1;
      const entered = new Date(now.getTime() - Math.floor(r() * 70 * DAY)).toISOString();
      insLead.run(
        id, biz, `株式会社ベンチ${i}`, r() < 0.5 ? `担当${i}` : "", hasEmail ? `u${i}@bench.example` : "",
        r() < 0.5 ? "03-0000-0000" : "", lineId, "bench", status, stage, entered, "", "", entered,
        JSON.stringify(meta), r() < 0.05 ? 1 : 0,
      );
      // 一部は既にいくつかのステップを送信済みにしておく
      const done = stage === "A" ? ["A1", "A2"] : stage === "B" ? ["B1", "B2"] : stage === "C" ? ["C1"] : [];
      const k = Math.floor(r() * (done.length + 1));
      for (const key of done.slice(0, k)) insOut.run(`o-${id}-${key}`, id, key, key[0], "email", entered, entered);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return ids;
}
