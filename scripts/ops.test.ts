/**
 * 運用まわりの試験（使い捨てDB・外部送信なし）。
 *   npm run test:ops
 * - バックアップ: 開ける・行数が同じ・検査OK・世代の間引き（日次14＋週次8）・1日1回の自動バックアップ
 * - /api/health: GET を直接呼んで ok・秘密情報を含まない
 * - runTick の高速化: 旧実装（下にそのまま残してある）と作られる下書き・記録が完全に同じこと、5千件の速さ
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const dir = mkdtempSync(join(tmpdir(), "autosales-ops-"));
process.env.DATABASE_PATH = join(dir, "ops.db");
process.env.ANTHROPIC_API_KEY = "sk-ant-test-SECRET-should-not-leak";
process.env.APP_URL = "https://sales.example.test";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.LINE_ADD_FRIEND_URL = "https://lin.ee/opstest";
process.env.BOOKING_SECRET = "";
delete process.env.BACKUP_DIR;
delete process.env.BACKUP_DISABLED;
delete process.env.BACKUP_HOUR;

const DAY = 86_400_000;
let passed = 0;
async function step(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

type Row = Record<string, string | number | null>;

async function main() {
  const crm = await import("../src/lib/crm");
  const { getDb } = await import("../src/lib/db");
  const store = await import("../src/lib/auto/store");
  const backup = await import("../src/lib/backup");
  const { seedLeads } = await import("./ops/seed-leads");
  const { bookingUrl } = await import("../src/lib/auto/booking");
  const { lineLinkCode, isLineUserId, lineInviteText } = await import("../src/lib/auto/line");
  const { getBusiness, crossSellTargets } = await import("../src/lib/businesses");
  const { buildDraft, stepsFor } = await import("../src/lib/sequences");
  type Channel = import("../src/lib/businesses").Channel;
  type Lead = import("../src/lib/crm").Lead;

  console.log("運用まわりの試験");
  const db = getDb();
  store.autoDb();

  /* ------------------------------ 旧 runTick（比較用にそのまま残す） ------------------------------ */
  function oldPickChannel(primary: Channel, lead: Lead): Channel {
    if (primary === "line") {
      if (isLineUserId(lead.lineId) && !lead.meta.lineBlocked) return "line";
      if (lead.email.trim()) return "email";
      const f = String(lead.meta.contactForm ?? "").trim();
      if (f && !lead.meta.formBlocked) return "form";
      return "line";
    }
    if (primary !== "email" || lead.email.trim()) return primary;
    const form = String(lead.meta.contactForm ?? "").trim();
    if (form && !lead.meta.formBlocked) return "form";
    return primary;
  }
  function oldHash(str: string): number {
    let h = 0;
    for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h;
  }
  function oldRunTick(asOf: Date = new Date()): { created: number; leads: number } {
    const d = getDb();
    const active = (d.prepare("SELECT * FROM leads WHERE stage IN ('A','B','C') AND unsubscribed=0").all() as Row[]).map((r) => crm.getLead(String(r.id))!);
    let created = 0;
    for (const lead of active) {
      const biz = getBusiness(lead.businessId);
      if (!biz || lead.stage === "done") continue;
      const steps = stepsFor(lead.stage);
      const existing = new Set((d.prepare("SELECT step_key FROM outbox WHERE lead_id=?").all(lead.id) as Row[]).map((r) => String(r.step_key ?? "")));
      const base = new Date(lead.stageEnteredAt).getTime();
      const next = steps.find((st) => !existing.has(st.key) && base + st.dayOffset * DAY <= asOf.getTime());
      if (!next) continue;
      const channel: Channel = next.channel === "call" ? "call" : oldPickChannel(biz.primaryChannel, lead);
      const unreachable = channel === "form" && next.purpose !== "first_contact";
      let offer = undefined;
      if (next.stage === "C") {
        const targets = crossSellTargets(biz.id);
        const idx = steps.findIndex((x) => x.key === next.key);
        offer = targets[(idx + oldHash(lead.id)) % targets.length];
      }
      const bookingLink = next.stage !== "C" ? bookingUrl(lead.id, asOf) : undefined;
      const invite = biz.primaryChannel === "line" && (channel === "email" || channel === "form") && next.stage !== "C" ? lineInviteText(lead.id) : "";
      const draft = buildDraft({ business: biz, offer, company: lead.company, contactName: lead.contactName, step: next, channel, bookingLink, invite });
      const dueAt = new Date(base + next.dayOffset * DAY).toISOString();
      d.prepare(
        `INSERT INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
         VALUES (?,?,?,?,?,?,?,?, ?, ?, ?)`,
      ).run(randomUUID(), lead.id, next.key, next.stage, channel, offer?.id ?? null, draft.subject, draft.body, unreachable ? "skipped" : "draft", dueAt, asOf.toISOString());
      crm.logActivity(
        lead.id,
        unreachable ? `${next.key}「${next.label}」はメール未取得のためスキップ（フォーム送信は初回のみ）` : `${next.key}「${next.label}」のドラフトを生成`,
        asOf.toISOString(),
      );
      created++;
    }
    return { created, leads: active.length };
  }

  /* ------------------------------ runTick 同等性 ------------------------------ */
  const ids = seedLeads(db, 1500, new Date(), 7);
  // 予約リンクの鍵と LINE 連携コードは初回に作られて保存される（乱数）ので、比較の前に作っておく
  bookingUrl(ids[0]);
  for (const id of ids) lineLinkCode(id);

  const snapshot = () => ({
    outbox: new Set((db.prepare("SELECT id FROM outbox").all() as Row[]).map((r) => String(r.id))),
    acts: new Set((db.prepare("SELECT id FROM activities").all() as Row[]).map((r) => String(r.id))),
  });
  const createdSince = (before: ReturnType<typeof snapshot>) => {
    const out = (db.prepare("SELECT * FROM outbox").all() as Row[])
      .filter((r) => !before.outbox.has(String(r.id)))
      .map(({ id: _id, ...rest }) => JSON.stringify(rest))
      .sort();
    const acts = (db.prepare("SELECT * FROM activities").all() as Row[])
      .filter((r) => !before.acts.has(String(r.id)))
      .map(({ id: _id, ...rest }) => JSON.stringify(rest))
      .sort();
    return { out, acts };
  };

  await step("runTick: 旧実装と同じ下書き・記録を作る（時間を進めながら6回・ステージ変更あり）", () => {
    const now = Date.now();
    const offsets = [0, 3, 6, 10, 25, 65];
    let total = 0;
    for (const [i, off] of offsets.entries()) {
      const asOf = new Date(now + off * DAY);
      // 旧実装をトランザクション内で実行 → 結果を控えて巻き戻す
      const before = snapshot();
      db.exec("BEGIN");
      const rOld = oldRunTick(asOf);
      const old = createdSince(before);
      db.exec("ROLLBACK");
      assert.equal(snapshot().outbox.size, before.outbox.size, "巻き戻しできていない");
      // 新実装
      const rNew = crm.runTick(asOf);
      const neu = createdSince(before);
      assert.deepEqual(rNew, rOld, `件数が違う（${off}日後）`);
      assert.equal(neu.out.length, old.out.length);
      assert.deepEqual(neu.out, old.out, `outbox の中身が違う（${off}日後）`);
      assert.deepEqual(neu.acts, old.acts, `活動記録が違う（${off}日後）`);
      total += rNew.created;
      // 途中でステージを動かす（アポ・失注・成約・配信停止）
      if (i === 1) {
        ids.slice(0, 40).forEach((id) => crm.setStatus(id, "appointed"));
        ids.slice(40, 80).forEach((id) => crm.setStatus(id, "lost", { lostReason: "試験" }));
        ids.slice(80, 90).forEach((id) => crm.setStatus(id, "won"));
        ids.slice(90, 100).forEach((id) => crm.setUnsubscribed(id, true));
      }
    }
    assert.ok(total > 1500, `作成件数が少なすぎる: ${total}`);
    const kinds = new Set((db.prepare("SELECT DISTINCT channel || ':' || status AS k FROM outbox WHERE subject <> '既存'").all() as Row[]).map((r) => String(r.k)));
    for (const k of ["email:draft", "form:draft", "form:skipped", "line:draft", "call:draft"]) assert.ok(kinds.has(k), `${k} の下書きが試験に含まれていない`);
  });

  await step("runTick: 呼び出し側のトランザクション中でも動き、巻き戻せる", () => {
    const x = crm.createLead({ businessId: "oa", company: "トランザクション試験", email: "tx@ops.example" });
    db.exec("DELETE FROM outbox WHERE lead_id='" + x.id + "'");
    db.exec("BEGIN");
    const r = crm.runTick();
    assert.ok(r.created >= 1);
    assert.equal(db.isTransaction, true, "呼び出し側のトランザクションを勝手に閉じた");
    db.exec("ROLLBACK");
    assert.equal((db.prepare("SELECT COUNT(*) AS c FROM outbox WHERE lead_id=?").get(x.id) as Row).c, 0);
    crm.runTick();
    assert.equal(db.isTransaction, false);
    assert.equal((db.prepare("SELECT COUNT(*) AS c FROM outbox WHERE lead_id=? AND step_key='A1'").get(x.id) as Row).c, 1);
  });

  await step("runTick: 5,000件を素早く処理（旧実装は 1件ずつのコミットで十数秒）", () => {
    db.exec("DELETE FROM outbox; DELETE FROM activities; DELETE FROM leads;");
    seedLeads(db, 5000, new Date(), 99);
    const t0 = performance.now();
    const r = crm.runTick();
    const ms = performance.now() - t0;
    console.log(`    5,000件: ${ms.toFixed(0)}ms（作成 ${r.created}）`);
    assert.ok(r.created > 3000);
    assert.ok(ms < 5000, `遅すぎる: ${ms.toFixed(0)}ms`);
  });

  /* ------------------------------ バックアップ ------------------------------ */
  const counts = (d: DatabaseSync) => {
    const tables = (d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Row[]).map((r) => String(r.name));
    return Object.fromEntries(tables.map((t) => [t, Number((d.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get() as Row).c)]));
  };

  let firstBackup = "";
  await step("バックアップ: 動作中のDBを丸ごとコピーし、単体で開けて行数が同じ", async () => {
    await store.recordRun("cycle", "", async () => ({ ok: true, count: 1, summary: "試験サイクル" }));
    const at = new Date(2026, 11, 19, 3, 5);
    const r = await backup.backupDatabase({ now: at });
    firstBackup = r.path;
    assert.equal(r.file, "portal-20261219-0305.db");
    assert.equal(r.path, join(dir, "backups", "portal-20261219-0305.db"));
    assert.ok(existsSync(join(dir, "backups", ".gitignore")));
    const names = readdirSync(join(dir, "backups"));
    assert.ok(!names.some((n) => n.endsWith(".partial") || n.endsWith("-wal") || n.endsWith("-shm")), `余計なファイル: ${names}`);
    const copy = new DatabaseSync(r.path, { readOnly: true });
    try {
      const a = counts(db);
      const b = counts(copy);
      assert.deepEqual(b, a);
      assert.ok(a.leads >= 5000 && a.outbox > 3000);
      assert.equal(String(Object.values(copy.prepare("PRAGMA integrity_check").get() as Row)[0]), "ok");
      assert.equal(String(Object.values(copy.prepare("PRAGMA journal_mode").get() as Row)[0]), "delete");
    } finally {
      copy.close();
    }
  });

  await step("バックアップの間引き: 日ごとの最新を14日分＋週ごとの最新を8週分だけ残す", () => {
    const rdir = join(dir, "rotation");
    mkdirSync(rdir);
    const base = new Date(2026, 11, 19, 12, 0); // 2026-12-19（土）
    const made: string[] = [];
    for (let day = 0; day < 120; day++) {
      for (const h of [3, 15]) {
        const at = new Date(base.getFullYear(), base.getMonth(), base.getDate() - day, h, 7);
        const name = backup.backupFileName(at);
        writeFileSync(join(rdir, name), "x");
        made.push(name);
      }
    }
    writeFileSync(join(rdir, "memo.txt"), "触らない");
    writeFileSync(join(rdir, "portal-manual.db"), "触らない");
    const plan = backup.planRotation(backup.listBackups(rdir));
    const removed = backup.rotateBackups(rdir);
    const left = readdirSync(rdir).filter((n) => /^portal-\d{8}-\d{4}\.db$/.test(n)).sort();
    assert.equal(removed.length, made.length - left.length);
    assert.equal(plan.keep.length, left.length);
    // 直近14日はそれぞれ 15:07 の分（その日の最新）だけ
    for (let day = 0; day < 14; day++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - day);
      assert.ok(left.includes(backup.backupFileName(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 15, 7))), `day-${day} の最新が無い`);
      assert.ok(!left.includes(backup.backupFileName(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 3, 7))), `day-${day} の古い方が残っている`);
    }
    // 週次: 月曜はじまりの週ごとに最新（=日曜 15:07、今週は土曜）を8週分
    const weekly = left.filter((n) => {
      const m = /^portal-(\d{4})(\d{2})(\d{2})/.exec(n)!;
      const d = new Date(+m[1], +m[2] - 1, +m[3]);
      return base.getTime() - d.getTime() > 14 * DAY;
    });
    for (const n of weekly) {
      const m = /^portal-(\d{4})(\d{2})(\d{2})-(\d{4})/.exec(n)!;
      assert.equal(new Date(+m[1], +m[2] - 1, +m[3]).getDay(), 0, `${n} は週の最新（日曜）ではない`);
      assert.equal(m[4], "1507");
    }
    const oldest = left[0];
    const oldestDate = /^portal-(\d{4})(\d{2})(\d{2})/.exec(oldest)!;
    const ageDays = (base.getTime() - new Date(+oldestDate[1], +oldestDate[2] - 1, +oldestDate[3]).getTime()) / DAY;
    assert.ok(ageDays > 40 && ageDays < 8 * 7, `最も古い週次が想定外: ${oldest}`);
    assert.equal(left.length, 14 + weekly.length);
    // 週次＋日次の重なりを含めて、ちょうど8週がカバーされている
    const weeks = new Set(plan.keep.map((f) => {
      const m = new Date(f.at.getFullYear(), f.at.getMonth(), f.at.getDate());
      m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
      return m.toDateString();
    }));
    assert.equal(weeks.size, 8);
    assert.ok(existsSync(join(rdir, "memo.txt")) && existsSync(join(rdir, "portal-manual.db")), "形式外のファイルを消した");
  });

  await step("1日1回の自動バックアップ: 3時前は何もしない・その日の初回だけ作る", async () => {
    rmSync(firstBackup, { force: true });
    const early = await backup.maybeDailyBackup(new Date(2026, 11, 20, 2, 50));
    assert.equal(early, null);
    const first = await backup.maybeDailyBackup(new Date(2026, 11, 20, 3, 0));
    assert.ok(first && first.ok, "作られなかった");
    const again = await backup.maybeDailyBackup(new Date(2026, 11, 20, 9, 0));
    assert.equal(again, null, "同じ日に2回作った");
    process.env.BACKUP_DISABLED = "1";
    assert.equal(await backup.maybeDailyBackup(new Date(2026, 11, 21, 4, 0)), null);
    delete process.env.BACKUP_DISABLED;
    const next = await backup.maybeDailyBackup(new Date(2026, 11, 21, 4, 0));
    assert.ok(next && next.ok);
    assert.equal(backup.lastBackupInfo()!.file, "portal-20261221-0400.db");
  });

  /* ------------------------------ /api/health ------------------------------ */
  await step("/api/health: ok・バージョン・DB・最終サイクル・最終バックアップを返し、秘密情報を含まない", async () => {
    const { GET } = await import("../src/app/api/health/route");
    const res = await GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const text = await res.text();
    const j = JSON.parse(text);
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    assert.equal(j.ok, true);
    assert.equal(j.db, "ok");
    assert.equal(j.version, pkg.version);
    assert.equal(typeof j.uptimeSec, "number");
    assert.equal(j.lastCycle.ok, true);
    assert.ok(j.lastCycle.startedAt);
    assert.ok(j.lastBackup && j.lastBackup.at && j.lastBackup.bytes > 0);
    assert.deepEqual(Object.keys(j).sort(), ["db", "lastBackup", "lastCycle", "ok", "uptimeSec", "version"]);
    assert.ok(!text.includes("SECRET") && !text.includes(dir.replace(/\\/g, "\\\\")) && !text.includes("ops.db"), "秘密・パスを含んでいる");
  });

  console.log(`\n${passed} 件すべて合格`);
}

main()
  .then(async () => {
    // DB を閉じてから一時フォルダを消す
    const { getDb } = await import("../src/lib/db");
    getDb().close();
    rmSync(dir, { recursive: true, force: true });
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
