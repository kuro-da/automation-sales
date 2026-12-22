/**
 * オートパイロットの通し試験（外部送信なし・APIキーなし・使い捨てDB）。
 *   npm run test:e2e
 * 発掘以降の流れ「シーケンス → 文面 → 検査 → 承認 → 送信(dry) → 返信判定 → アポ → 計画 → サイクル」を検証する。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-e2e-"));
process.env.DATABASE_PATH = join(dir, "e2e.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.APP_URL = "https://example.test";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";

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

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const { personalizeDrafts } = await import("../src/lib/auto/writer");
  const { reviewDrafts, getReview } = await import("../src/lib/auto/reviewer");
  const { sendApproved } = await import("../src/lib/auto/sender");
  const inbox = await import("../src/lib/auto/inbox");
  const { planAll } = await import("../src/lib/auto/pacing");
  const { runDailyCycle } = await import("../src/lib/auto/orchestrator");

  await step("空のDBでもアポ一覧・受信一覧が落ちない", () => {
    assert.deepEqual(store.listAppointments(), []);
    assert.deepEqual(inbox.listInbound({ limit: 5 }), []);
  });

  const s = store.defaultSettings();
  store.saveSettings({ ...s, autoApprove: true, autoSend: true });

  const verified = { verified: "yes", rank: "A", score: 85, hook: "創業50年の地元企業として地域密着で事業を展開" };
  const mail = crm.createLead({ businessId: "oa", company: "株式会社テスト商事", contactName: "山田", email: "yamada@test-shoji.example", meta: verified });
  const form = crm.createLead({ businessId: "oa", company: "株式会社フォーム工業", meta: { ...verified, contactForm: "https://form-kogyo.example/contact" } });
  const unsub = crm.createLead({ businessId: "oa", company: "配信停止株式会社", email: "stop@unsub.example", meta: verified });
  crm.setUnsubscribed(unsub.id, true);
  const invalid = crm.createLead({ businessId: "oa", company: "幽霊株式会社", email: "x@ghost.example", meta: { verified: "invalid" } });

  console.log("オートパイロット通し試験");

  await step("初回シーケンス: メールの会社はメール、メール無しフォーム有りの会社はフォームで下書き", () => {
    crm.runTick();
    const a1 = (id: string) => crm.listOutbox({ leadId: id }).find((o) => o.stepKey === "A1");
    assert.equal(a1(mail.id)?.channel, "email");
    assert.equal(a1(form.id)?.channel, "form");
    assert.equal(a1(unsub.id), undefined, "配信停止のリードには下書きを作らない");
  });

  await step("ライター（キー無しはテンプレ）→ レビュアー: 正常は合格して自動承認、無効は送信不可", async () => {
    const w = await personalizeDrafts({ limit: 50 });
    assert.ok(w.ok, w.summary);
    const r = await reviewDrafts({ limit: 50 });
    assert.ok(r.ok, r.summary);
    const get = (id: string) => crm.listOutbox({ leadId: id }).find((o) => o.stepKey === "A1")!;
    assert.equal(get(mail.id).status, "approved", JSON.stringify(getReview(get(mail.id).id)));
    assert.equal(get(form.id).status, "approved", JSON.stringify(getReview(get(form.id).id)));
    assert.match(get(mail.id).body, /\/book\/[A-Za-z0-9._-]+/, "初回メールに予約リンクが入る");
    const inv = get(invalid.id);
    assert.ok(inv.status !== "approved", "無効リードは承認されない");
  });

  await step("送信(dry): 実送信せず、2回目のサイクルで同じ物を空打ちしない", async () => {
    const first = await sendApproved({ limit: 10 });
    assert.ok(first.ok, first.summary);
    assert.match(first.summary, /ドライラン 1件/);
    const again = await sendApproved({ limit: 10 });
    assert.doesNotMatch(again.summary, /ドライラン [1-9]/, again.summary);
    assert.equal(crm.listOutbox({ status: "sent" }).length, 0, "dry では sent にならない");
  });

  await step("フォームの会社は2通目以降のメール配信を飛ばし、架電につなぐ", () => {
    for (let i = 0; i < 4; i++) crm.runTick(new Date(Date.now() + 6 * DAY));
    const items = crm.listOutbox({ leadId: form.id });
    const a2 = items.find((o) => o.stepKey === "A2");
    const a3 = items.find((o) => o.stepKey === "A3");
    assert.equal(a2?.status, "skipped");
    assert.equal(a3?.channel, "call");
    assert.equal(a3?.status, "draft");
  });

  await step("返信「日程OK」→ アポ登録・Stage B・月次カウント1", async () => {
    const id = inbox.addManualInbound({
      fromAddr: "yamada@test-shoji.example",
      subject: "Re: トナーお試しセットのご案内",
      body: "ご連絡ありがとうございます。12月24日 14:00でお願いします。",
      channel: "email",
    });
    assert.ok(id);
    const r = await inbox.processInbox({ limit: 10 });
    assert.ok(r.ok, r.summary);
    assert.equal(store.countMonthAppointments("oa"), 1, JSON.stringify(inbox.listInbound({ limit: 3 })) + r.summary);
    assert.equal(crm.getLead(mail.id)?.status, "appointed");
    assert.equal(crm.getLead(mail.id)?.stage, "B");
  });

  await step("同じ会社から再度の返信でもアポは二重計上しない", async () => {
    inbox.addManualInbound({ fromAddr: "yamada@test-shoji.example", subject: "Re:", body: "では24日14時にお待ちしております。よろしくお願いします。", channel: "email" });
    await inbox.processInbox({ limit: 10 });
    assert.equal(store.countMonthAppointments("oa"), 1);
  });

  await step("配信停止の返信 → 配信停止になり、未送信の下書きは取り下げ", async () => {
    const l = crm.createLead({ businessId: "oa", company: "停止希望株式会社", email: "no@stop.example", meta: verified });
    crm.runTick();
    inbox.addManualInbound({ fromAddr: "no@stop.example", subject: "Re:", body: "今後のご案内は不要です。配信停止してください。", channel: "email" });
    await inbox.processInbox({ limit: 10 });
    assert.equal(crm.getLead(l.id)?.unsubscribed, true);
    assert.ok(crm.listOutbox({ leadId: l.id }).every((o) => o.status === "skipped" || o.status === "sent"));
  });

  await step("Outlook形式の引用＋こちらの配信停止フッタ付き返信を「配信停止」と誤判定しない", async () => {
    const l = crm.createLead({ businessId: "oa", company: "引用株式会社", email: "a@quote.example", meta: verified });
    inbox.addManualInbound({
      fromAddr: "a@quote.example",
      subject: "RE: ご案内",
      body: [
        "12月22日 14:00でお願いします。",
        "",
        "差出人: メディアブレイン 営業担当",
        "送信日時: 2026年12月19日 10:00",
        "件名: ご案内",
        "",
        "――――――――――――――――――",
        "今後このようなご案内が不要な場合は、このメールに「配信停止」とご返信ください。",
      ].join("\n"),
      channel: "email",
    });
    await inbox.processInbox({ limit: 10 });
    assert.equal(crm.getLead(l.id)?.unsubscribed, false);
    assert.equal(crm.getLead(l.id)?.status, "appointed");
  });

  await step("返信ドラフト(R-)はライターが営業文に書き換えない", async () => {
    const r = crm.listOutbox({ leadId: mail.id }).find((o) => o.stepKey.startsWith("R-"));
    assert.ok(r, "確認返信ドラフトがある");
    const before = r!.body;
    await personalizeDrafts({ limit: 50 });
    assert.equal(crm.getOutboxItem(r!.id)?.body, before);
  });

  await step("調査前（未確認）の候補は自動承認されない", async () => {
    const l = crm.createLead({ businessId: "oa", company: "未調査株式会社", email: "b@unverified.example", meta: { verified: "no" } });
    crm.runTick();
    await reviewDrafts({ limit: 50 });
    const a1 = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey === "A1")!;
    assert.equal(a1.status, "draft");
    assert.equal(getReview(a1.id)?.verdict, "fix");
  });

  await step("LINE主体の事業: 未連携の相手にはメールで接触し、友だち追加の案内（連携コード）を入れて検査も通る", async () => {
    process.env.LINE_ADD_FRIEND_URL = "https://lin.ee/test";
    const l = crm.createLead({ businessId: "sports", company: "株式会社ラインテスト", email: "hr@line-test.example", meta: verified });
    crm.runTick();
    const a1 = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey === "A1")!;
    assert.equal(a1.channel, "email");
    assert.match(a1.body, /友だち追加後にコード [A-Z0-9]{6} を送ってください/);
    await reviewDrafts({ limit: 50 });
    assert.equal(crm.getOutboxItem(a1.id)?.status, "approved", JSON.stringify(getReview(a1.id)));
    delete process.env.LINE_ADD_FRIEND_URL;
  });

  await step("不達通知 → そのリードのメールを無効化し、アポ・配信停止にはしない", async () => {
    const l = crm.createLead({ businessId: "oa", company: "不達株式会社", email: "nobody@bounce.example", meta: verified });
    inbox.addManualInbound({
      fromAddr: "MAILER-DAEMON@mx.example",
      subject: "Undelivered Mail Returned to Sender",
      body: ["This is the mail system.", "", "<nobody@bounce.example>: host mx.bounce.example said: 550 User unknown", "", "Final-Recipient: rfc822; nobody@bounce.example"].join("\n"),
      channel: "email",
    });
    await inbox.processInbox({ limit: 10 });
    const after = crm.getLead(l.id)!;
    assert.equal(after.email, "");
    assert.equal(after.meta.bouncedEmail, "nobody@bounce.example");
    assert.equal(after.unsubscribed, false);
    assert.equal(after.status, "new");
  });

  await step("架電でアポ獲得 → 月次カウントに加算", () => {
    store.logCall(form.id, "appointment", "来週火曜に訪問", "2026-12-22T10:00");
    assert.equal(store.countMonthAppointments("oa"), 3);
    assert.equal(store.countMonthAppointments(), 3);
  });

  await step("計画: 全体の実績・目標200・事業ごとの必要件数が出る", () => {
    const p = planAll();
    assert.equal(p.group.target, 200);
    assert.equal(p.group.actual, 3);
    const oa = p.businesses.find((b) => b.businessId === "oa")!;
    assert.equal(oa.actual, 3);
    assert.ok(oa.daily.newLeads >= 0 && oa.why.length > 0);
  });

  await step("1サイクル実行: キー無しでも最後まで走り、同時実行は弾く", async () => {
    const [a, b] = await Promise.all([runDailyCycle({}), runDailyCycle({})]);
    assert.equal([a.started, b.started].filter(Boolean).length, 1);
    const runs = store.listAgentRuns({ agent: "cycle" });
    assert.ok(runs.length >= 1 && runs[0].finishedAt);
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
