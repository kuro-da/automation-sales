/**
 * 送信メールボックスの束（ローテーション・担当固定・上限と慣らし・ドメイン間引き・失敗時の自動停止・配信停止トークン）の試験。
 *   npm run test:mail
 * 使い捨てDB・送信手段は差し替え（外部へは送らない）。
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-mail-"));
process.env.DATABASE_PATH = join(dir, "mail.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.AUTOPILOT_DISABLED = "1";
process.env.FORM_MODE = "dry";
const BASE_ENV = { ...process.env };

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

type Sent = { box: string; from: string; to: string; subject: string; text: string; messageId: string; headers: Record<string, string> };

function setEnv(vars: Record<string, string | undefined>) {
  for (const k of Object.keys(process.env)) if (/^(SMTP_|MAIL_|APP_URL|UNSUB_SECRET)/.test(k) && !(k in BASE_ENV)) delete process.env[k];
  for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "MAIL_FROM", "MAIL_ACCOUNTS", "MAIL_DAILY_LIMIT", "MAIL_MODE", "APP_URL", "MAIL_PER_DOMAIN_DAILY", "MAIL_FAIL_PAUSE_MIN"]) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
}

const box = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  host: `smtp.${id}.example`,
  user: `u@${id}.example`,
  pass: "x",
  from: `sales@${id}.example`,
  warmupStart: "off",
  dailyMax: 50,
  ...extra,
});

async function main() {
  const crm = await import("../src/lib/crm");
  const mailer = await import("../src/lib/mailer");
  const mb = await import("../src/lib/auto/mailboxes");

  const sent: Sent[] = [];
  const failing = new Set<string>();
  mailer.setTransportFactory((b) => ({
    async verify() {
      return true;
    },
    async sendMail(o) {
      if (failing.has(b.id)) throw new Error("550 rejected");
      const from = o.from as { address: string };
      sent.push({ box: b.id, from: from.address, to: String(o.to), subject: String(o.subject), text: String(o.text), messageId: String(o.messageId), headers: o.headers as Record<string, string> });
      return { ok: true };
    },
  }));

  let seq = 0;
  const lead = (domain = `co${++seq}.example`) => crm.createLead({ businessId: "oa", company: `株式会社テスト${seq}`, email: `info${seq}@${domain}`, meta: { verified: "yes" } });
  const send = (l: { id: string; email: string }) => mailer.sendMail({ to: l.email, subject: "ご案内", body: "本文", leadId: l.id });

  console.log("送信メールボックス試験");

  await step("単一アカウント（MAIL_ACCOUNTS なし）は従来どおり: 上限 MAIL_DAILY_LIMIT（既定30）・main から送信", async () => {
    setEnv({ MAIL_MODE: "live", SMTP_HOST: "smtp.main.example", SMTP_USER: "u", SMTP_PASS: "p", MAIL_FROM: "sales@main.example" });
    assert.equal(mb.isPoolMode(), false);
    assert.equal(mailer.getMailConfig().dailyLimit, 30);
    assert.equal(mb.mailCapacityToday().total, 30);
    process.env.MAIL_DAILY_LIMIT = "45";
    assert.equal(mailer.getMailConfig().dailyLimit, 45);
    assert.deepEqual(mailer.missingConfig(), []);
    const r = await send(lead());
    assert.ok(r.ok && r.sent, r.message);
    assert.equal(sent.at(-1)!.box, "main");
    assert.equal(mb.poolPolicy().perDomainDaily, 0, "単一ではドメイン間引きは既定オフ");
  });

  await step("ヘッダ: List-Unsubscribe（mailto＋APP_URL のワンクリック）・Message-ID は送信ボックスのドメイン・本文に停止リンク", async () => {
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("hd", { replyTo: "reply@hd.example" })]), APP_URL: "https://app.example/" });
    const l = lead();
    const r = await send(l);
    assert.ok(r.sent, r.message);
    const m = sent.at(-1)!;
    assert.match(m.messageId, /^<[0-9a-f-]+@hd\.example>$/);
    assert.match(m.headers["List-Unsubscribe"], /^<mailto:reply@hd\.example\?subject=%E9%85%8D%E4%BF%A1%E5%81%9C%E6%AD%A2>, <https:\/\/app\.example\/api\/unsubscribe\/[^>]+>$/);
    assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.match(m.text, /配信停止のお手続き: https:\/\/app\.example\/api\/unsubscribe\//);
    assert.equal(mb.boxForOutbox("none"), null);
  });

  await step("ローテーション: 別々のリードは箱を順番に使う／担当固定: 同じリードは同じ箱から", async () => {
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("r1"), box("r2"), box("r3")]), MAIL_PER_DOMAIN_DAILY: "10" });
    assert.equal(mb.isPoolMode(), true);
    assert.equal(mailer.getMailConfig().dailyLimit, 150);
    const ls = [lead(), lead(), lead()];
    const used: string[] = [];
    for (const l of ls) {
      const r = await send(l);
      assert.ok(r.sent, r.message);
      used.push(r.boxId!);
    }
    assert.deepEqual([...used].sort(), ["r1", "r2", "r3"]);
    for (let i = 0; i < 2; i++) {
      const r = await send(ls[1]);
      assert.equal(r.boxId, used[1], "同じリードは同じ箱");
      assert.equal(sent.at(-1)!.from, `sales@${used[1]}.example`);
    }
    assert.equal(mb.stickyBoxOf(ls[1].id), used[1]);
    // 担当の箱を手動停止すると付け替え
    mb.setBoxEnabled(used[1], false);
    const r = await send(ls[1]);
    assert.ok(r.sent && r.boxId !== used[1], r.message);
    mb.setBoxEnabled(used[1], true);
  });

  await step("上限: 箱ごとの dailyMax・全体の天井 MAIL_DAILY_LIMIT・全箱上限で cap 保留・担当箱が上限なら box 保留", async () => {
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("c1", { dailyMax: 2 }), box("c2", { dailyMax: 1 })]) });
    assert.equal(mb.mailCapacityToday().total, 3);
    process.env.MAIL_DAILY_LIMIT = "2";
    assert.equal(mb.mailCapacityToday().total, 2, "天井");
    assert.equal(mb.mailCapacityToday().boxTotal, 3);
    delete process.env.MAIL_DAILY_LIMIT;
    const a = lead();
    const got = [];
    for (let i = 0; i < 3; i++) got.push((await send(i === 0 ? a : lead())).boxId);
    assert.deepEqual(got.filter((x) => x === "c1").length, 2);
    const caps = Object.fromEntries(mb.mailCapacityToday().boxes.map((b) => [b.id, `${b.used}/${b.cap}`]));
    assert.deepEqual(caps, { c1: "2/2", c2: "1/1" });
    const r = await send(lead());
    assert.equal(r.deferred, "cap", r.message);
    assert.equal(r.sent, false);
    const again = await send(a);
    assert.equal(again.deferred, "box", again.message);
  });

  await step("慣らし運転: 1日目10通→4日目30通、dailyMax が小さければそちら、開始前は0、省略時は初回送信日から", async () => {
    const today = new Date();
    const ymd = (d: number) => new Date(today.getTime() + 9 * 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);
    setEnv({
      MAIL_MODE: "live",
      MAIL_ACCOUNTS: JSON.stringify([
        box("w1", { warmupStart: ymd(0) }),
        box("w4", { warmupStart: ymd(-3) }),
        box("w4s", { warmupStart: ymd(-3), dailyMax: 12 }),
        box("wf", { warmupStart: ymd(2) }),
        box("wdone", { warmupStart: ymd(-40) }),
        box("wauto", { warmupStart: "" }),
      ]),
    });
    const by = Object.fromEntries(mb.mailCapacityToday().boxes.map((b) => [b.id, b]));
    assert.equal(by.w1.warmupDay, 1);
    assert.equal(by.w1.cap, 10);
    assert.equal(by.w4.warmupDay, 4);
    assert.equal(by.w4.cap, 30);
    assert.equal(by.w4s.cap, 12);
    assert.equal(by.wf.cap, 0);
    assert.equal(by.wdone.cap, 50);
    assert.equal(by.wdone.rampCap, null);
    assert.equal(by.wauto.cap, 10);
    assert.equal(mb.mailCapacityToday().warming, 3, "w4s は dailyMax の方が小さいので慣らしの制約なし");
    assert.deepEqual(mb.RAMP.slice(0, 6), [10, 15, 20, 30, 40, 50]);
    // wauto で1通送ると、その日が1日目として記録される（翌々日は3日目=20通）
    process.env.MAIL_ACCOUNTS = JSON.stringify([box("wauto", { warmupStart: "" })]);
    assert.ok((await send(lead())).sent);
    const later = mb.boxStatuses(new Date(today.getTime() + 2 * 86_400_000)).find((b) => b.id === "wauto")!;
    assert.equal(later.warmupDay, 3);
    assert.equal(later.cap, 20);
  });

  await step("ドメイン間引き: 同じ会社ドメインへは1日3通まで（フリーメールは対象外）", async () => {
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("d1"), box("d2")]) });
    for (let i = 0; i < 3; i++) assert.ok((await send(lead("acme.example"))).sent);
    const r = await send(lead("acme.example"));
    assert.equal(r.deferred, "domain", r.message);
    for (let i = 0; i < 4; i++) assert.ok((await send(lead("gmail.com"))).sent, "gmail.com は対象外");
    process.env.MAIL_PER_DOMAIN_DAILY = "5";
    assert.ok((await send(lead("acme.example"))).sent);
  });

  await step("失敗が続いた箱はその日自動停止 → 枠から外れる／解除で戻る／不達の記録も失敗に数える", async () => {
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("f1"), box("f2")]) });
    mb.setBoxEnabled("f2", false);
    failing.add("f1");
    for (let i = 0; i < 3; i++) {
      const r = await send(lead());
      assert.equal(r.ok, false);
      assert.match(r.message, /送信失敗/);
    }
    failing.delete("f1");
    let f1 = mb.mailCapacityToday().boxes.find((b) => b.id === "f1")!;
    assert.equal(f1.autoPaused, true);
    assert.equal(f1.cap, 0);
    assert.equal(mb.mailCapacityToday().total, 0);
    const r = await send(lead());
    assert.equal(r.deferred, "cap", r.message);
    mb.resetBoxFailures("f1");
    mb.setBoxEnabled("f2", true);
    f1 = mb.mailCapacityToday().boxes.find((b) => b.id === "f1")!;
    assert.equal(f1.autoPaused, false);
    assert.equal(f1.cap, 50);
    // 不達: f2 から送った宛先のバウンスを3件記録 → f2 停止
    const bounced: string[] = [];
    mb.setBoxEnabled("f1", false);
    for (let i = 0; i < 3; i++) {
      const l = lead();
      const s = await send(l);
      assert.equal(s.boxId, "f2");
      bounced.push(l.email);
    }
    for (const a of bounced) assert.equal(mb.recordBounce(a), "f2");
    const f2 = mb.mailCapacityToday().boxes.find((b) => b.id === "f2")!;
    assert.equal(f2.autoPaused, true, `${f2.failsToday}/${f2.attemptsToday}`);
  });

  await step("配信停止トークン: 改ざんは無効、GET は確認のみ、POST（ワンクリック）で配信停止", async () => {
    const l = lead();
    const t = mb.unsubToken(l.id);
    assert.equal(mb.verifyUnsubToken(t), l.id);
    assert.equal(mb.verifyUnsubToken(t.slice(0, -1) + (t.endsWith("A") ? "B" : "A")), null);
    assert.equal(mb.verifyUnsubToken(mb.unsubToken("other-id").split(".")[0] + "." + t.split(".")[1]), null);
    assert.equal(mb.verifyUnsubToken("garbage"), null);
    const route = await import("../src/app/api/unsubscribe/[token]/route");
    const params = Promise.resolve({ token: t });
    const g = await route.GET(new Request("http://x/"), { params });
    assert.equal(g.status, 200);
    assert.match(await g.text(), /配信停止の確認/);
    assert.equal(crm.getLead(l.id)?.unsubscribed, false, "GET では止めない");
    const p = await route.POST(new Request("http://x/", { method: "POST", body: "List-Unsubscribe=One-Click" }), { params: Promise.resolve({ token: t }) });
    assert.equal(p.status, 200);
    assert.equal(crm.getLead(l.id)?.unsubscribed, true);
    const bad = await route.POST(new Request("http://x/", { method: "POST" }), { params: Promise.resolve({ token: "x.y" }) });
    assert.equal(bad.status, 404);
  });

  await step("test モードは MAIL_TEST_TO にだけ送り、上限・担当固定に数えない／dry は送らない", async () => {
    setEnv({ MAIL_MODE: "test", MAIL_TEST_TO: "me@self.example", MAIL_ACCOUNTS: JSON.stringify([box("t1", { dailyMax: 1 }), box("t2", { dailyMax: 1 })]) });
    const l = lead();
    const a = await send(l);
    const b = await send(lead());
    const c = await send(lead());
    assert.ok(a.ok && b.ok && c.ok && !a.sent);
    assert.equal(sent.at(-1)!.to, "me@self.example");
    assert.match(sent.at(-1)!.subject, /^\[TEST\]/);
    assert.equal(mb.stickyBoxOf(l.id), null);
    assert.notEqual(a.boxId, b.boxId, "test でも順番に使う");
    process.env.MAIL_MODE = "dry";
    const n = sent.length;
    const d = await send(lead());
    assert.ok(d.ok && !d.sent);
    assert.equal(sent.length, n);
  });

  await step("計画（pacing）は送信枠の合計を使い、根拠にボックス数と慣らしを書く", async () => {
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("p1"), box("p2", { warmupStart: today })]) });
    const { planAll } = await import("../src/lib/auto/pacing");
    const p = planAll().businesses.find((b) => b.primaryChannel === "email")!;
    const why = p.why.join("\n");
    assert.match(why, /送信枠 60 通 = 送信ボックス 2\/2 個の合計 60 通〔うち慣らし運転中 1 個〕/, why);
  });

  await step("自動送信（sendApproved）: 箱から送って記録／間引き対象は承認済みのまま保留／全箱上限で打ち切り", async () => {
    const store = await import("../src/lib/auto/store");
    const { personalizeDrafts } = await import("../src/lib/auto/writer");
    const { reviewDrafts } = await import("../src/lib/auto/reviewer");
    const { sendApproved } = await import("../src/lib/auto/sender");
    store.saveSettings({ ...store.defaultSettings(), autoApprove: true, autoSend: true });
    setEnv({ MAIL_MODE: "live", MAIL_ACCOUNTS: JSON.stringify([box("s1", { dailyMax: 1 })]), MAIL_PER_DOMAIN_DAILY: "1" });
    const meta = { verified: "yes", rank: "A", score: 85, hook: "創業50年の地元企業として地域密着で事業を展開" };
    const mk = (c: string, e: string) => crm.createLead({ businessId: "oa", company: c, contactName: "山田", email: e, meta });
    const a = mk("株式会社送信一", "a@send-one.example");
    const b = mk("株式会社送信二", "b@send-one.example"); // 同じドメイン → 間引き
    const c = mk("株式会社送信三", "c@send-three.example"); // 箱の上限 → 打ち切り
    // 他の試験で作ったリードの下書きは対象外にする
    crm.runTick();
    await personalizeDrafts({ limit: 50 });
    await reviewDrafts({ limit: 50 });
    for (const o of crm.listOutbox({})) if (![a.id, b.id, c.id].includes(o.leadId) && o.status !== "sent") crm.setOutboxStatus(o.id, "skipped");
    const a1 = (id: string) => crm.listOutbox({ leadId: id }).find((o) => o.stepKey === "A1")!;
    for (const l of [a, b, c]) assert.equal(a1(l.id).status, "approved", l.company);
    const r = await sendApproved({ limit: 10 });
    assert.equal(r.count, 1, r.summary + JSON.stringify(r.detail));
    const sentIds = [a, b, c].filter((l) => a1(l.id).status === "sent");
    assert.equal(sentIds.length, 1);
    assert.equal(mb.boxForOutbox(a1(sentIds[0].id).id), "s1");
    assert.ok([a, b, c].filter((l) => a1(l.id).status === "approved").length === 2, "残りは承認済みのまま");
    assert.match(r.summary, /保留|上限/, r.summary);
  });

  mailer.setTransportFactory(null);
  console.log(`\n${passed} 件すべて合格`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
