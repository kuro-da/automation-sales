/**
 * アポのリマインド・すっぽかし再調整・週次レポートの試験（外部送信なし・APIキーなし・使い捨てDB）。
 *   npm run test:reminders
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-reminders-"));
process.env.DATABASE_PATH = join(dir, "reminders.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.LINE_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.APP_URL = "https://sales.example.test";
process.env.BOOKING_SECRET = "reminders-test-secret";
delete process.env.REMINDERS_ENABLED;
delete process.env.REPORT_TO;
delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
delete process.env.LINE_CHANNEL_SECRET;
delete process.env.MAIL_ACCOUNTS;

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

/** JST "YYYY-MM-DDTHH:mm" → Date */
const jst = (at: string) => new Date(Date.parse(`${at}:00+09:00`));

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const rem = await import("../src/lib/auto/reminders");
  const rep = await import("../src/lib/auto/reports");
  const { reviewDrafts, getReview } = await import("../src/lib/auto/reviewer");
  const { lineDb } = await import("../src/lib/auto/line");
  const { getDb } = await import("../src/lib/db");

  console.log("リマインド・週次レポート試験");

  store.saveSettings({ ...store.defaultSettings(), autoApprove: true, autoSend: false });
  const verified = { verified: "yes", rank: "A", score: 80 };
  const mk = (company: string, extra: { email?: string; lineId?: string } = {}) =>
    crm.createLead({ businessId: "oa", company, contactName: "山田", meta: verified, at: "2026-12-20T00:00:00.000Z", ...extra });
  const created = "2026-12-21T01:00:00.000Z"; // 12/21(月) 10:00 JST に登録

  const mailLead = mk("株式会社リマインド商事", { email: "yamada@remind.example" });
  const apptA = store.createAppointment({ leadId: mailLead.id, source: "booking", scheduledAt: "2026-12-23T10:00", notes: "予約ページ: オンライン", at: created })!;

  await step("前日18時より前は何も送らない", async () => {
    const r = await rem.sendDueReminders(jst("2026-12-22T17:59"));
    assert.equal(r.dry + r.sent, 0);
    assert.equal(rem.getReminder(apptA.id, "day_before"), null);
  });

  await step("前日18時に前日リマインド（MAIL_MODE=dry は dry として記録）", async () => {
    const r = await rem.sendDueReminders(jst("2026-12-22T18:00"));
    assert.equal(r.dry, 1, r.summary);
    const rec = rem.getReminder(apptA.id, "day_before")!;
    assert.equal(rec.channel, "email");
    assert.equal(rec.mode, "dry");
    assert.ok(rec.ok);
  });

  await step("同じアポ・同じ種類は二度送らない（dry でも再送しない）", async () => {
    const r = await rem.sendDueReminders(jst("2026-12-22T21:00"));
    assert.equal(r.dry + r.sent, 0, r.summary);
    assert.equal(rem.getReminder(apptA.id, "day_before")!.attempts, 1);
  });

  await step("本文に日時・方法・連絡先・変更／取消用の予約リンクが入る", () => {
    const m = rem.reminderMessage("day_before", apptA, mailLead, jst("2026-12-22T18:00"));
    assert.match(m.body, /12月23日\(水\) 10:00/);
    assert.match(m.body, /方法: オンライン/);
    assert.match(m.body, /連絡先: /);
    assert.match(m.body, /https:\/\/sales\.example\.test\/book\//);
    assert.match(m.body, /変更・お取り消し/);
  });

  await step("1時間前リマインド（開始1時間前〜開始まで）", async () => {
    let r = await rem.sendDueReminders(jst("2026-12-23T08:59"));
    assert.equal(r.dry, 0);
    r = await rem.sendDueReminders(jst("2026-12-23T09:00"));
    assert.equal(r.dry, 1, r.summary);
    assert.equal(rem.getReminder(apptA.id, "hour_before")!.mode, "dry");
    r = await rem.sendDueReminders(jst("2026-12-23T09:30"));
    assert.equal(r.dry, 0);
  });

  await step("開始＋3時間たっても予定のままなら「結果を記録」の社内タスク", async () => {
    let r = await rem.sendDueReminders(jst("2026-12-23T12:59"));
    assert.equal(r.resultDue, 0);
    r = await rem.sendDueReminders(jst("2026-12-23T13:00"));
    assert.equal(r.resultDue, 1);
    assert.ok(rem.needsResult(apptA.id));
    assert.equal(rem.listResultDue().length, 1);
    assert.ok(crm.listActivities(mailLead.id).some((a) => a.text.includes("結果を記録")));
    r = await rem.sendDueReminders(jst("2026-12-23T14:00"));
    assert.equal(r.resultDue, 0);
    store.setAppointmentStatus(apptA.id, "done");
    assert.equal(rem.listResultDue().length, 0);
  });

  await step("前日18時より後の予約: 開始の3時間より前ならすぐ送る／3時間を切っていれば前日分は送らない", async () => {
    const early = mk("早朝予約株式会社", { email: "a@early.example" });
    const late = mk("直前予約株式会社", { email: "b@late.example" });
    const e = store.createAppointment({ leadId: early.id, source: "manual", scheduledAt: "2026-12-24T10:00", at: created })!;
    const l = store.createAppointment({ leadId: late.id, source: "manual", scheduledAt: "2026-12-24T11:00", at: created })!;
    await rem.sendDueReminders(jst("2026-12-24T08:30"));
    // 10:00 開始は 1.5時間前 → 前日分なし・1時間前もまだ
    assert.equal(rem.getReminder(e.id, "day_before"), null);
    assert.equal(rem.getReminder(e.id, "hour_before"), null);
    assert.equal(rem.getReminder(l.id, "day_before"), null);
    const later = mk("当日予約株式会社", { email: "c@sameday.example" });
    const s2 = store.createAppointment({ leadId: later.id, source: "manual", scheduledAt: "2026-12-24T15:00", at: created })!;
    await rem.sendDueReminders(jst("2026-12-24T08:40"));
    assert.equal(rem.getReminder(s2.id, "day_before")?.mode, "dry", "開始まで6時間超ならすぐ前日分を送る");
    for (const id of [e.id, l.id, s2.id]) store.setAppointmentStatus(id, "done");
  });

  await step("キャンセル・実施済み・日時未定は送らない", async () => {
    const c = mk("キャンセル株式会社", { email: "c@cancel.example" });
    const n = mk("日時未定株式会社", { email: "n@nodate.example" });
    const ca = store.createAppointment({ leadId: c.id, source: "manual", scheduledAt: "2026-12-25T10:00", at: created })!;
    const na = store.createAppointment({ leadId: n.id, source: "manual", scheduledAt: null, at: created })!;
    store.setAppointmentStatus(ca.id, "canceled");
    await rem.sendDueReminders(jst("2026-12-24T18:00"));
    await rem.sendDueReminders(jst("2026-12-25T09:10"));
    assert.equal(rem.listReminders({ appointmentId: ca.id }).length, 0);
    assert.equal(rem.listReminders({ appointmentId: na.id }).length, 0);
  });

  const lineUser = "U" + "a".repeat(32);
  const lineLead = mk("LINE連携株式会社", { email: "line@line.example", lineId: lineUser });

  await step("送り先の選択: LINE連携済み＋LINE設定済みなら LINE、未設定ならメール、どちらも無ければ送らず記録", async () => {
    assert.equal(rem.chooseChannel(lineLead).kind, "email", "LINE 未設定ならメール");
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "dummy-token";
    process.env.LINE_CHANNEL_SECRET = "dummy-secret";
    assert.equal(rem.chooseChannel(lineLead).kind, "line");
    const none = mk("連絡先なし株式会社");
    assert.equal(rem.chooseChannel(none).kind, "none");

    const la = store.createAppointment({ leadId: lineLead.id, source: "line", scheduledAt: "2026-12-26T14:00", at: created })!;
    const na = store.createAppointment({ leadId: none.id, source: "call", scheduledAt: "2026-12-26T15:00", at: created })!;
    await rem.sendDueReminders(jst("2026-12-25T18:00"));
    const lr = rem.getReminder(la.id, "day_before")!;
    assert.equal(lr.channel, "line");
    assert.equal(lr.mode, "dry");
    const dryLine = lineDb().prepare("SELECT COUNT(*) AS n FROM line_messages WHERE user_id=? AND mode='dry'").get(lineUser) as { n: number };
    assert.equal(Number(dryLine.n), 1);
    const nr = rem.getReminder(na.id, "day_before")!;
    assert.equal(nr.channel, "none");
    assert.equal(nr.mode, "skip");

    // LINE_MODE=live: 自動送信オフなら保留、オンなら送信（送信手段は差し替え）
    process.env.LINE_MODE = "live";
    const pushed: { to: string; text: string }[] = [];
    rem.setReminderTransport({
      line: async (to, text) => {
        pushed.push({ to, text });
        return { ok: true, status: 200, message: "OK" };
      },
    });
    let r = await rem.sendDueReminders(jst("2026-12-26T13:00"));
    assert.equal(r.held, 1, r.summary);
    assert.equal(rem.getReminder(la.id, "hour_before"), null);
    store.saveSettings({ ...store.getSettings(), autoSend: true });
    r = await rem.sendDueReminders(jst("2026-12-26T13:05"));
    assert.equal(r.sent, 1, r.summary);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].to, lineUser);
    assert.match(pushed[0].text, /book\//);
    assert.equal(rem.getReminder(la.id, "hour_before")!.mode, "live");
    r = await rem.sendDueReminders(jst("2026-12-26T13:15"));
    assert.equal(pushed.length, 1, "送信済みは再送しない");
    rem.setReminderTransport(null);
    process.env.LINE_MODE = "dry";
    store.saveSettings({ ...store.getSettings(), autoSend: false });
    for (const id of [la.id, na.id]) store.setAppointmentStatus(id, "done");
  });

  await step("REMINDERS_ENABLED=0 と画面のスイッチで止まる", async () => {
    const x = mk("停止確認株式会社", { email: "x@stop.example" });
    const xa = store.createAppointment({ leadId: x.id, source: "manual", scheduledAt: "2026-12-28T10:00", at: created })!;
    process.env.REMINDERS_ENABLED = "0";
    let r = await rem.sendDueReminders(jst("2026-12-27T18:00"));
    assert.equal(r.enabled, false);
    delete process.env.REMINDERS_ENABLED;
    rem.saveReminderSettings({ enabled: false });
    r = await rem.sendDueReminders(jst("2026-12-27T18:00"));
    assert.equal(r.enabled, false);
    assert.equal(rem.getReminder(xa.id, "day_before"), null);
    rem.saveReminderSettings({ enabled: true });
    r = await rem.sendDueReminders(jst("2026-12-27T18:00"));
    assert.equal(rem.getReminder(xa.id, "day_before")?.mode, "dry");
    store.setAppointmentStatus(xa.id, "done");
  });

  let nsOutboxId = "";
  await step("すっぽかし → 予約リンク付きの再調整下書き（NS-）がレビューに合格する", async () => {
    const ns = mk("すっぽかし株式会社", { email: "ns@noshow.example" });
    const a = store.createAppointment({ leadId: ns.id, source: "booking", scheduledAt: "2026-12-22T14:00", at: created })!;
    store.setAppointmentStatus(a.id, "no_show");
    const r = rem.onAppointmentStatusChanged(a.id, "no_show", jst("2026-12-22T16:00"))!;
    assert.ok(r.created, r.message);
    const item = crm.getOutboxItem(r.outboxId!)!;
    assert.equal(item.stepKey, `NS-${a.id.slice(0, 8)}`);
    assert.equal(item.channel, "email");
    assert.match(item.body, /\/book\//);
    nsOutboxId = item.id;
    const again = rem.onAppointmentStatusChanged(a.id, "no_show")!;
    assert.equal(again.created, false);
    assert.equal(crm.listOutbox({ leadId: ns.id }).filter((o) => o.stepKey.startsWith("NS-")).length, 1);
    assert.equal(rem.onAppointmentStatusChanged(a.id, "done"), null);

    await reviewDrafts({ limit: 50 });
    const rv = getReview(item.id)!;
    assert.equal(rv.verdict, "pass", rv.issues.join(" / "));
    assert.equal(crm.getOutboxItem(item.id)!.status, "approved", "自動承認オンなら承認まで進む");
  });

  await step("すっぽかしの取りこぼしは定時チェックで下書きを作る（LINE連携済みは LINE 下書き）", async () => {
    const nl = mk("LINEすっぽかし株式会社", { lineId: "U" + "b".repeat(32) });
    const a = store.createAppointment({ leadId: nl.id, source: "line", scheduledAt: "2026-12-22T11:00", at: created })!;
    store.setAppointmentStatus(a.id, "no_show");
    const r = await rem.sendDueReminders(jst("2026-12-23T10:00"));
    assert.equal(r.noShowDrafts, 1, r.summary);
    const item = crm.listOutbox({ leadId: nl.id }).find((o) => o.stepKey.startsWith("NS-"))!;
    assert.equal(item.channel, "line");
    await reviewDrafts({ limit: 50 });
    assert.equal(getReview(item.id)!.verdict, "pass", getReview(item.id)!.issues.join(" / "));
    const r2 = await rem.sendDueReminders(jst("2026-12-23T10:10"));
    assert.equal(r2.noShowDrafts, 0);
  });

  await step("週次レポート: 週の範囲（月曜0時区切り・JST）", () => {
    const w = rep.lastCompletedWeek(jst("2026-12-28T08:30"));
    assert.equal(w.weekStart, "2026-12-21");
    assert.equal(w.weekEnd, "2026-12-27");
    assert.equal(rep.parseWeekParam("2026-12-24")!.weekStart, "2026-12-21");
    assert.equal(rep.parseWeekParam("2026-12-27")!.weekStart, "2026-12-21");
    assert.equal(rep.parseWeekParam("2026-12-28")!.weekStart, "2026-12-28");
    assert.equal(rep.parseWeekParam("bad"), null);
  });

  await step("週次レポートの数字（今週のアポ・経路・不在・送信・架電）", () => {
    // 先週分（含まれない）と送信・架電
    const old = mk("先週分株式会社", { email: "o@old.example" });
    store.createAppointment({ leadId: old.id, source: "manual", scheduledAt: "2026-12-18T10:00", at: "2026-12-14T01:00:00.000Z" });
    getDb().prepare("UPDATE outbox SET status='sent', sent_at=? WHERE id=?").run("2026-12-22T08:00:00.000Z", nsOutboxId);
    getDb()
      .prepare("INSERT INTO call_logs (id, lead_id, outcome, note, created_at) VALUES ('c1', ?, 'absent', '', '2026-12-22T02:00:00.000Z')")
      .run(old.id);

    const r = rep.buildWeeklyReport(jst("2026-12-28T08:30"), { now: jst("2026-12-28T08:30") });
    assert.equal(r.week.weekStart, "2026-12-21");
    const all = store.listAppointments({ limit: 1000 }).filter((a) => a.createdAt >= r.week.startIso && a.createdAt < r.week.endIso && a.status !== "canceled");
    assert.equal(r.group.appointmentsWeek, all.length);
    const oa = r.businesses.find((b) => b.businessId === "oa")!;
    assert.equal(oa.appointmentsWeek, all.length);
    assert.equal(oa.apptSources["予約ページ"], all.filter((a) => a.source === "booking").length);
    assert.equal(oa.noShowWeek, 2);
    assert.equal(oa.sends["メール"], 1);
    assert.equal(oa.calls["不在"], 1);
    assert.equal(oa.monthToDate, store.countMonthAppointments("oa", jst("2026-12-27T23:59")));
    assert.ok(oa.target > 0);
    const text = rep.renderWeeklyText(r);
    assert.match(text, /対象週: 2026年 12\/21\(月\)〜12\/27\(日\)/);
    assert.match(text, new RegExp(`今週のアポ: ${all.length}件`));
    assert.match(text, /要対応/);
  });

  await step("週次レポートは月曜8時以降に週1回だけ送る（REPORT_TO 未設定なら送らない）", async () => {
    let r = await rep.sendWeeklyReport(jst("2026-12-28T09:00"));
    assert.equal(r.skipped, "no_recipients");
    process.env.REPORT_TO = "owner@example.test, boss@example.test";
    r = await rep.sendWeeklyReport(jst("2026-12-28T07:59"));
    assert.equal(r.skipped, "not_due");
    r = await rep.sendWeeklyReport(jst("2026-12-28T08:00"));
    assert.equal(r.sent, true, r.message);
    assert.equal(r.weekStart, "2026-12-21");
    const rec = rep.getWeeklySend("2026-12-21")!;
    assert.equal(rec.mode, "dry");
    assert.equal(rec.recipients, "owner@example.test,boss@example.test");
    r = await rep.sendWeeklyReport(jst("2026-12-28T08:10"));
    assert.equal(r.skipped, "already");
    r = await rep.sendWeeklyReport(jst("2026-12-30T12:00"));
    assert.equal(r.skipped, "already", "同じ週の後日にも再送しない");
    r = await rep.sendWeeklyReport(jst("2027-01-04T08:10"));
    assert.equal(r.sent, true);
    assert.equal(r.weekStart, "2026-12-28");
    const manual = await rep.sendWeeklyReportNow(rep.parseWeekParam("2026-12-21")!, jst("2027-01-04T09:00"));
    assert.equal(manual.sent, true);
    assert.equal(rep.getWeeklySend("2026-12-21")!.manual, true);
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
