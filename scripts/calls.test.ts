/**
 * 架電（人の電話）の試験（外部送信なし・APIキーなし・使い捨てDB）。
 *   npm run test:calls
 * ブリーフ・優先キュー・不在の再架電上限・資料送付メール・アポ確認メール・二重送信・番号違いを検証する。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-calls-"));
process.env.DATABASE_PATH = join(dir, "calls.db");
process.env.APP_URL = "https://sales.example.test";
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";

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

// 月曜 10:30 JST（オフィスの推奨帯、飲食は帯の外）
const NOW = new Date("2026-12-21T01:30:00Z");
const PAST = new Date(NOW.getTime() - 3_600_000).toISOString();

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const inbox = await import("../src/lib/auto/inbox");
  const calls = await import("../src/lib/auto/calls");
  const { reviewDrafts, getReview } = await import("../src/lib/auto/reviewer");
  const { personalizeDrafts } = await import("../src/lib/auto/writer");
  const { getPersonalized } = await import("../src/lib/auto/wr-checks");

  store.saveSettings({ ...store.defaultSettings(), autoApprove: true });
  const base = { verified: "yes", score: 50 };
  const task = (leadId: string, due = PAST) => {
    const id = inbox.scheduleCallback(leadId, "【オープニング】テスト台本", due);
    assert.ok(id);
    return crm.listOutbox({ leadId }).find((o) => o.id === id)!;
  };

  console.log("架電の試験");

  await step("ブリーフ: 業種から時間帯、調査の根拠、これまでの接触、最後の結果が出る", () => {
    const l = crm.createLead({
      businessId: "oa",
      company: "焼肉ひかり亭",
      phone: "055-000-0001",
      email: "info@hikari-tei.example",
      meta: { ...base, rank: "A", type: "焼肉店", area: "山梨県", city: "甲府市", website: "https://hikari-tei.example", hook: "新店舗オープンで事務所を開設", fitReason: "複合機の入替時期" },
    });
    crm.runTick();
    const a1 = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey === "A1")!;
    crm.setOutboxStatus(a1.id, "sent");
    const cb = task(l.id);
    const r = calls.recordCallOutcome({ outboxId: cb.id, outcome: "callback", note: "店長は午後なら", scheduledAt: "2026-12-22T15:00", now: NOW });
    assert.ok(r.ok, r.message);
    const b = calls.buildCallBrief(crm.getLead(l.id)!, NOW);
    assert.equal(b.window.kind, "restaurant");
    assert.match(b.window.label, /14〜17時/);
    assert.equal(b.window.fitNow, 1, "10:30 は飲食の推奨帯の外");
    assert.equal(b.area, "山梨県 甲府市");
    assert.equal(b.website, "https://hikari-tei.example");
    assert.ok(b.fit.some((f) => f.includes("新店舗オープン")));
    assert.ok(b.fit.some((f) => f.includes("複合機の入替時期")));
    assert.ok(b.touches.some((t) => t.text.startsWith("メール送信")), JSON.stringify(b.touches));
    assert.equal(b.lastOutcome?.outcome, "callback");
    assert.match(b.lastOutcome!.note, /午後/);
    assert.match(b.bookingUrl, /\/book\//);
    const office = calls.buildCallBrief(crm.createLead({ businessId: "oa", company: "株式会社甲府事務機", meta: { type: "事務所" } }), NOW);
    assert.equal(office.window.kind, "office");
    assert.match(office.window.label, /10〜11時・13〜16時/);
    assert.equal(office.window.fitNow, 2);
  });

  await step("キュー: ランク順・約束の再架電を優先・未来の再架電と電話番号なしは除外・1リード1件", () => {
    const mk = (company: string, rank: string, extra: Record<string, string | number> = {}, phone = "03-0000-0000") =>
      crm.createLead({ businessId: "oa", company, phone, meta: { ...base, rank, type: "事務所", ...extra } });
    const s = mk("Sランク商事", "S");
    const a = mk("Aランク商事", "A");
    const c = mk("Cランク商事", "C");
    const promised = mk("約束商事", "C");
    const future = mk("未来商事", "S");
    const nophone = mk("番号なし商事", "S", {}, "");
    for (const l of [s, a, c, nophone]) task(l.id);
    task(s.id); // 同じリードに2件あっても1件だけ出る
    task(future.id, new Date(NOW.getTime() + 3_600_000).toISOString());
    const p1 = task(promised.id);
    calls.recordCallOutcome({ outboxId: p1.id, outcome: "callback", scheduledAt: "2026-12-21T09:00", now: new Date(NOW.getTime() - 2 * 3_600_000) });

    const q = calls.nextCalls({ now: NOW, limit: 100 });
    const ids = q.map((e) => e.lead.id);
    const pos = (id: string) => ids.indexOf(id);
    assert.ok(pos(s.id) >= 0 && pos(a.id) >= 0 && pos(c.id) >= 0);
    assert.ok(pos(s.id) < pos(a.id) && pos(a.id) < pos(c.id), q.map((e) => `${e.lead.company}:${e.priority}`).join(", "));
    assert.ok(pos(promised.id) >= 0 && pos(promised.id) < pos(c.id), "約束した再架電は同ランクより先");
    assert.equal(pos(future.id), -1, "未来の再架電は出ない");
    assert.equal(pos(nophone.id), -1, "電話番号なしは出ない");
    assert.equal(ids.filter((x) => x === s.id).length, 1);
    assert.ok(q.find((e) => e.lead.id === promised.id)!.reasons.includes("約束の再架電"));
    assert.ok(calls.queueSummary({ now: NOW }).noPhone >= 1);
  });

  await step("不在: 再架電は3回まで、4回目の不在で打ち切り", () => {
    const l = crm.createLead({ businessId: "oa", company: "不在がち工業", phone: "03-1111-1111", meta: { ...base, rank: "B" } });
    let cur = task(l.id);
    const made: (string | null | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      const r = calls.recordCallOutcome({ outboxId: cur.id, outcome: "absent", now: NOW });
      assert.ok(r.ok, r.message);
      made.push(r.callbackId);
      if (r.callbackId) {
        const next = crm.getOutboxItem(r.callbackId)!;
        assert.ok(next.dueAt > NOW.toISOString(), "再架電は先の日時");
        cur = next;
      }
    }
    assert.equal(made.filter(Boolean).length, 3);
    assert.equal(made[3] ?? null, null);
    assert.equal(calls.absentStreak(l.id), 4);
    const pending = crm.listOutbox({ leadId: l.id }).filter((o) => o.channel === "call" && (o.status === "draft" || o.status === "approved"));
    assert.equal(pending.length, 0);
  });

  await step("資料送付で継続 → 予約リンク入りのメール下書き（清書対象外）→ レビュー合格・自動承認、フォロー架電も予約", async () => {
    const l = crm.createLead({ businessId: "oa", company: "株式会社資料商会", contactName: "佐藤", phone: "03-2222-2222", email: "sato@shiryo.example", meta: { ...base, rank: "A" } });
    const t = task(l.id);
    const r = calls.recordCallOutcome({ outboxId: t.id, outcome: "materials", note: "比較資料が欲しい", now: NOW });
    assert.ok(r.ok && r.draftId && r.callbackId, r.message);
    const d = crm.getOutboxItem(r.draftId!)!;
    assert.match(d.stepKey, /^M-[0-9a-f]{8}$/);
    assert.equal(d.channel, "email");
    assert.equal(d.status, "draft");
    assert.equal(d.stage, "A");
    assert.match(d.body, /\/book\/[A-Za-z0-9._-]+/);
    assert.ok(d.body.includes("株式会社資料商会"));
    assert.equal(getPersonalized(d.id)?.mode, "template");
    await personalizeDrafts({ limit: 50 });
    assert.equal(crm.getOutboxItem(d.id)!.body, d.body, "ライターは書き換えない");
    await reviewDrafts({ limit: 100 });
    assert.equal(getReview(d.id)?.verdict, "pass", JSON.stringify(getReview(d.id)));
    assert.equal(crm.getOutboxItem(d.id)!.status, "approved");

    const f = crm.createLead({ businessId: "oa", company: "フォーム資料株式会社", phone: "03-3333-3333", meta: { ...base, contactForm: "https://form-shiryo.example/contact" } });
    const r2 = calls.recordCallOutcome({ outboxId: task(f.id).id, outcome: "materials", now: NOW });
    assert.equal(crm.getOutboxItem(r2.draftId!)!.channel, "form");
    const none = crm.createLead({ businessId: "oa", company: "連絡手段なし株式会社", phone: "03-4444-4444", meta: base });
    const r3 = calls.recordCallOutcome({ outboxId: task(none.id).id, outcome: "materials", now: NOW });
    assert.ok(r3.ok);
    assert.equal(r3.draftId ?? null, null);
  });

  await step("アポ獲得: 二重送信でも1回だけ計上、日時入りの確認メール下書きがレビュー合格", async () => {
    const l = crm.createLead({ businessId: "oa", company: "株式会社アポ物産", phone: "03-5555-5555", email: "a@appo.example", meta: { ...base, rank: "S" } });
    const before = store.countMonthAppointments("oa");
    const t = task(l.id);
    const input = { outboxId: t.id, outcome: "appointment", note: "総務部長", scheduledAt: "2026-12-22T10:00", now: NOW };
    const r1 = calls.recordCallOutcome(input);
    const r2 = calls.recordCallOutcome(input);
    assert.ok(r1.ok && r1.appointmentId, r1.message);
    assert.equal(r2.ok, false);
    assert.equal(r2.duplicate, true);
    assert.equal(store.countMonthAppointments("oa"), before + 1);
    assert.equal(calls.listCallLogs(l.id).length, 1, "架電ログも1件");
    assert.equal(crm.getLead(l.id)!.status, "appointed");
    const d = crm.getOutboxItem(r1.draftId!)!;
    assert.match(d.stepKey, /^AP-/);
    assert.match(d.body, /12月22日（火）10:00/);
    assert.equal(d.stage, "B");
    await reviewDrafts({ limit: 100 });
    assert.equal(getReview(d.id)?.verdict, "pass", JSON.stringify(getReview(d.id)));
  });

  await step("番号違い: 電話番号を消して meta.phoneInvalid、残りの架電タスクも取り下げ、キューに出ない", () => {
    const l = crm.createLead({ businessId: "oa", company: "番号違い株式会社", phone: "03-6666-6666", email: "x@wrong.example", meta: { ...base, rank: "S" } });
    const t1 = task(l.id);
    const t2 = task(l.id);
    const r = calls.recordCallOutcome({ outboxId: t1.id, outcome: "invalid", note: "別の会社につながった", now: NOW });
    assert.ok(r.ok, r.message);
    const after = crm.getLead(l.id)!;
    assert.equal(after.phone, "");
    assert.equal(after.meta.phoneInvalid, "03-6666-6666");
    assert.equal(crm.getOutboxItem(t2.id)!.status, "skipped");
    assert.equal(calls.nextCalls({ now: NOW, limit: 500 }).some((e) => e.lead.id === l.id), false);
    assert.equal(after.unsubscribed, false, "メールでは継続できる");
  });

  await step("入力検証: 不正な結果・日時・架電以外のタスクは記録しない", () => {
    const l = crm.createLead({ businessId: "oa", company: "検証株式会社", phone: "03-7777-7777", meta: base });
    const t = task(l.id);
    assert.equal(calls.recordCallOutcome({ outboxId: t.id, outcome: "bogus", now: NOW }).ok, false);
    assert.equal(calls.recordCallOutcome({ outboxId: t.id, outcome: "callback", scheduledAt: "2026-13-40T25:00", now: NOW }).ok, false);
    assert.equal(crm.getOutboxItem(t.id)!.status, "draft");
    assert.equal(calls.recordCallOutcome({ outboxId: "nope", outcome: "absent", now: NOW }).ok, false);
  });

  await step("AIスクリプト: キー無しでは生成せず null（テンプレ台本で架電できる）", async () => {
    const l = crm.createLead({ businessId: "oa", company: "台本株式会社", phone: "03-8888-8888", meta: base });
    assert.equal(await calls.aiCallScript(l.id), null);
    assert.equal(calls.getCachedScript(l.id), null);
  });

  console.log(`\n${passed} 件すべて合格`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
