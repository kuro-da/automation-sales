/**
 * 営業スイート連携（src/lib/auto/suite.ts）の試験。使い捨てDB。
 *   npm run test:suite
 * 前半: fetch を差し替えた「にせの営業スイート」で、積む・送る・対応表・二重送信なし・再送・dry・例外を投げない・結果の反映。
 * 後半: 本物の営業スイート（../sales-completely/sales-suite）を一時データで別ポートに起動して通しで確かめる。
 *       見つからない・起動できないときは飛ばす（SUITE_E2E=0 でも飛ばす）。本物のデータには触らない。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-suite-"));
process.env.DATABASE_PATH = join(dir, "suite.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.LINE_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.APP_URL = "https://sales.example.test";
for (const k of ["NOTIFY_MODE", "SLACK_WEBHOOK_URL", "CHATWORK_API_TOKEN", "CHATWORK_ROOM_ID", "GOOGLE_CHAT_WEBHOOK_URL", "TEAMS_WEBHOOK_URL", "APPT_WEBHOOK_URL", "APPT_WEBHOOK_SECRET"]) delete process.env[k];
const SUITE_ENV = ["SUITE_URL", "SUITE_API_TOKEN", "SUITE_MODE", "SUITE_OWNER"];
const TOKEN = "suite-test-token-0123456789";
const setSuite = (o: Record<string, string>) => {
  for (const k of SUITE_ENV) delete process.env[k];
  Object.assign(process.env, o);
};

let passed = 0;
let skipped = 0;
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

/* ------------------------------- にせの営業スイート ------------------------------- */

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
let calls: Captured[] = [];
let fakeDown = false;
let fakeStatus = 0;
const fake = { appts: new Map<string, { dealId: string; events: string[] }>(), orders: new Set<string>(), outcomes: [] as Record<string, unknown>[] };
let n = 0;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
let passThrough = ""; // 本物の営業スイート（後半）
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (passThrough && url.startsWith(passThrough)) return realFetch(input, init);
  const h: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => (h[k.toLowerCase()] = v));
  const c: Captured = { url, method: init?.method ?? "GET", headers: h, body: String(init?.body ?? "") };
  calls.push(c);
  if (fakeDown) throw new TypeError("fetch failed");
  if (fakeStatus) return json({ error: "テストの失敗" }, fakeStatus);
  if (h.authorization !== `Bearer ${TOKEN}`) return json({ error: "合言葉が違います" }, 401);
  const path = new URL(url).pathname;
  if (path.endsWith("/ping")) return json({ ok: true, app: "営業スイート", users: ["佐藤"], linked: {} });
  if (path.endsWith("/appointments")) {
    const b = JSON.parse(c.body);
    let a = fake.appts.get(b.ref);
    if (!a) fake.appts.set(b.ref, (a = { dealId: `D${++n}`, events: [] }));
    a.events.push(`${b.event}:${b.scheduledAt}`);
    return json({ customerId: "C1", dealId: a.dealId, taskId: `T-${a.dealId}`, created: a.events.length === 1, duplicate: false });
  }
  if (path.endsWith("/orders")) {
    const b = JSON.parse(c.body);
    fake.orders.add(b.ref);
    return json({ customerId: "C1", dealId: "DO1", created: true, duplicate: false });
  }
  if (path.endsWith("/outcomes")) {
    const since = new URL(url).searchParams.get("since") ?? "";
    const items = fake.outcomes.filter((o) => String(o.changedAt) > since);
    return json({ items, cursor: items.length ? String(items.at(-1)!.changedAt) : since, more: false });
  }
  return json({ error: "not found" }, 404);
}) as typeof fetch;

