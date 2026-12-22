/**
 * 分析・A/Bテスト・学習ループの試験（外部送信なし・APIキーなし・使い捨てDB）。
 *   npm run test:analytics
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const dir = mkdtempSync(join(tmpdir(), "autosales-analytics-"));
process.env.DATABASE_PATH = join(dir, "analytics.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";

const DAY = 86_400_000;
const HOUR = 3_600_000;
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

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const { getDb } = await import("../src/lib/db");
  const analytics = await import("../src/lib/auto/analytics");
  const exps = await import("../src/lib/auto/experiments");
  const learning = await import("../src/lib/auto/learning");
  const { personalizeDrafts } = await import("../src/lib/auto/writer");

  store.autoDb();
  const db = getDb();
  const iso = (t: number) => new Date(t).toISOString();

  const addSent = (leadId: string, stepKey: string, channel: string, at: number) => {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at, sent_at) VALUES (?,?,?, 'A', ?, NULL, 's', 'b', 'sent', ?, ?, ?)",
    ).run(id, leadId, stepKey, channel, iso(at), iso(at), iso(at));
    return id;
  };
  const addReply = (leadId: string, at: number, intent = "interested_question") =>
    db
      .prepare("INSERT INTO inbound_messages (id, message_id, lead_id, channel, received_at, intent, created_at) VALUES (?,?,?, 'email', ?, ?, ?)")
      .run(randomUUID(), randomUUID(), leadId, iso(at), intent, iso(at));
  const addCall = (leadId: string, outcome: string, at: number) =>
    db.prepare("INSERT INTO call_logs (id, lead_id, outcome, note, created_at) VALUES (?,?,?, '', ?)").run(randomUUID(), leadId, outcome, iso(at));
  const addAppt = (leadId: string, businessId: string, at: number, status = "scheduled") =>
    db
      .prepare("INSERT INTO appointments (id, lead_id, business_id, source, scheduled_at, status, notes, created_at) VALUES (?,?,?, 'manual', NULL, ?, '', ?)")
      .run(randomUUID(), leadId, businessId, status, iso(at));

  console.log("分析・A/Bテスト・学習ループ試験");

  /* ------------------------------ funnel & attribution ------------------------------ */
  // 期間: 2026-11-01〜2026-11-30（JST）
  const P = analytics.resolvePeriod({ kind: "custom", from: "2026-11-01", to: "2026-11-30" });
  const t0 = Date.parse("2026-11-02T01:00:00Z"); // JST 10時（月曜）
  const mk = (company: string, meta: Record<string, string | number>, at = t0) =>
    crm.createLead({ businessId: "web", company, email: `${randomUUID().slice(0, 6)}@x.example`, meta, at: iso(at) });

  const L1 = mk("A社", { verified: "yes", type: "歯科医院", area: "山梨県", city: "甲府市", rank: "A", importJob: "job-1" });
  const L2 = mk("B社", { verified: "yes", type: "歯科医院", area: "東京都", city: "新宿区", rank: "B" });
  const L3 = mk("C社", { verified: "no", type: "美容室", area: "山梨県" });
  const L4 = mk("D社", { verified: "yes", type: "美容室", area: "山梨県", rank: "A" });
  mk("旧リード", { verified: "yes" }, Date.parse("2026-10-01T00:00:00Z")); // 期間外

  addSent(L1.id, "A1", "email", t0); // 10時JST
  addSent(L1.id, "A2", "form", t0 + 2 * DAY + 4 * HOUR); // 14時JST
  addReply(L1.id, t0 + 3 * DAY);
  addAppt(L1.id, "web", t0 + 3 * DAY + HOUR, "done"); // ラストタッチ = A2 フォーム
  addSent(L2.id, "A1", "email", t0);
  addReply(L2.id, t0 + DAY, "auto_reply"); // 自動応答は返信に数えない
  addSent(L4.id, "A1", "line", t0 + HOUR);
  addCall(L4.id, "appointment", t0 + 5 * DAY);
  addAppt(L4.id, "web", t0 + 5 * DAY + 60_000); // ラストタッチ = 架電
  addCall(L2.id, "absent", t0 + 5 * DAY);
  addAppt(L3.id, "web", t0 + 6 * DAY, "canceled"); // キャンセルは数えない

  await step("ファネル: 期間内の新規・調査済み・接触・返信・アポ・実施済み", () => {
    const r = analytics.getAnalytics({ businessId: "web", period: P });
    const f = Object.fromEntries(r.funnel.map((x) => [x.key, x.value]));
    assert.deepEqual(f, { leads: 4, researched: 3, contacted: 3, replied: 1, appointment: 2, done: 1 });
    assert.equal(r.kpi.sends, 4);
    assert.equal(r.kpi.sendsPerAppointment, 2);
    assert.equal(r.kpi.replyToAppointment, 2);
    const calls = Object.fromEntries(r.calls.map((c) => [c.outcome, c.count]));
    assert.equal(calls.appointment, 1);
    assert.equal(calls.absent, 1);
  });

  await step("アポはラストタッチに帰属（フォームA2・架電）", () => {
    const at = analytics.attributeAppointments({ businessId: "web", period: P });
    const byLead = Object.fromEntries(at.map((a) => [a.leadId, a.touch]));
    assert.equal(byLead[L1.id]?.stepKey, "A2");
    assert.equal(byLead[L1.id]?.channel, "form");
    assert.equal(byLead[L4.id]?.channel, "call");
    const r = analytics.getAnalytics({ businessId: "web", period: P });
    const ch = Object.fromEntries(r.breakdowns.channel.map((x) => [x.key, x.appointments]));
    assert.deepEqual({ form: ch.form, call: ch.call, email: ch.email ?? 0 }, { form: 1, call: 1, email: 0 });
    const hour = Object.fromEntries(r.breakdowns.hour.map((x) => [x.key, x]));
    assert.equal(hour["10"].sends, 2, "JST 10時の送信2件");
    assert.equal(hour["14"].appointments, 1, "14時のフォームにアポ1件");
    const type = Object.fromEntries(r.breakdowns.type.map((x) => [x.key, x]));
    assert.equal(type["歯科医院"].appointments, 1);
    assert.equal(type["歯科医院"].leads, 2);
    assert.equal(r.breakdowns.importJob.find((x) => x.key === "job-1")?.appointments, 1);
  });

  await step("日次推移と目標ペース（月50件 → 30日で約50）", () => {
    const r = analytics.getAnalytics({ businessId: "web", period: P });
    assert.equal(r.series.length, 30);
    assert.equal(r.series.at(-1)!.cumulative, 2);
    assert.ok(Math.abs(r.series.at(-1)!.pace - 50) < 0.5, String(r.series.at(-1)!.pace));
    const month = analytics.resolvePeriod({ kind: "month" });
    assert.ok(month.from <= month.to);
  });

  /* ------------------------------ experiments ------------------------------ */
  await step("実験: 同じ事業×ステップで二重に実行できない・バリアントは2〜3個", () => {
    const e = exps.createExperiment({ businessId: "sports", name: "件名", variants: exps.EXPERIMENT_PRESETS[0].variants });
    assert.throws(() => exps.createExperiment({ businessId: "sports", name: "x", variants: exps.EXPERIMENT_PRESETS[0].variants }));
    assert.throws(() => exps.createExperiment({ businessId: "agency", name: "x", variants: [exps.EXPERIMENT_PRESETS[0].variants[0]] }));
    exps.stopExperiment(e.id);
    assert.equal(exps.getExperiment(e.id)?.status, "stopped");
  });

  await step("割当: 同じアイテムは常に同じバリアント（ハッシュ）、序盤はほぼ均等", () => {
    const e = exps.createExperiment({ businessId: "agency", name: "決定論", variants: exps.EXPERIMENT_PRESETS[1].variants });
    const ids = Array.from({ length: 400 }, (_, i) => `fake-outbox-${i}`);
    const first = ids.map((id) => exps.assignVariant(e, id).variant.key);
    const again = ids.map((id) => exps.assignVariant(e, id).variant.key);
    assert.deepEqual(again, first);
    // 記録を消しても同じデータなら同じ結果
    db.prepare("DELETE FROM experiment_assignments WHERE experiment_id=?").run(e.id);
    exps.clearExperimentCache();
    assert.deepEqual(ids.map((id) => exps.assignVariant(e, id).variant.key), first);
    const a = first.filter((k) => k === "A").length;
    assert.ok(a > 150 && a < 250, `A=${a}/400`);
    assert.ok(ids.every((id) => exps.getAssignment(id)?.mode === "hash"));
    // Beta 事後分布の「最良確率」も種固定で再現する
    const p1 = exps.probabilityBest([{ successes: 3, trials: 100 }, { successes: 9, trials: 100 }], 7);
    const p2 = exps.probabilityBest([{ successes: 3, trials: 100 }, { successes: 9, trials: 100 }], 7);
    assert.deepEqual(p1, p2);
    assert.ok(p1[1] > 0.9, String(p1));
    exps.stopExperiment(e.id);
  });

  let convergeId = "";
  await step("Thompson サンプリング: アポ率の高い案に配分が寄る", () => {
    const e = exps.createExperiment({ businessId: "food", name: "収束", variants: exps.EXPERIMENT_PRESETS[2].variants, minSample: 60 });
    convergeId = e.id;
    const trueRate: Record<string, number> = { A: 0.03, B: 0.15 };
    const rng = exps.seededRng(12345);
    const base = Date.now() - 60 * DAY;
    const keys: string[] = [];
    const modes: string[] = [];
    for (let i = 0; i < 900; i++) {
      if (i % 20 === 0) exps.clearExperimentCache();
      const lead = crm.createLead({ businessId: "food", company: `収束${i}`, meta: { verified: "yes" }, at: iso(base) });
      const at = base + i * HOUR;
      const oid = addSent(lead.id, "A1", "email", at);
      const { variant, mode } = exps.assignVariant(e, oid);
      keys.push(variant.key);
      modes.push(mode);
      if (rng() < trueRate[variant.key]) addAppt(lead.id, "food", at + 10 * 60_000);
    }
    assert.ok(modes.includes("thompson"), "データが溜まると Thompson に切り替わる");
    const late = keys.slice(-300);
    const bShare = late.filter((k) => k === "B").length / late.length;
    assert.ok(bShare > 0.75, `終盤のB配分 ${bShare}`);
    const st = exps.experimentStats(exps.getExperiment(e.id)!, { fresh: true });
    assert.equal(st.metric, "appointment");
    assert.equal(st.leader, "B");
  });

  await step("自動判定: 最小サンプル未満は判定しない／満たせば勝者を確定し既定の書き方になる", () => {
    // 最小サンプル 5000 の実験は判定されない
    const big = exps.createExperiment({ businessId: "meat", name: "大きい", variants: exps.EXPERIMENT_PRESETS[0].variants, minSample: 5000 });
    for (let i = 0; i < 40; i++) {
      const lead = crm.createLead({ businessId: "meat", company: `大${i}`, meta: { verified: "yes" } });
      const oid = addSent(lead.id, "A1", "email", Date.now() - DAY);
      const { variant } = exps.assignVariant(big, oid);
      if (variant.key === "B") addAppt(lead.id, "meat", Date.now() - DAY + 60_000);
    }
    let r = exps.autoConcludeExperiments("meat");
    assert.equal(r.concluded.length, 0);
    assert.equal(exps.getExperiment(big.id)?.status, "running");

    r = exps.autoConcludeExperiments("food");
    assert.equal(r.concluded.length, 1, JSON.stringify(exps.experimentStats(exps.getExperiment(convergeId)!, { fresh: true })));
    const done = exps.getExperiment(convergeId)!;
    assert.equal(done.status, "concluded");
    assert.equal(done.winner, "B");
    const applied = exps.experimentVariantFor({ id: "new-item", stepKey: "A1" }, { businessId: "food" });
    assert.equal(applied?.fromWinner, true);
    assert.equal(applied?.variant.key, "B");
    assert.match(exps.variantPromptBlock(applied), /効果が高かった書き方/);
  });

  await step("ライター連携（APIキー無し）: 件名テンプレの案だけ安全に適用し、割当を記録", async () => {
    const e = exps.createExperiment({ businessId: "oa", name: "件名テンプレ", variants: exps.EXPERIMENT_PRESETS[3].variants });
    const lead = crm.createLead({
      businessId: "oa",
      company: "株式会社ライター試験",
      contactName: "佐藤",
      email: "sato@writer-test.example",
      meta: { verified: "yes", rank: "A", score: 80, type: "税理士事務所", area: "山梨県" },
    });
    crm.runTick();
    const item = crm.listOutbox({ leadId: lead.id }).find((o) => o.stepKey === "A1")!;
    assert.ok(item, "A1 下書き");
    await personalizeDrafts({ businessId: "oa", limit: 50 });
    const asg = exps.getAssignment(item.id);
    assert.equal(asg?.experimentId, e.id);
    const after = crm.getOutboxItem(item.id)!;
    const expected = asg!.variant === "A" ? "株式会社ライター試験様へ店舗・オフィス機器の選び方のご案内" : "税理士事務所の皆さまへ店舗・オフィス機器の選び方のご案内";
    assert.equal(after.subject, expected);
    // 埋められない差し込みは適用しない
    assert.equal(exps.fillSubjectTemplate("{業種}向け", { company: "x" }), null);
  });

  /* ------------------------------ learning ------------------------------ */
  await step("学習: 最小サンプル以上の区分だけで、アポ率の高い業種・エリア・時刻を返す", () => {
    const now = Date.now();
    const mkSeg = (type: string, city: string, n: number, appts: number, hourUtc: number) => {
      for (let i = 0; i < n; i++) {
        const lead = crm.createLead({ businessId: "war", company: `${type}${city}${i}`, meta: { verified: "yes", type, area: "山梨県", city } });
        const d = new Date(now - 10 * DAY);
        d.setUTCHours(hourUtc, 0, 0, 0);
        addSent(lead.id, "A1", "email", d.getTime());
        if (i < appts) addAppt(lead.id, "war", d.getTime() + HOUR);
      }
    };
    mkSeg("焼肉店", "甲府市", 40, 8, 0); // JST 9時
    mkSeg("居酒屋", "富士吉田市", 40, 1, 5); // JST 14時
    mkSeg("カフェ", "北杜市", 5, 5, 8); // サンプル不足（JST 17時）
    const h = learning.scoutFocusHints("war", { minSample: 20 });
    assert.deepEqual(h.industries, ["焼肉店"]);
    assert.deepEqual(h.areas, ["山梨県甲府市"]);
    assert.ok(!h.industries.includes("カフェ"), "最小サンプル未満は採用しない");
    const hours = learning.bestSendHours("war", { minSample: 20 });
    assert.equal(hours[0]?.hour, 9);
    assert.ok(!hours.some((x) => x.hour === 17));
    assert.match(learning.scoutHintText("war", { minSample: 20 }), /焼肉店/);
    const scores = learning.segmentScores("war", "type", { minSample: 1 });
    const cafe = scores.find((x) => x.key === "カフェ")!;
    assert.ok(cafe.smoothedRate < 0.6, "少数の100%は平滑化で割り引かれる");
    assert.equal(learning.scoutHintText("agency"), "", "実績なしならヒントなし");
  });

  console.log(`\n${passed} 件すべて合格`);
}

main()
  .then(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
    process.exit(1);
  });
