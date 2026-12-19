/**
 * セルフ予約の試験（外部送信なし・使い捨てDB）。
 *   npm run test:booking
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-booking-"));
process.env.DATABASE_PATH = join(dir, "booking.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
delete process.env.BOOKING_SECRET;
delete process.env.BOOKING_NOTIFY_TO;
process.env.APP_URL = "https://example.test/";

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
  const bk = await import("../src/lib/auto/booking");

  // 基準時刻: 2026-12-18(金) 12:00 JST
  const now = new Date("2026-12-18T03:00:00Z");
  const lead = crm.createLead({ businessId: "oa", company: "株式会社予約テスト", contactName: "佐藤", email: "sato@yoyaku.example" });
  const other = crm.createLead({ businessId: "oa", company: "株式会社となり", email: "x@tonari.example" });
  const tokenOf = (url: string) => url.split("/book/")[1];

  console.log("セルフ予約試験");

  await step("トークン: 署名・検証・URL（APP_URL）・秘密鍵はDBに1回だけ保存", () => {
    const url = bk.bookingUrl(lead.id, now);
    assert.ok(url.startsWith("https://example.test/book/"), url);
    const v = bk.verifyToken(tokenOf(url), now);
    assert.ok(v.ok && v.leadId === lead.id);
    assert.equal(bk.bookingUrl(lead.id, now), url, "同じ秘密鍵で同じトークン");
  });

  await step("トークン: 改ざん・別リード・期限切れ（45日）は拒否", () => {
    const t = tokenOf(bk.bookingUrl(lead.id, now));
    const [p, sig] = t.split(".");
    const forged = Buffer.from(`${other.id}.${Math.floor(now.getTime() / 1000) + 999}`).toString("base64url");
    assert.deepEqual(bk.verifyToken(`${forged}.${sig}`, now), { ok: false, reason: "invalid" });
    assert.deepEqual(bk.verifyToken(`${p}.${sig.slice(0, -1)}A`, now).ok, false);
    assert.deepEqual(bk.verifyToken("garbage", now), { ok: false, reason: "invalid" });
    assert.ok(bk.verifyToken(t, new Date(now.getTime() + 44 * DAY)).ok);
    assert.deepEqual(bk.verifyToken(t, new Date(now.getTime() + 46 * DAY)), { ok: false, reason: "expired" });
  });

  await step("空き枠: 翌営業日から・土日祝・年末年始を除外・10:00〜16:30 の30分枠", () => {
    const slots = bk.availableSlots("oa", { now });
    assert.ok(slots.length > 0);
    // 金曜12時 → 翌営業日は 12/21(月)
    assert.equal(slots[0].at, "2026-12-21T10:00");
    const dates = new Set(slots.map((s) => s.date));
    for (const d of ["2026-12-19", "2026-12-20", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]) assert.ok(!dates.has(d), `${d} は除外`);
    assert.ok(dates.has("2026-12-28"));
    const day = slots.filter((s) => s.date === "2026-12-21").map((s) => s.time);
    assert.equal(day.length, 14);
    assert.equal(day.at(-1), "16:30");
    assert.ok(slots.every((s) => s.date <= "2027-01-01"), "14日先まで");
  });

  await step("祝日（2027-01-11 成人の日）と JP_HOLIDAYS", () => {
    const slots = bk.availableSlots("oa", { now: new Date("2027-01-07T03:00:00Z") });
    assert.ok(!slots.some((s) => s.date === "2027-01-11"));
    assert.ok(slots.some((s) => s.date === "2027-01-12"));
    assert.ok(bk.isHoliday("2026-05-06") && bk.isHoliday("2027-03-22"));
  });

  await step("既存アポの時間は空き枠から外れる（定員1）", () => {
    store.createAppointment({ leadId: other.id, source: "call", scheduledAt: "2026-12-21T11:00" });
    const at = bk.availableSlots("oa", { now }).map((s) => s.at);
    assert.ok(!at.includes("2026-12-21T11:00"));
    assert.ok(at.includes("2026-12-21T11:30"));
    // 他事業には影響しない
    assert.ok(bk.availableSlots("web", { now }).some((s) => s.at === "2026-12-21T11:00"));
  });

  const token = tokenOf(bk.bookingUrl(lead.id, now));

  await step("埋まった枠・範囲外の時間は予約できない", async () => {
    const r1 = await bk.bookSlot({ token, at: "2026-12-21T11:00", now });
    assert.equal(r1.ok, false);
    assert.equal(!r1.ok && r1.code, "slot_taken");
    const r2 = await bk.bookSlot({ token, at: "2026-12-19T10:00", now });
    assert.equal(!r2.ok && r2.code, "bad_slot");
    assert.equal(store.listAppointments().filter((a) => a.leadId === lead.id).length, 0);
  });

  await step("予約: アポがちょうど1件でき、リードは appointed / Stage B へ", async () => {
    const r = await bk.bookSlot({ token, at: "2026-12-22T14:00", method: "visit", contactName: "佐藤", phone: "03-0000-0000", note: "駐車場あり", now });
    assert.ok(r.ok, JSON.stringify(r));
    const mine = store.listAppointments().filter((a) => a.leadId === lead.id);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].source, "booking");
    assert.equal(mine[0].scheduledAt, "2026-12-22T14:00");
    assert.match(mine[0].notes, /訪問/);
    const l = crm.getLead(lead.id)!;
    assert.equal(l.status, "appointed");
    assert.equal(l.stage, "B");
    assert.ok(crm.listActivities(lead.id).some((a) => a.text.includes("予約ページで日程確定")));
    assert.equal(bk.listBookings().length, 1);
    // その枠は他の人には出ない
    assert.ok(!bk.availableSlots("oa", { now }).some((s) => s.at === "2026-12-22T14:00"));
    // 本人には（変更用に）自分の枠も出る
    assert.ok(bk.availableSlots("oa", { now, excludeLeadId: lead.id }).some((s) => s.at === "2026-12-22T14:00"));
  });

  await step("変更: 旧アポは取消、新アポ1件、月次カウントは増えない", async () => {
    const before = store.countMonthAppointments("oa", now);
    const r = await bk.bookSlot({ token, at: "2026-12-23T10:30", now });
    assert.ok(r.ok && r.changed, JSON.stringify(r));
    const mine = store.listAppointments().filter((a) => a.leadId === lead.id);
    assert.equal(mine.filter((a) => a.status === "scheduled").length, 1);
    assert.equal(mine.find((a) => a.status === "scheduled")!.scheduledAt, "2026-12-23T10:30");
    assert.equal(mine.find((a) => a.scheduledAt === "2026-12-22T14:00")!.status, "canceled");
    assert.equal(store.countMonthAppointments("oa", now), before);
    assert.equal(bk.loadContext(token, now).ok && (bk.loadContext(token, now) as { ok: true; ctx: { current: { scheduledAt: string } } }).ctx.current.scheduledAt, "2026-12-23T10:30");
  });

  await step(".ics と Google カレンダーリンク（JST→UTC）", () => {
    const ics = bk.buildIcs({ uid: "u1", title: "テスト", at: "2026-12-23T10:30", minutes: 30, description: "a,b" });
    assert.match(ics, /DTSTART:20261223T013000Z/);
    assert.match(ics, /DTEND:20261223T020000Z/);
    assert.match(bk.googleCalendarUrl({ title: "t", at: "2026-12-23T10:30", minutes: 30, details: "" }), /dates=20261223T013000Z%2F20261223T020000Z/);
  });

  await step("回数制限: 1トークン1日5回まで", async () => {
    // ここまでに book 1 + change 1 = 2 回
    for (const at of ["2026-12-24T10:00", "2026-12-24T10:30", "2026-12-24T11:00"]) assert.ok((await bk.bookSlot({ token, at, now })).ok);
    const r = await bk.bookSlot({ token, at: "2026-12-24T11:30", now });
    assert.equal(!r.ok && r.code, "rate_limited");
    // 翌日は再び可能
    const r2 = await bk.bookSlot({ token, at: "2026-12-24T11:30", now: new Date(now.getTime() + DAY + 60_000) });
    assert.ok(r2.ok, JSON.stringify(r2));
    assert.equal(store.listAppointments().filter((a) => a.leadId === lead.id && a.status === "scheduled").length, 1);
  });

  await step("受付ルールの保存（定員2なら同じ枠に2件まで）・受付停止", async () => {
    bk.saveRules({ ...bk.getRules("oa"), maxPerSlot: 2 });
    assert.ok(bk.availableSlots("oa", { now }).some((s) => s.at === "2026-12-21T11:00" && s.remaining === 1));
    bk.saveRules({ ...bk.getRules("oa"), enabled: false });
    assert.equal(bk.availableSlots("oa", { now }).length, 0);
    const t2 = tokenOf(bk.bookingUrl(other.id, now));
    const r = await bk.bookSlot({ token: t2, at: "2026-12-21T10:00", now });
    assert.equal(!r.ok && r.code, "closed");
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