const tick = () => new Promise((r) => setImmediate(r));

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const notify = await import("../src/lib/auto/notify");
  const orders = await import("../src/lib/auto/orders");
  const suite = await import("../src/lib/auto/suite");
  const { getDb } = await import("../src/lib/db");

  console.log("営業スイート連携 試験");
  suite.countSuiteQueue(); // 表を用意
  const q = () => getDb().prepare("SELECT * FROM suite_queue ORDER BY created_at ASC, rowid ASC").all() as Record<string, string | number>[];
  const mk = (company: string, businessId = "oa") => crm.createLead({ businessId, company, contactName: "山田", phone: "03-1234-5678", email: "yamada@example.test" });
  const appt = (leadId: string, scheduledAt = "2026-12-23T10:00") => store.createAppointment({ leadId, source: "booking", scheduledAt, notes: "予約ページ: 訪問 / 電話 03-1234-5678" })!;

  await step("SUITE_URL が無ければ何もしない（積まない・例外なし）", async () => {
    setSuite({});
    const l = mk("株式会社未設定");
    const a = appt(l.id);
    notify.emitAppointmentEvent("created", a.id);
    suite.enqueueSuiteAppointment("created", a.id);
    suite.enqueueSuiteOrder("no-such-order");
    await tick();
    assert.equal(q().length, 0);
    assert.equal(calls.length, 0);
    assert.equal(suite.suiteConfig().enabled, false);
    const t = await suite.testSuiteConnection();
    assert.equal(t.ok, false);
  });

  await step("dry: 記録だけで送らない。電話・メールは中身に入れない。結果も読みに行かない", async () => {
    setSuite({ SUITE_URL: "http://suite.example.test:8791/", SUITE_API_TOKEN: TOKEN });
    const l = mk("株式会社ドライ");
    const a = appt(l.id);
    notify.emitAppointmentEvent("created", a.id);
    await tick();
    const rows = q().filter((r) => r.local_id === a.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "dry");
    const p = JSON.parse(String(rows[0].payload));
    assert.equal(p.company, "株式会社ドライ");
    assert.equal(p.scheduledAt, "2026-12-23T10:00");
    assert.equal(p.leadRef, l.id);
    assert.equal(p.url, `https://sales.example.test/leads/${l.id}`);
    assert.ok(!("phone" in p) && !("email" in p));
    assert.equal((await suite.processSuiteQueue()).sent, 0);
    assert.equal(await suite.pollSuiteOutcomes(new Date(), { force: true }), null);
    assert.equal(calls.length, 0);
  });

  await step("接続テスト: 合言葉が違えば理由つきで失敗、正しければ成功（dry でも読むだけはする）", async () => {
    setSuite({ SUITE_URL: "http://suite.example.test:8791", SUITE_API_TOKEN: "wrong-token-0123456789" });
    const bad = await suite.testSuiteConnection();
    assert.equal(bad.ok, false);
    assert.match(bad.message, /合言葉/);
    setSuite({ SUITE_URL: "http://suite.example.test:8791", SUITE_API_TOKEN: TOKEN, SUITE_OWNER: "鈴木" });
    const good = await suite.testSuiteConnection();
    assert.equal(good.ok, true, good.message);
    assert.match(good.message, /担当未定/);
    setSuite({ SUITE_URL: "http://suite.example.test:8791", SUITE_API_TOKEN: "short" });
    assert.match((await suite.testSuiteConnection()).message, /16文字/);
    calls = [];
  });

  const LIVE = { SUITE_URL: "http://suite.example.test:8791", SUITE_API_TOKEN: TOKEN, SUITE_MODE: "live", SUITE_OWNER: "佐藤" };
  let liveAppt = "";
  let liveLead = "";

  await step("live: 獲得→日程変更→実施を順に送り、対応表に営業スイートの番号を残す。同じできごとは1回だけ", async () => {
    setSuite(LIVE);
    const l = mk("株式会社ライブ");
    liveLead = l.id;
    const a = appt(l.id);
    liveAppt = a.id;
    notify.emitAppointmentEvent("created", a.id);
    notify.emitAppointmentEvent("created", a.id); // 二重
    await suite.processSuiteQueue();
    getDb().prepare("UPDATE appointments SET scheduled_at='2026-12-25T14:00' WHERE id=?").run(a.id);
    notify.emitAppointmentEvent("rescheduled", a.id, { previousAt: "2026-12-23T10:00" });
    notify.emitAppointmentEvent("rescheduled", a.id, { previousAt: "2026-12-23T10:00" }); // 二重
    await suite.processSuiteQueue();
    const posted = calls.filter((c) => c.url.endsWith("/api/v1/autosales/appointments")).map((c) => JSON.parse(c.body));
    assert.deepEqual(posted.map((p) => p.event), ["created", "rescheduled"]);
    assert.equal(posted[0].owner, "佐藤");
    assert.equal(calls[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(calls[0].headers["content-type"], "application/json");
    const link = suite.getSuiteLink("appointment", a.id)!;
    assert.equal(link.suiteDealId, fake.appts.get(a.id)!.dealId);
    assert.equal(link.suiteTaskId, `T-${link.suiteDealId}`);
    assert.equal(link.lastEvent, "rescheduled");
    assert.equal(suite.countSuiteLinks().appointments, 1);
  });

  await step("営業スイートから来た変更は送り返さない（origin=suite）", async () => {
    const before = q().length;
    notify.emitAppointmentEvent("done", liveAppt, { origin: "suite" });
    await tick();
    assert.equal(q().length, before);
  });

  await step("失敗: つながらなければ間隔を空けて再送、4xx は再送せず失敗。画面の「再送」で送り直す。例外は投げない", async () => {
    calls = [];
    const l = mk("株式会社しっぱい");
    const a = appt(l.id);
    fakeDown = true;
    notify.emitAppointmentEvent("created", a.id); // ここで例外にならない
    await tick();
    await tick();
    await suite.processSuiteQueue();
    let row = q().find((r) => r.local_id === a.id)!;
    assert.equal(row.status, "pending");
    assert.equal(Number(row.attempts) >= 1, true);
    assert.match(String(row.last_error), /fetch failed/);
    assert.ok(String(row.next_at) > new Date().toISOString(), "次の再送は後で");
    fakeDown = false;
    fakeStatus = 400;
    const later = new Date(Date.now() + 3 * 3_600_000);
    await suite.processSuiteQueue(later);
    row = q().find((r) => r.local_id === a.id)!;
    assert.equal(row.status, "failed");
    assert.match(String(row.last_error), /HTTP 400/);
    fakeStatus = 0;
    assert.equal(suite.retrySuiteItem(String(row.id)), true);
    assert.equal(suite.retrySuiteItem(String(row.id)), false, "失敗以外は再送できない");
    await suite.processSuiteQueue(later);
    assert.equal(q().find((r) => r.local_id === a.id)!.status, "sent");
  });

  await step("注文: recordOrder から積んで送る（二重の注文は送らない）", async () => {
    calls = [];
    const r = orders.recordOrder({ leadId: liveLead, source: "manual", amount: 120000, externalId: "SUITE-ORD-1" });
    orders.recordOrder({ leadId: liveLead, source: "manual", amount: 120000, externalId: "SUITE-ORD-1" });
    await suite.processSuiteQueue();
    const posted = calls.filter((c) => c.url.endsWith("/orders")).map((c) => JSON.parse(c.body));
    assert.equal(posted.length, 1);
    assert.equal(posted[0].ref, r!.order.id);
    assert.equal(posted[0].amount, 120000);
    assert.equal(posted[0].leadRef, liveLead);
    assert.match(posted[0].at, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(suite.countSuiteLinks().orders, 1);
  });

  await step("結果の反映: ToDo 済み→アポ実施、受注→成約、失注→失注。カーソルで同じ結果は1回だけ。知らない番号は無視", async () => {
    const lost = mk("株式会社失注");
    const la = appt(lost.id);
    notify.emitAppointmentEvent("created", la.id);
    await suite.processSuiteQueue();
    fake.outcomes = [
      { ref: liveAppt, kind: "appointment", leadRef: liveLead, dealId: "D1", stage: "ヒアリング", won: false, lost: false, reason: "", metDone: true, changedAt: "2026-12-26T01:00:00.000Z" },
      { ref: la.id, kind: "appointment", leadRef: lost.id, dealId: "D9", stage: "失注", won: false, lost: true, reason: "価格", metDone: false, changedAt: "2026-12-26T02:00:00.000Z" },
      { ref: "unknown-ref", kind: "appointment", leadRef: liveLead, dealId: "D0", stage: "受注", won: true, lost: false, reason: "", metDone: true, changedAt: "2026-12-26T03:00:00.000Z" },
    ];
    const p1 = await suite.pollSuiteOutcomes(new Date(), { force: true });
    assert.equal(p1?.ok, true, p1?.error ?? "");
    assert.equal(p1?.read, 3);
    assert.equal(p1?.applied, 2);
    assert.equal(store.getAppointment(liveAppt)!.status, "done");
    assert.equal(crm.getLead(lost.id)!.status, "lost");
    assert.match(crm.getLead(lost.id)!.lostReason ?? "", /価格/);
    assert.equal(store.getAppointment(la.id)!.status, "done", "失注で閉じたアポも予定のままにしない");
    assert.notEqual(crm.getLead(liveLead)!.status, "won", "知らない番号（送っていないもの）では変えない");
    fake.outcomes.push({ ref: liveAppt, kind: "appointment", leadRef: liveLead, dealId: "D1", stage: "受注", won: true, lost: false, reason: "", metDone: true, changedAt: "2026-12-27T00:00:00.000Z" });
    const p2 = await suite.pollSuiteOutcomes(new Date(), { force: true });
    assert.equal(p2?.read, 1, "カーソルより後だけ");
    assert.equal(crm.getLead(liveLead)!.status, "won");
    assert.equal(suite.countSuiteLinks().won, 1);
    assert.equal(suite.countSuiteLinks().lost, 1);
    assert.equal(await suite.pollSuiteOutcomes(new Date()), null, "5分以内は読み直さない");
    fakeDown = true;
    const p3 = await suite.pollSuiteOutcomes(new Date(), { force: true });
    assert.equal(p3?.ok, false);
    assert.equal(suite.getSuitePollState()?.ok, false);
    fakeDown = false;
  });

  await step("まとめて送る: dry は記録だけ、live にして押すと未送信（dry の記録）を送る。送り済みは二重に送らない", async () => {
    setSuite({ ...LIVE, SUITE_MODE: "dry" });
    const l = mk("株式会社むかしのアポ");
    const a = appt(l.id, "2026-12-01T10:00");
    store.setAppointmentStatus(a.id, "done");
    const r1 = suite.backfillSuite({ days: 30 });
    assert.equal(r1.mode, "dry");
    assert.equal(r1.queued, 0);
    assert.ok(r1.appointments >= 5);
    const dryRow = q().find((r) => r.local_id === a.id)!;
    assert.equal(dryRow.status, "dry");
    assert.equal(dryRow.event, "done");
    setSuite(LIVE);
    calls = [];
    const r2 = suite.backfillSuite({ days: 30 });
    assert.ok(r2.queued >= 2, `dry の記録を送信待ちに（${r2.queued}）`);
    await suite.processSuiteQueue();
    const sentRefs = calls.filter((c) => c.url.endsWith("/appointments")).map((c) => JSON.parse(c.body).ref);
    assert.ok(sentRefs.includes(a.id));
    assert.ok(!sentRefs.includes(liveAppt) || fake.appts.get(liveAppt)!.events.filter((e) => e.startsWith("created")).length === 1, "送り済みの created は送らない");
    calls = [];
    const r3 = suite.backfillSuite({ days: 30 });
    assert.equal(r3.queued, 0, "2回目は何も積まない");
    const st = suite.countSuiteQueue();
    assert.ok((st.sent ?? 0) >= 5);
    assert.equal(suite.listSuiteQueue({ limit: 5 }).length, 5);
  });

  await step("suiteTick は例外を投げない（設定が壊れていても）", async () => {
    setSuite({ SUITE_URL: "not a url", SUITE_API_TOKEN: TOKEN, SUITE_MODE: "live" });
    const r = await suite.suiteTick(new Date());
    assert.equal(r.queue.sent, 0);
    assert.ok(suite.suiteConfig().problems.length > 0);
  });

  /* ------------------------------- 本物の営業スイート ------------------------------- */

  const suiteDir = resolve(process.cwd(), "..", "sales-completely", "sales-suite");
  let child: ChildProcess | null = null;
  const dataDir = mkdtempSync(join(tmpdir(), "autosales-suite-data-"));
  try {
    if (process.env.SUITE_E2E === "0" || !existsSync(join(suiteDir, "server.mjs")) || !existsSync(join(suiteDir, "lib", "autosales.mjs"))) throw new Error("skip");
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const childEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v != null && !k.startsWith("SS_") && !k.startsWith("AI_NAVI_")) childEnv[k] = v;
    Object.assign(childEnv, { SS_AUTOSALES_TOKEN: TOKEN, SS_HOST: "127.0.0.1", SS_DATA_DIR: dataDir, SS_PORT: String(port) });
    child = spawn(process.execPath, ["server.mjs", "--port", String(port), "--data", dataDir], { cwd: suiteDir, env: childEnv as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    const ready = await new Promise<boolean>((res) => {
      const t = setTimeout(() => res(false), 30_000);
      child!.stdout!.on("data", (b: Buffer) => {
        if (String(b).includes("起動しました")) (clearTimeout(t), res(true));
      });
      child!.once("exit", () => (clearTimeout(t), res(false)));
    });
    if (!ready) throw new Error("skip");
    passThrough = base;
    console.log(`  （本物の営業スイートを一時データで起動: ${base}）`);

    await step("本物: 接続テスト・獲得→日程変更→実施→注文が商談・ToDo に入り、受注にした結果が戻る", async () => {
      // まっさらな対応表・カーソルで試す
      getDb().exec("DELETE FROM suite_queue; DELETE FROM suite_links; DELETE FROM auto_settings WHERE key IN ('suite_cursor','suite_poll');");
      setSuite({ SUITE_URL: base, SUITE_API_TOKEN: TOKEN, SUITE_MODE: "live" });
      const t = await suite.testSuiteConnection();
      assert.equal(t.ok, true, t.message);
      const l = mk("株式会社通し試験");
      const a = appt(l.id, "2026-12-28T10:00");
      notify.emitAppointmentEvent("created", a.id);
      await suite.processSuiteQueue();
      getDb().prepare("UPDATE appointments SET scheduled_at='2026-12-29T15:00' WHERE id=?").run(a.id);
      notify.emitAppointmentEvent("rescheduled", a.id);
      await suite.processSuiteQueue();
      const link = suite.getSuiteLink("appointment", a.id)!;
      assert.ok(link.suiteDealId && link.suiteTaskId, "営業スイートの商談・ToDo の番号");
      // 営業スイートの中身（一時データの db.json）を確かめる
      const { readFileSync } = await import("node:fs");
      const db1 = JSON.parse(readFileSync(join(dataDir, "db.json"), "utf8"));
      const deal = db1.deals.find((d: { id: string }) => d.id === link.suiteDealId);
      assert.equal(deal.stage, "見込み");
      assert.equal(deal.nextDate, "2026-12-29");
      const task = db1.tasks.find((x: { id: string }) => x.id === link.suiteTaskId);
      assert.equal(task.due, "2026-12-29");
      assert.match(task.title, /【アポ】15:00 株式会社通し試験/);
      assert.ok(!JSON.stringify(db1).includes("03-1234-5678") && !JSON.stringify(db1).includes("yamada@example.test"), "電話・メールは入らない");
      // もう一度同じものを送っても増えない（営業スイート側の冪等）
      const again = await suite.suiteFetch("appointments", { method: "POST", body: suite.apptToSuite(a.id, "rescheduled") });
      assert.equal(again.json?.duplicate, true);
      // 実施 → ステージがヒアリングへ
      store.setAppointmentStatus(a.id, "done");
      notify.emitAppointmentEvent("done", a.id);
      await suite.processSuiteQueue();
      // 注文 → 同じ商談が受注に
      const o = orders.recordOrder({ leadId: l.id, source: "manual", amount: 50000, externalId: "E2E-ORD-1" })!;
      await suite.processSuiteQueue();
      assert.equal(suite.getSuiteLink("order", o.order.id)!.suiteDealId, link.suiteDealId);
      // 結果を読む → 受注でリードが成約に
      const p = await suite.pollSuiteOutcomes(new Date(), { force: true });
      assert.equal(p?.ok, true, p?.error ?? "");
      assert.ok((p?.read ?? 0) >= 1);
      assert.equal(crm.getLead(l.id)!.status, "won");
      const db2 = JSON.parse(readFileSync(join(dataDir, "db.json"), "utf8"));
      const deal2 = db2.deals.find((d: { id: string }) => d.id === link.suiteDealId);
      assert.equal(deal2.stage, "受注");
      assert.equal(deal2.amount, 50000);
      assert.ok(deal2.activities.some((x: { text: string }) => /アポを実施/.test(x.text)));
      // 2件目: 営業スイートで人が失注にした → こちらのリードが失注に
      const l2 = mk("株式会社通し試験2");
      const a2 = appt(l2.id, "2026-12-30T11:00");
      notify.emitAppointmentEvent("created", a2.id);
      await suite.processSuiteQueue();
      const d2 = suite.getSuiteLink("appointment", a2.id)!.suiteDealId;
      // 人の操作の代わり: ログインが無効の一時データなので通常の API で失注にする
      const pr = await realFetch(`${base}/api/deals/${d2}`, { method: "PATCH", headers: { "content-type": "application/json", "x-user": encodeURIComponent("佐藤") }, body: JSON.stringify({ stage: "失注", reason: "時期" }) });
      assert.equal(pr.status, 200);
      const p2 = await suite.pollSuiteOutcomes(new Date(), { force: true });
      assert.equal(p2?.ok, true, p2?.error ?? "");
      assert.equal(crm.getLead(l2.id)!.status, "lost");
      assert.match(crm.getLead(l2.id)!.lostReason ?? "", /時期/);
    });
  } catch (e) {
    if (e instanceof Error && e.message === "skip") {
      skipped++;
      console.log("  - 本物の営業スイートでの通し試験は飛ばしました（見つからない・起動できない・SUITE_E2E=0）");
    } else throw e;
  } finally {
    passThrough = "";
    if (child && child.exitCode == null) child.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\nsuite: ${passed} 件合格${skipped ? `（${skipped} 件飛ばし）` : ""}`);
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
    process.exit(1);
  });
