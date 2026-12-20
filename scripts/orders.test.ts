/**
 * 事業ごとのゴール（アポ／予約／注文／両方）と注文の試験（外部送信なし・APIキーなし・使い捨てDB）。
 *   npm run test:orders
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-orders-"));
process.env.DATABASE_PATH = join(dir, "orders.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.APP_URL = "https://example.test";
delete process.env.BOOKING_SECRET;
delete process.env.ORDER_WEBHOOK_SECRET;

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
  const orders = await import("../src/lib/auto/orders");
  const bk = await import("../src/lib/auto/booking");
  const { personalizeDrafts, assemble } = await import("../src/lib/auto/writer");
  const { reviewDrafts, getReview } = await import("../src/lib/auto/reviewer");
  const { planFor, planAll } = await import("../src/lib/auto/pacing");
  const inbox = await import("../src/lib/auto/inbox");
  const { getAnalytics, resolvePeriod } = await import("../src/lib/auto/analytics");
  const { buildWeeklyReport, renderWeeklyText, mondayStart, weekRangeOf } = await import("../src/lib/auto/reports");
  const { isPublicPath } = await import("../src/lib/auth-edge");
  const { getBusiness } = await import("../src/lib/businesses");
  const { getDb } = await import("../src/lib/db");

  console.log("ゴール・注文の試験");
  const verified = { verified: "yes", rank: "A", score: 80, hook: "地域密着で長く営業されている" };

  await step("設定: 既定のゴール（oa=注文＋アポ・meat=注文・agency/web=アポ・sports/food=予約）", () => {
    const t = store.defaultSettings().targets;
    assert.equal(t.oa.goal, "both");
    assert.equal(t.meat.goal, "order");
    assert.equal(t.meat.conversionLabel, "サンプル請求");
    assert.equal(t.agency.goal, "appointment");
    assert.equal(t.web.goal, "appointment");
    assert.equal(t.sports.goal, "reservation");
    assert.equal(t.food.goal, "reservation");
    assert.equal(t.oa.orderUrl, "");
    assert.ok(t.oa.monthlyOrders > 0);
  });

  await step("設定: ゴール項目の無い古い保存値でも既定で補い、保存した値は優先する", () => {
    store.autoDb();
    getDb()
      .prepare("INSERT INTO auto_settings (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify({ autopilot: false, runHour: 9, autoApprove: true, autoSend: false, groupMonthlyTarget: 200, targets: { oa: { enabled: true, monthlyAppointments: 12, region: "東京都", dailyScoutMax: 5 } } }));
    const s = store.getSettings();
    assert.equal(s.targets.oa.monthlyAppointments, 12);
    assert.equal(s.targets.oa.goal, "both", "古い保存値にはゴールの既定を補う");
    assert.equal(s.targets.oa.conversionLabel, "初回注文");
    assert.equal(s.targets.meat.goal, "order");
    store.saveSettings({
      ...s,
      autoApprove: true,
      targets: {
        ...s.targets,
        oa: { ...s.targets.oa, monthlyAppointments: 50, orderUrl: "https://shop.oa.example/order", priceListUrl: "https://shop.oa.example/price.pdf", monthlyOrders: 20 },
        meat: { ...s.targets.meat, orderUrl: "https://meat.example/sample?utm_source=keep", priceListUrl: "", monthlyOrders: 10 },
        agency: { ...s.targets.agency, goal: "order" },
      },
    });
    const s2 = store.getSettings();
    assert.equal(s2.targets.agency.goal, "order", "上書きした値が残る");
    assert.equal(s2.targets.meat.orderUrl, "https://meat.example/sample?utm_source=keep");
    // agency は元に戻す
    store.saveSettings({ ...s2, targets: { ...s2.targets, agency: { ...s2.targets.agency, goal: "appointment" } } });
  });

  const meat = crm.createLead({ businessId: "meat", company: "株式会社肉の試験", contactName: "田中", email: "tanaka@niku.example", phone: "090-1234-5678", meta: verified });
  const oa = crm.createLead({ businessId: "oa", company: "株式会社トナー試験", contactName: "佐藤", email: "sato@toner.example", meta: verified });

  await step("注文リンク: 署名・検証・改ざん検出・予約トークンとは互いに流用できない", () => {
    const url = orders.orderLink(meat.id, "order");
    assert.ok(url.startsWith("https://example.test/go/"), url);
    const token = url.split("/go/")[1];
    const v = orders.verifyOrderToken(token);
    assert.ok(v.ok && v.leadId === meat.id && v.kind === "order" && !v.expired);
    const p = orders.verifyOrderToken(orders.orderLink(meat.id, "price").split("/go/")[1]);
    assert.ok(p.ok && p.kind === "price");
    assert.equal(orders.verifyOrderToken(token.slice(0, -2) + "xx").ok, false);
    assert.equal(orders.verifyOrderToken(bk.bookingUrl(meat.id).split("/book/")[1]).ok, false, "予約トークンは注文リンクにならない");
    assert.equal(bk.verifyToken(token).ok, false, "注文トークンは予約ページに使えない");
    const old = orders.verifyOrderToken(orders.makeOrderToken(meat.id, "order", new Date(Date.now() - 200 * DAY)));
    assert.ok(old.ok && old.expired, "期限切れでも署名が正しければ案内する（expired 付き）");
  });

  await step("行き先URL: utm_source / utm_campaign / ref を付け、既にある同名パラメータは上書きしない", () => {
    const u = new URL(orders.buildTargetUrl("https://shop.example/order", { businessId: "oa", ref: "abc12345-6789" })!);
    assert.equal(u.searchParams.get("utm_source"), "mb_autopilot");
    assert.equal(u.searchParams.get("utm_campaign"), "oa");
    assert.equal(u.searchParams.get("ref"), "abc12345-6789");
    const k = new URL(orders.buildTargetUrl("https://shop.example/order?utm_source=mine&x=1", { businessId: "oa", ref: "r1234567" })!);
    assert.equal(k.searchParams.get("utm_source"), "mine");
    assert.equal(k.searchParams.get("x"), "1");
    assert.equal(k.searchParams.get("utm_campaign"), "oa");
    assert.equal(orders.buildTargetUrl("javascript:alert(1)", { businessId: "oa" }), null);
    assert.equal(orders.buildTargetUrl("not a url", { businessId: "oa" }), null);
  });

  await step("クリック: 記録して行き先へ（ref 付き）。リンク検査ボットは数えない。URL未設定・不正トークンは案内しない", () => {
    const token = orders.orderLink(meat.id, "order").split("/go/")[1];
    const r = orders.recordClick(token, { ua: "Mozilla/5.0 (Windows NT 10.0) Chrome/130" });
    assert.ok(r.ok && r.recorded);
    if (!r.ok) return;
    const u = new URL(r.url);
    assert.equal(u.origin + u.pathname, "https://meat.example/sample");
    assert.equal(u.searchParams.get("utm_source"), "keep", "設定URLの utm_source を優先");
    assert.equal(u.searchParams.get("utm_campaign"), "meat");
    assert.equal(u.searchParams.get("ref"), orders.leadRef(meat.id));
    // 価格表URLが無ければ注文URLへ
    const pr = orders.recordClick(orders.orderLink(meat.id, "price").split("/go/")[1], { ua: "Mozilla/5.0" });
    assert.ok(pr.ok && pr.url.startsWith("https://meat.example/sample"));
    const bot = orders.recordClick(token, { ua: "Mozilla/5.0 (compatible; Microsoft SafeLinks)" });
    assert.ok(bot.ok && !bot.recorded);
    const c = orders.countClicksByBusiness(new Date(Date.now() - DAY).toISOString()).meat;
    assert.deepEqual(c, { order: 1, price: 1, leads: 1 });
    assert.ok(crm.listActivities(meat.id).some((a) => /注文サイトのリンクを開きました/.test(a.text)));
    assert.deepEqual(orders.recordClick("bad.token"), { ok: false, reason: "invalid" });
    const web = crm.createLead({ businessId: "web", company: "URL無し株式会社", email: "x@nourl.example" });
    assert.deepEqual(orders.recordClick(orders.makeOrderToken(web.id, "order")), { ok: false, reason: "no_url" });
  });

  await step("公開パス: /go/ と /api/orders/webhook はログイン不要、/orders は要ログイン", () => {
    assert.equal(isPublicPath("/go/abc.def"), true);
    assert.equal(isPublicPath("/api/orders/webhook"), true);
    assert.equal(isPublicPath("/orders"), false);
    assert.equal(isPublicPath("/gox"), false);
    assert.equal(isPublicPath("/api/orders/webhookx"), false);
  });

  await step("meat（注文）の初回下書き: 注文リンクあり・予約リンクなし、検査に合格", async () => {
    crm.runTick();
    const a1 = crm.listOutbox({ leadId: meat.id }).find((o) => o.stepKey === "A1")!;
    assert.match(a1.body, /https:\/\/example\.test\/go\/[A-Za-z0-9._-]+/);
    assert.doesNotMatch(a1.body, /\/book\//, "注文ゴールの事業は予約リンクを入れない");
    assert.match(a1.body, /ご注文・サンプル請求はこちらから承ります。/);
    await personalizeDrafts({ limit: 50 });
    await reviewDrafts({ limit: 50 });
    const after = crm.getOutboxItem(a1.id)!;
    assert.equal(after.status, "approved", JSON.stringify(getReview(a1.id)));
  });

  await step("oa（注文＋アポ）の初回下書き: 価格表→注文→予約の順でリンクが入り、検査に合格", () => {
    const a1 = crm.listOutbox({ leadId: oa.id }).find((o) => o.stepKey === "A1")!;
    const go = [...a1.body.matchAll(/https:\/\/example\.test\/go\/[A-Za-z0-9._-]+/g)].map((m) => m[0]);
    assert.equal(go.length, 2, a1.body);
    const book = a1.body.indexOf("/book/");
    assert.ok(book > 0, "アポ用の予約リンクも入る");
    assert.ok(a1.body.indexOf("価格表はこちら") < a1.body.indexOf("初回注文はこちらから承ります。"));
    assert.ok(a1.body.indexOf("初回注文はこちらから承ります。") < book, "注文が先、予約が後");
    const kinds = go.map((u) => orders.verifyOrderToken(u.split("/go/")[1])).map((v) => (v.ok ? v.kind : "x"));
    assert.deepEqual(kinds, ["price", "order"]);
    assert.equal(a1.status, "approved", JSON.stringify(getReview(a1.id)));
  });

  await step("ライター: AIがリンクを落としても注文・価格表・予約リンクを呼びかけ行ごと戻す", () => {
    const a1 = crm.listOutbox({ leadId: oa.id }).find((o) => o.stepKey === "A1")!;
    const out = assemble(a1, crm.getLead(oa.id)!, getBusiness("oa")!, { subject: "ご案内", body: "株式会社トナー試験様の事務所運営に合うご提案です。" });
    for (const m of a1.body.matchAll(/https:\/\/example\.test\/(go|book)\/[A-Za-z0-9._-]+/g)) assert.ok(out.body.includes(m[0]), m[0]);
    assert.match(out.body, /価格表はこちらです/);
    assert.match(out.body, /初回注文はこちらから承ります。/);
    assert.match(out.body, /をご希望の場合は、ご都合のよい日時をこちらからお選びいただけます。/);
    assert.ok(out.body.indexOf("/go/") < out.body.indexOf("/book/"));
  });

  await step("架電台本（A3）に注文リンクを後追いの選択肢として載せる", () => {
    crm.runTick(new Date(Date.now() + 6 * DAY));
    crm.runTick(new Date(Date.now() + 6 * DAY));
    const a3 = crm.listOutbox({ leadId: oa.id }).find((o) => o.stepKey === "A3");
    assert.ok(a3, "A3 がある");
    assert.match(a3!.body, /【注文リンク】.*\/go\//);
    assert.match(a3!.body, /【予約リンク】/);
  });

  await step("Webhook: シークレット未設定は503・不一致は401・JSON不正は400・orderId必須", () => {
    assert.equal(orders.receiveOrderWebhook("x", "{}").status, 503);
    process.env.ORDER_WEBHOOK_SECRET = "s3cret-for-test";
    assert.equal(orders.receiveOrderWebhook("wrong", "{}").status, 401);
    assert.equal(orders.receiveOrderWebhook(null, "{}").status, 401);
    assert.equal(orders.receiveOrderWebhook("s3cret-for-test", "{bad").status, 400);
    assert.equal(orders.receiveOrderWebhook("s3cret-for-test", JSON.stringify({ email: "a@b.example" })).status, 422);
  });

  await step("Webhook: ref で特定 → 初回注文で Stage A を取り下げ・同じ orderId の再送は二重計上しない", () => {
    const pending = crm.listOutbox({ leadId: meat.id }).filter((o) => o.stage === "A" && (o.status === "draft" || o.status === "approved"));
    assert.ok(pending.length >= 1, "注文前は A の未送信がある");
    const body = JSON.stringify({ orderId: "B-1001", ref: orders.leadRef(meat.id), amount: "12,000", company: "肉の試験" });
    const r = orders.receiveOrderWebhook("s3cret-for-test", body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.matched, "ref");
    assert.equal(r.body.leadId, meat.id);
    assert.equal(r.body.created, true);
    const again = orders.receiveOrderWebhook("s3cret-for-test", body);
    assert.equal(again.body.created, false);
    assert.equal(again.body.orderId, r.body.orderId);
    assert.equal(orders.countMonthOrders("meat"), 1);
    assert.equal(orders.listOrders({ businessId: "meat" })[0].amount, 12000);
    const lead = crm.getLead(meat.id)!;
    assert.ok(lead.meta.firstOrderAt, "初回注文日時を記録");
    assert.notEqual(lead.status, "won", "成約は明示したときだけ");
    assert.ok(crm.listOutbox({ leadId: meat.id }).filter((o) => o.stage === "A").every((o) => o.status === "skipped" || o.status === "sent"));
    assert.ok(crm.listActivities(meat.id).some((a) => /初回のサンプル請求/.test(a.text)));
  });

  await step("注文後は Stage A の下書きを新しく作らない", () => {
    const before = crm.listOutbox({ leadId: meat.id }).length;
    for (let i = 0; i < 5; i++) crm.runTick(new Date(Date.now() + 20 * DAY));
    assert.equal(crm.listOutbox({ leadId: meat.id }).length, before);
  });

  await step("Webhook: メール → 電話番号（+81・区切り違い）で特定、特定できなければ businessId の事業に未特定で記録", () => {
    const byMail = orders.receiveOrderWebhook("s3cret-for-test", JSON.stringify({ orderId: "S-1", email: " SATO@toner.example " }));
    assert.equal(byMail.body.matched, "email");
    assert.equal(byMail.body.leadId, oa.id);
    const p = crm.createLead({ businessId: "meat", company: "電話だけ商店", phone: "055-123-4567" });
    const byPhone = orders.receiveOrderWebhook("s3cret-for-test", JSON.stringify({ orderId: "S-2", phone: "+81 55 123 4567" }));
    assert.equal(byPhone.body.matched, "phone");
    assert.equal(byPhone.body.leadId, p.id);
    assert.equal(orders.receiveOrderWebhook("s3cret-for-test", JSON.stringify({ orderId: "S-3", email: "who@unknown.example" })).status, 422);
    const un = orders.receiveOrderWebhook("s3cret-for-test", JSON.stringify({ orderId: "S-3", email: "who@unknown.example", businessId: "meat" }));
    assert.equal(un.status, 200);
    assert.equal(un.body.leadId, null);
    assert.equal(orders.countMonthOrders("meat"), 3);
  });

  await step("手入力の注文: 注文番号で二重登録しない・成約にチェックしたときだけ won", () => {
    const l = crm.createLead({ businessId: "oa", company: "手入力株式会社", email: "m@manual.example", meta: verified });
    const r1 = orders.recordOrder({ leadId: l.id, source: "manual", amount: 5000, note: "FAX", externalId: "FAX-1" });
    assert.ok(r1?.created);
    assert.equal(crm.getLead(l.id)?.status, "new");
    const r2 = orders.recordOrder({ leadId: l.id, source: "manual", externalId: "FAX-1" });
    assert.equal(r2?.created, false);
    const r3 = orders.recordOrder({ leadId: l.id, source: "phone", won: true });
    assert.ok(r3?.created);
    assert.equal(crm.getLead(l.id)?.status, "won");
    assert.equal(orders.recordOrder({ businessId: "nope", source: "manual" }), null);
  });

  await step("受信: 「注文します」→ 注文希望。注文リンク付きの返信ドラフトと /orders の注文希望", async () => {
    const l = crm.createLead({ businessId: "meat", company: "注文希望精肉店", email: "buy@kibou.example", meta: verified });
    inbox.addManualInbound({ fromAddr: "buy@kibou.example", subject: "Re: ご案内", body: "サンプルを請求したいです。よろしくお願いします。", channel: "email" });
    await inbox.processInbox({ limit: 10 });
    const m = inbox.listInbound({ limit: 1 })[0];
    assert.equal(m.intent, "order_intent", m.summary);
    const reply = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey.startsWith("R-"));
    assert.ok(reply, "返信ドラフト");
    assert.match(reply!.body, /\/go\//);
    assert.ok(orders.listOrderIntents().some((x) => x.id === l.id));
    assert.equal(orders.countMonthOrders("meat"), 3, "注文希望だけでは注文に数えない");
  });

  await step("計画: 注文ゴールの事業は注文を成果に数え、注文＋アポは合算・アポ専用は従来どおり", () => {
    const pm = planFor("meat");
    assert.equal(pm.goal, "order");
    assert.equal(pm.actual, orders.countMonthOrders("meat"));
    assert.equal(pm.target, 10);
    assert.ok(pm.orders && pm.orders.actual === 3 && pm.orders.target === 10);
    assert.equal(pm.appointments.target, 0);
    const po = planFor("oa");
    assert.equal(po.goal, "both");
    assert.equal(po.target, 50 + 20);
    assert.equal(po.actual, store.countMonthAppointments("oa") + orders.countMonthOrders("oa"));
    const pw = planFor("web");
    assert.equal(pw.orders, null);
    assert.equal(pw.actual, store.countMonthAppointments("web"));
    const all = planAll();
    assert.equal(all.businesses.find((b) => b.businessId === "meat")?.actual, pm.actual, "まとめ計算も同じ");
    assert.equal(all.group.orders, orders.countMonthOrders());
  });

  await step("分析と週次レポートに注文が出る", () => {
    const r = getAnalytics({ businessId: "meat", period: resolvePeriod({ kind: "30d" }) });
    const f = Object.fromEntries(r.funnel.map((x) => [x.key, x.value]));
    assert.equal(f.ordered, 3);
    assert.equal(f.clicked, 1);
    assert.equal(r.kpi.orders?.orders, 3);
    const web = getAnalytics({ businessId: "web", period: resolvePeriod({ kind: "30d" }) });
    assert.equal(web.kpi.orders, null);
    assert.ok(!web.funnel.some((x) => x.key === "ordered"));
    const wk = buildWeeklyReport(new Date(), { week: weekRangeOf(mondayStart(Date.now())) });
    const text = renderWeeklyText(wk);
    assert.match(text, /サンプル請求（注文）/);
    assert.ok(wk.group.orders, "グループにも注文の合計");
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
