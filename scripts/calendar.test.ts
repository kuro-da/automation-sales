/**
 * 外部連携（カレンダー購読 ICS・Excel/CSV 書き出し・社内通知）の試験。使い捨てDB・fetch は差し替え（外部送信なし）。
 *   npm run test:calendar
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-calendar-"));
process.env.DATABASE_PATH = join(dir, "calendar.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.LINE_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.APP_URL = "https://sales.example.test";
delete process.env.APPT_DURATION_MIN;
const NOTIFY_ENV = ["NOTIFY_MODE", "SLACK_WEBHOOK_URL", "CHATWORK_API_TOKEN", "CHATWORK_ROOM_ID", "GOOGLE_CHAT_WEBHOOK_URL", "TEAMS_WEBHOOK_URL", "APPT_WEBHOOK_URL", "APPT_WEBHOOK_SECRET"];
for (const k of NOTIFY_ENV) delete process.env[k];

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

/* ------------------------------- fetch の差し替え ------------------------------- */

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
let calls: Captured[] = [];
let responder: (c: Captured) => Response | Promise<Response> = () => new Response("ok", { status: 200 });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const h: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => (h[k.toLowerCase()] = v));
  const c: Captured = { url: String(input), method: init?.method ?? "GET", headers: h, body: String(init?.body ?? "") };
  calls.push(c);
  return responder(c);
}) as typeof fetch;

const LIVE_ENV = {
  NOTIFY_MODE: "live",
  SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T/B/X",
  CHATWORK_API_TOKEN: "cw-token-123",
  CHATWORK_ROOM_ID: "987654",
  GOOGLE_CHAT_WEBHOOK_URL: "https://chat.googleapis.test/v1/spaces/AAA/messages?key=k&token=t",
  TEAMS_WEBHOOK_URL: "https://example.webhook.office.test/webhookb2/abc",
  APPT_WEBHOOK_URL: "https://hooks.zapier.test/hooks/catch/1/abc",
  APPT_WEBHOOK_SECRET: "webhook-secret-xyz",
};
const setEnv = (o: Record<string, string>) => {
  for (const k of NOTIFY_ENV) delete process.env[k];
  Object.assign(process.env, o);
};

const tick = () => new Promise((r) => setImmediate(r));

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const cal = await import("../src/lib/auto/calendar");
  const notify = await import("../src/lib/auto/notify");
  const { getDb } = await import("../src/lib/db");
  const ExcelJS = (await import("exceljs")).default;

  console.log("外部連携（カレンダー・書き出し・通知）試験");

  const NOW = new Date("2026-12-21T01:00:00.000Z"); // 12/21(月) 10:00 JST
  const created = "2026-12-21T00:55:00.000Z";
  const mk = (company: string, extra: Partial<{ contactName: string; email: string; phone: string; meta: Record<string, string | number> }> = {}) =>
    crm.createLead({ businessId: "oa", company, contactName: "山田", phone: "03-1234-5678", email: "yamada@example.test", at: created, ...extra });

  const tricky = mk("株式会社テスト, 商事; 東京\\支店", { contactName: "山田 太郎", meta: { area: "東京都", city: "千代田区", address: "丸の内1-1-1" } });
  const apptA = store.createAppointment({
    leadId: tricky.id,
    source: "booking",
    scheduledAt: "2026-12-23T10:00",
    notes: "予約ページ: 訪問 / メモ: 駐車場あり、受付で「営業部」\n2行目; セミコロン",
    at: created,
  })!;
  const leadB = mk("株式会社ロングネーム" + "長".repeat(60));
  const apptB = store.createAppointment({ leadId: leadB.id, source: "call", scheduledAt: "2026-12-22T15:30", notes: "架電でアポ", at: created })!;
  const leadC = mk("株式会社キャンセル");
  const apptC = store.createAppointment({ leadId: leadC.id, source: "manual", scheduledAt: "2026-12-24T09:00", at: created })!;
  const leadOld = mk("株式会社むかし");
  const apptOld = store.createAppointment({ leadId: leadOld.id, source: "manual", scheduledAt: "2026-10-01T10:00", at: "2026-09-20T00:00:00.000Z" })!;
  const leadUtc = mk("株式会社UTC");
  const apptUtc = store.createAppointment({ leadId: leadUtc.id, source: "email_reply", scheduledAt: "2026-12-25T05:00:00.000Z", at: created })!;
  const leadOther = crm.createLead({ businessId: "web", company: "株式会社ウェブ", at: created });
  const apptOther = store.createAppointment({ leadId: leadOther.id, source: "manual", scheduledAt: "2026-12-26T11:00", at: created })!;

  /* ------------------------------- ICS ------------------------------- */

  const feed = () => cal.calendarFeed({ now: NOW });
  const unfold = (ics: string) => ics.replace(/\r\n /g, "");
  const events = (ics: string) => unfold(ics).split("BEGIN:VEVENT").slice(1).map((e) => e.split("END:VEVENT")[0]);
  const eventOf = (ics: string, id: string) => events(ics).find((e) => e.includes(`UID:appt-${id}@`)) ?? "";

  await step("ICS: 構造（BEGIN/END の対応・CRLF・VTIMEZONE・必須項目）", () => {
    const ics = feed();
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
    assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
    assert.ok(!/[^\r]\n/.test(ics), "改行はすべて CRLF");
    const stack: string[] = [];
    for (const line of unfold(ics).split("\r\n")) {
      const b = /^BEGIN:(.+)$/.exec(line);
      const e = /^END:(.+)$/.exec(line);
      if (b) stack.push(b[1]);
      if (e) assert.equal(stack.pop(), e[1], `END:${e[1]} の対応`);
    }
    assert.equal(stack.length, 0);
    assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Tokyo/);
    assert.match(ics, /VERSION:2\.0/);
    assert.match(ics, /PRODID:/);
    for (const ev of events(ics)) {
      for (const k of ["UID:", "DTSTAMP:", "DTSTART", "DTEND", "SUMMARY:", "SEQUENCE:", "STATUS:"]) assert.ok(ev.includes(k), `${k} がある`);
    }
  });

  await step("ICS: 75オクテットで折り返し（UTF-8 の文字を割らない）", () => {
    const ics = feed();
    const enc = new TextEncoder();
    for (const line of ics.split("\r\n")) assert.ok(enc.encode(line).length <= 75, `長すぎる行: ${line}`);
    assert.ok(ics.includes("\r\n "), "長い行は折り返される");
    // 折り返し部分で文字化けしない（unfold して元に戻る）
    assert.ok(unfold(ics).includes(`SUMMARY:【アポ】株式会社ロングネーム${"長".repeat(60)}（法人直販・店舗機器／OA・ICT）`));
    const folded = cal.foldLine("X:" + "あ".repeat(100));
    for (const l of folded.split("\r\n")) assert.ok(enc.encode(l).length <= 75);
    assert.equal(folded.replace(/\r\n /g, ""), "X:" + "あ".repeat(100));
  });

  await step("ICS: エスケープ（, ; \\ 改行）", () => {
    assert.equal(cal.icsEscape("a,b;c\\d\ne\r\nf"), "a\\,b\\;c\\\\d\\ne\\nf");
    const ev = eventOf(feed(), apptA.id);
    assert.ok(ev.includes("SUMMARY:【アポ】株式会社テスト\\, 商事\\; 東京\\\\支店（法人直販・店舗機器／OA・ICT）"), ev);
    assert.ok(ev.includes("メモ: 予約ページ: 訪問 / メモ: 駐車場あり、受付で「営業部」\\n2行目\\; セミコロン"));
    assert.ok(ev.includes("担当者: 山田 太郎\\n電話: 03-1234-5678\\nメール: yamada@example.test\\n方法: 訪問"));
    assert.ok(ev.includes(`リード: https://sales.example.test/leads/${tricky.id}`));
    assert.ok(ev.includes("LOCATION:東京都千代田区丸の内1-1-1"), "訪問は住所を LOCATION に");
    assert.ok(!eventOf(feed(), apptB.id).includes("LOCATION:"), "電話は LOCATION なし");
  });

  await step("ICS: JST の時刻（TZID=Asia/Tokyo）・UTC 指定の変換・長さ60分", () => {
    const ics = feed();
    const a = eventOf(ics, apptA.id);
    assert.ok(a.includes("DTSTART;TZID=Asia/Tokyo:20261223T100000"));
    assert.ok(a.includes("DTEND;TZID=Asia/Tokyo:20261223T110000"));
    const u = eventOf(ics, apptUtc.id);
    assert.ok(u.includes("DTSTART;TZID=Asia/Tokyo:20261225T140000"), "05:00Z は JST 14:00");
    assert.match(a, /DTSTAMP:\d{8}T\d{6}Z/);
    assert.equal(cal.parseApptTime("2026-12-23T10:00")?.kind, "time");
    const t = cal.parseApptTime("2026-12-23T10:00") as { epoch: number };
    assert.equal(new Date(t.epoch).toISOString(), "2026-12-23T01:00:00.000Z");
    process.env.APPT_DURATION_MIN = "30";
    assert.ok(eventOf(feed(), apptA.id).includes("DTEND;TZID=Asia/Tokyo:20261223T103000"));
    delete process.env.APPT_DURATION_MIN;
  });

  await step("ICS: UID は安定・範囲（30日前〜90日後）・事業ごと", () => {
    const one = feed();
    const two = feed();
    const uids = (s: string) => events(s).map((e) => /UID:(.+)/.exec(e)![1].trim()).sort();
    assert.deepEqual(uids(one), uids(two));
    assert.ok(eventOf(one, apptA.id).includes(`UID:appt-${apptA.id}@automation-sales`));
    assert.equal(eventOf(one, apptOld.id), "", "範囲外（30日より前）は入れない");
    assert.equal(eventOf(one, apptB.id).includes("SEQUENCE:0"), true);
    const oa = cal.calendarFeed({ now: NOW, businessId: "oa" });
    assert.equal(eventOf(oa, apptOther.id), "", "事業で絞り込み");
    assert.ok(eventOf(oa, apptA.id));
    assert.ok(eventOf(one, apptOther.id));
    assert.ok(oa.includes("X-WR-CALNAME:営業アポ（法人直販・店舗機器／OA・ICT）"));
  });

  await step("ICS: キャンセルは STATUS:CANCELLED（7日間）・変更で SEQUENCE が上がる", () => {
    store.setAppointmentStatus(apptC.id, "canceled");
    const ev = eventOf(feed(), apptC.id);
    assert.ok(ev.includes("STATUS:CANCELLED"), ev);
    assert.ok(ev.includes("SEQUENCE:1"), "前回（予定）から変わったので 1");
    assert.ok(ev.includes(`LAST-MODIFIED:${NOW.toISOString().replace(/[-:]/g, "").replace(".000", "")}`));
    // 6日後もまだ載る・8日後は消える
    assert.ok(eventOf(cal.calendarFeed({ now: new Date(NOW.getTime() + 6 * 86_400_000) }), apptC.id).includes("STATUS:CANCELLED"));
    assert.equal(eventOf(cal.calendarFeed({ now: new Date(NOW.getTime() + 8 * 86_400_000) }), apptC.id), "");
    // 実施済み・不在は CONFIRMED のまま残る
    store.setAppointmentStatus(apptB.id, "done");
    const b = eventOf(feed(), apptB.id);
    assert.ok(b.includes("STATUS:CONFIRMED") && b.includes("状態: 実施済み") && b.includes("SEQUENCE:1"));
    store.setAppointmentStatus(apptB.id, "scheduled");
  });

  /* ------------------------------- トークン ------------------------------- */

  await step("購読トークン: 照合・.ics 付き・不正・再発行で古いURLは無効", () => {
    const t = cal.calendarToken();
    assert.ok(t.length >= 40 && /^[A-Za-z0-9_-]+$/.test(t));
    assert.equal(cal.calendarToken(), t, "同じトークンを返す");
    assert.ok(cal.checkCalendarToken(t));
    assert.ok(cal.checkCalendarToken(`${t}.ics`));
    assert.ok(!cal.checkCalendarToken(t.slice(0, -1) + (t.endsWith("A") ? "B" : "A")));
    assert.ok(!cal.checkCalendarToken(""));
    assert.ok(!cal.checkCalendarToken("short"));
    assert.ok(!cal.checkCalendarToken(null));
    const urls = cal.feedUrls("oa");
    assert.equal(urls.https, `https://sales.example.test/api/calendar/${t}.ics?biz=oa`);
    assert.equal(urls.webcal, `webcal://sales.example.test/api/calendar/${t}.ics?biz=oa`);
    const t2 = cal.regenerateCalendarToken();
    assert.notEqual(t2, t);
    assert.ok(!cal.checkCalendarToken(t), "古いトークンは無効");
    assert.ok(cal.checkCalendarToken(`${t2}.ics`));
  });

  await step("購読URLはログインなしで開ける（/api/calendar/ だけ）", async () => {
    const { isPublicPath } = await import("../src/lib/auth-edge");
    assert.ok(isPublicPath("/api/calendar/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG.ics"));
    assert.ok(!isPublicPath("/api/calendar"));
    assert.ok(!isPublicPath("/api/calendarx/abc"));
    assert.ok(!isPublicPath("/api/appointments/export"));
  });

  /* ------------------------------- 書き出し ------------------------------- */

  await step("CSV: BOM・列・CRLF・Excel の数式扱いを防ぐ・期間と事業の絞り込み", () => {
    const leadF = mk("=HYPERLINK(\"http://evil\")");
    store.createAppointment({ leadId: leadF.id, source: "manual", scheduledAt: "2026-12-28T13:00", at: created });
    const csv = cal.appointmentsCsv(cal.listForExport({}));
    assert.equal(csv.charCodeAt(0), 0xfeff);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    assert.equal(lines[0], cal.EXPORT_COLUMNS.map((c) => `"${c}"`).join(","));
    assert.equal(lines[0], '"日時","事業","会社名","担当者","電話","メール","方法","経路","状態","メモ","登録日時","リードURL"');
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`), "= で始まる値は ' を付ける");
    assert.ok(csv.includes(`"2026-12-23 10:00","法人直販・店舗機器／OA・ICT","株式会社テスト, 商事; 東京\\支店","山田 太郎","03-1234-5678","yamada@example.test","訪問","予約ページ","予定"`));
    assert.ok(csv.includes(`"2026-12-21 09:55","https://sales.example.test/leads/${tricky.id}"`));
    // 期間（JST・終了日を含む）
    const dec23 = cal.listForExport({ from: "2026-12-23", to: "2026-12-23" });
    assert.deepEqual(dec23.map((a) => a.id), [apptA.id]);
    const utcDay = cal.listForExport({ from: "2026-12-25", to: "2026-12-25" }); // UTC 表記は文字列比較で 2026-12-25T05… が入る
    assert.ok(utcDay.some((a) => a.id === apptUtc.id));
    const web = cal.listForExport({ businessId: "web" });
    assert.deepEqual(web.map((a) => a.id), [apptOther.id]);
    // 古い順
    const all = cal.listForExport({});
    assert.equal(all[0].id, apptOld.id);
  });

  await step("Excel: .xlsx を読み戻せる（見出し・値）", async () => {
    const buf = await cal.appointmentsXlsx(cal.listForExport({ from: "2026-12-23", to: "2026-12-23" }));
    assert.ok(buf.length > 1000);
    assert.equal(buf[0], 0x50); // "PK"
    assert.equal(buf[1], 0x4b);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(buf) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("アポ一覧")!;
    assert.ok(ws);
    const head = (ws.getRow(1).values as unknown[]).slice(1);
    assert.deepEqual(head, [...cal.EXPORT_COLUMNS]);
    const row = (ws.getRow(2).values as unknown[]).slice(1);
    assert.equal(row[0], "2026-12-23 10:00");
    assert.equal(row[2], "株式会社テスト, 商事; 東京\\支店");
    assert.equal(row[6], "訪問");
    assert.equal(row[8], "予定");
    assert.equal(ws.actualRowCount, 2);
  });

  /* ------------------------------- 通知 ------------------------------- */

  const d = getDb();
  const rowsFor = (apptId: string) => d.prepare("SELECT * FROM notify_events WHERE appointment_id=? ORDER BY channel").all(apptId) as Record<string, string | number>[];
  const drain = async (now = new Date(NOW.getTime() + 1000)) => {
    for (let i = 0; i < 20; i++) {
      await tick();
      await notify.processNotifyQueue(now);
      const n = Number((d.prepare("SELECT COUNT(*) AS n FROM notify_events WHERE status IN ('pending','sending') AND next_at<=?").get(now.toISOString()) as { n: number }).n);
      if (!n) return;
    }
  };

  await step("dry（既定）: 記録だけで送らない・送信先なしは「送信先なし」で記録", async () => {
    setEnv({});
    calls = [];
    notify.emitAppointmentEvent("created", apptA.id, { now: NOW });
    await drain();
    let rs = rowsFor(apptA.id);
    assert.equal(rs.length, 1);
    assert.equal(rs[0].channel, "none");
    assert.equal(rs[0].status, "skipped");
    setEnv({ ...LIVE_ENV, NOTIFY_MODE: "dry" });
    notify.emitAppointmentEvent("canceled", apptC.id, { now: NOW });
    await drain();
    rs = rowsFor(apptC.id);
    assert.equal(rs.length, 5);
    assert.ok(rs.every((r) => r.status === "dry"));
    assert.equal(calls.length, 0, "dry では fetch しない");
    assert.equal(notify.notifyMode(), "dry");
  });

  await step("live: 各チャネルの送り方（Slack・Chatwork・Google Chat・Teams・Webhook＋署名）", async () => {
    setEnv(LIVE_ENV);
    calls = [];
    responder = () => new Response("ok", { status: 200 });
    notify.emitAppointmentEvent("created", apptB.id, { now: NOW });
    await drain();
    assert.equal(calls.length, 5);
    const by = (host: string) => calls.find((c) => c.url.includes(host))!;
    const slack = by("hooks.slack.test");
    assert.equal(slack.method, "POST");
    const st = JSON.parse(slack.body).text as string;
    assert.ok(st.startsWith("【アポ獲得】株式会社ロングネーム"), st);
    assert.ok(st.includes("日時: 2026年12月22日(火) 15:30"));
    assert.ok(st.includes("経路: 架電") && st.includes("方法: 電話") && st.includes(`https://sales.example.test/leads/${leadB.id}`));
    const cw = by("api.chatwork.com");
    assert.equal(cw.url, "https://api.chatwork.com/v2/rooms/987654/messages");
    assert.equal(cw.headers["x-chatworktoken"], "cw-token-123");
    assert.match(cw.headers["content-type"], /application\/x-www-form-urlencoded/);
    const cwBody = new URLSearchParams(cw.body).get("body")!;
    assert.ok(cwBody.startsWith("[info][title]【アポ獲得】株式会社ロングネーム") && cwBody.endsWith("[/info]"));
    const gc = by("chat.googleapis.test");
    assert.ok(JSON.parse(gc.body).text.includes("【アポ獲得】"));
    const teams = by("webhook.office.test");
    assert.ok(JSON.parse(teams.body).text.includes("【アポ獲得】"));
    const hook = by("hooks.zapier.test");
    const j = JSON.parse(hook.body);
    assert.equal(j.type, "appointment.created");
    assert.equal(j.appointment.id, apptB.id);
    assert.equal(j.appointment.scheduled_at, "2026-12-22T15:30");
    assert.equal(j.appointment.scheduled_at_iso, "2026-12-22T06:30:00.000Z");
    assert.equal(j.appointment.company, leadB.company);
    assert.equal(j.appointment.business_name, "法人直販・店舗機器／OA・ICT");
    assert.equal(hook.headers["x-event-id"], j.event_id);
    assert.equal(hook.headers["x-event-type"], "appointment.created");
    const want = "sha256=" + createHmac("sha256", LIVE_ENV.APPT_WEBHOOK_SECRET).update(hook.body, "utf8").digest("hex");
    assert.equal(hook.headers["x-signature"], want, "HMAC-SHA256(secret, 生の本文)");
    assert.equal(notify.signBody(hook.body, LIVE_ENV.APPT_WEBHOOK_SECRET), want);
    assert.ok(rowsFor(apptB.id).every((r) => r.status === "sent" && Number(r.attempts) === 1));
  });

  await step("created は1回だけ（二重呼び出し・既存アポを返した場合は送らない）", async () => {
    calls = [];
    notify.emitAppointmentEvent("created", apptB.id, { now: NOW });
    await drain();
    assert.equal(calls.length, 0, "同じアポの created は重複させない");
    // 30分前に登録済みのアポを createAppointment が返した（重複）ケース
    const leadQ = mk("株式会社キュー");
    const q = store.createAppointment({ leadId: leadQ.id, source: "manual", scheduledAt: "2026-12-29T10:00", at: "2026-12-21T00:30:00.000Z" })!;
    notify.emitAppointmentEvent("created", q.id, { now: NOW });
    await drain();
    assert.equal(rowsFor(q.id).length, 0);
  });

  await step("日程変更: 変更前→変更後が本文と JSON に入る", async () => {
    calls = [];
    notify.emitAppointmentEvent("rescheduled", apptA.id, { previousAt: "2026-12-22T10:00", previousId: "prev-1", now: NOW });
    await drain();
    const slack = calls.find((c) => c.url.includes("slack"))!;
    assert.ok(JSON.parse(slack.body).text.includes("日時: 2026年12月22日(火) 10:00 → 2026年12月23日(水) 10:00"));
    const j = JSON.parse(calls.find((c) => c.url.includes("zapier"))!.body);
    assert.equal(j.type, "appointment.rescheduled");
    assert.equal(j.previous_scheduled_at, "2026-12-22T10:00");
    assert.equal(j.previous_appointment_id, "prev-1");
  });

  await step("再送: 5xx は 1分→5分→30分→2時間 と空けて最大5回で失敗に", async () => {
    setEnv({ NOTIFY_MODE: "live", APPT_WEBHOOK_URL: LIVE_ENV.APPT_WEBHOOK_URL, APPT_WEBHOOK_SECRET: "s" });
    calls = [];
    responder = () => new Response("down", { status: 503 });
    store.setAppointmentStatus(apptUtc.id, "no_show");
    notify.emitAppointmentEvent("no_show", apptUtc.id, { now: NOW });
    const get = () => rowsFor(apptUtc.id)[0];
    let t = NOW.getTime();
    await drain(new Date(t));
    // emit 直後の setImmediate は実時間で走るので、ここで試験用の時刻に揃える
    d.prepare("UPDATE notify_events SET next_at=? WHERE appointment_id=? AND status='pending'").run(new Date(t).toISOString(), apptUtc.id);
    d.prepare("UPDATE notify_events SET attempts=0 WHERE appointment_id=?").run(apptUtc.id);
    calls = [];
    await notify.processNotifyQueue(new Date(t));
    assert.equal(get().status, "pending");
    assert.equal(Number(get().attempts), 1);
    assert.equal(get().next_at, new Date(t + 60_000).toISOString());
    assert.match(String(get().last_error), /HTTP 503/);
    // 期限前は送らない
    await notify.processNotifyQueue(new Date(t + 30_000));
    assert.equal(calls.length, 1);
    const gaps = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];
    for (let i = 0; i < 4; i++) {
      t += gaps[i];
      await notify.processNotifyQueue(new Date(t));
      if (i < 3) {
        assert.equal(get().status, "pending");
        assert.equal(get().next_at, new Date(t + gaps[i + 1]).toISOString());
      }
    }
    assert.equal(calls.length, 5);
    assert.equal(get().status, "failed");
    assert.equal(Number(get().attempts), 5);
    await notify.processNotifyQueue(new Date(t + 10 * 3_600_000));
    assert.equal(calls.length, 5, "失敗後は送らない");
    // 再送ボタン → 成功
    responder = () => new Response("ok");
    assert.ok(notify.retryNotifyEvent(String(get().id), new Date(t)));
    await drain(new Date(t + 1000));
    assert.equal(get().status, "sent");
  });

  await step("再送: 4xx は再送しない・429 は再送・接続エラーは再送", async () => {
    const leadR = mk("株式会社リトライ");
    const r = store.createAppointment({ leadId: leadR.id, source: "manual", scheduledAt: "2026-12-30T10:00", at: created })!;
    responder = () => new Response("bad", { status: 400 });
    notify.emitAppointmentEvent("done", r.id, { now: NOW });
    await drain();
    assert.equal(rowsFor(r.id)[0].status, "failed");
    assert.equal(Number(rowsFor(r.id)[0].attempts), 1);
    responder = () => new Response("slow down", { status: 429 });
    notify.emitAppointmentEvent("canceled", r.id, { now: NOW });
    await drain();
    const c = rowsFor(r.id).find((x) => x.kind === "canceled")!;
    assert.equal(c.status, "pending");
    responder = () => {
      throw new TypeError("fetch failed");
    };
    notify.emitAppointmentEvent("no_show", r.id, { now: NOW });
    await drain();
    const n = rowsFor(r.id).find((x) => x.kind === "no_show")!;
    assert.equal(n.status, "pending");
    assert.match(String(n.last_error), /fetch failed/);
    responder = () => new Response("ok");
  });

  await step("hook は例外を投げない（存在しないID・null・テーブル障害・fetch 例外）", async () => {
    setEnv(LIVE_ENV);
    assert.doesNotThrow(() => notify.emitAppointmentEvent("created", "no-such-id"));
    assert.doesNotThrow(() => notify.emitAppointmentEvent("created", null));
    assert.doesNotThrow(() => notify.emitAppointmentEvent("created", undefined));
    const err = console.error;
    console.error = () => {};
    d.exec("ALTER TABLE notify_events RENAME TO notify_events_bak");
    try {
      assert.doesNotThrow(() => notify.emitAppointmentEvent("canceled", apptA.id, { now: NOW }));
    } finally {
      d.exec("ALTER TABLE notify_events_bak RENAME TO notify_events");
      console.error = err;
    }
    responder = () => {
      throw new Error("boom");
    };
    const leadH = mk("株式会社フック");
    const h = store.createAppointment({ leadId: leadH.id, source: "manual", scheduledAt: "2026-12-30T11:00", at: created })!;
    const t0 = Date.now();
    notify.emitAppointmentEvent("created", h.id, { now: NOW });
    assert.ok(Date.now() - t0 < 500, "送信を待たない");
    await drain();
    assert.ok(rowsFor(h.id).every((x) => x.status === "pending" && Number(x.attempts) === 1));
    responder = () => new Response("ok");
  });

  await step("今日のアポ（朝8時・1日1回・0件の日は送らない）", async () => {
    setEnv({ NOTIFY_MODE: "live", SLACK_WEBHOOK_URL: LIVE_ENV.SLACK_WEBHOOK_URL });
    responder = () => new Response("ok");
    const day = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 23, h - 9, m)); // 12/23 JST
    d.prepare("UPDATE notify_events SET status='failed' WHERE status IN ('pending','sending')").run(); // 前の試験の再送待ちを片付ける
    assert.equal(notify.maybeEnqueueDailySummary(day(8, 5)), false, "設定オフでは送らない");
    notify.saveNotifySettings({ dailySummary: true, dailyHour: 8 });
    assert.deepEqual(notify.getNotifySettings(), { dailySummary: true, dailyHour: 8 });
    assert.equal(notify.maybeEnqueueDailySummary(day(7, 59)), false, "8時前は送らない");
    calls = [];
    const r = await notify.processNotifyQueue(day(8, 5));
    assert.equal(r.daily, true);
    await drain(day(8, 6));
    assert.equal(calls.length, 1);
    const text = JSON.parse(calls[0].body).text as string;
    assert.ok(text.startsWith("【今日のアポ】12月23日(水) 1件"), text);
    assert.ok(text.includes("10:00 株式会社テスト, 商事; 東京\\支店（法人直販・店舗機器／OA・ICT） 訪問 山田 太郎様"));
    assert.equal(notify.maybeEnqueueDailySummary(day(9, 0)), false, "同じ日に2回送らない");
    // 0件の日
    calls = [];
    assert.equal(notify.maybeEnqueueDailySummary(new Date(Date.UTC(2027, 0, 5, 0, 0))), false);
    await drain();
    assert.equal(calls.length, 0);
  });

  await step("テスト送信（未設定は送らない・設定済みは送って履歴に残す）", async () => {
    setEnv({ NOTIFY_MODE: "dry", SLACK_WEBHOOK_URL: LIVE_ENV.SLACK_WEBHOOK_URL });
    calls = [];
    const no = await notify.sendTestNotification("chatwork");
    assert.equal(no.ok, false);
    assert.equal(calls.length, 0);
    const ok = await notify.sendTestNotification("slack");
    assert.equal(ok.ok, true, ok.message);
    assert.equal(calls.length, 1);
    assert.ok(JSON.parse(calls[0].body).text.includes("【テスト】"));
    const log = notify.listNotifyEvents({ limit: 500 });
    assert.ok(log.some((e) => e.kind === "test" && e.status === "sent" && e.channel === "slack"));
    responder = () => new Response("nope", { status: 404 });
    const bad = await notify.sendTestNotification("slack");
    assert.equal(bad.ok, false);
    assert.match(bad.message, /HTTP 404/);
    responder = () => new Response("ok");
  });

  await step("チャネルの状態（秘密は伏せる）", () => {
    setEnv({ ...LIVE_ENV, APPT_WEBHOOK_SECRET: "" });
    const info = notify.channelInfo();
    assert.equal(info.length, 5);
    assert.ok(info.every((c) => c.configured));
    assert.ok(!JSON.stringify(info).includes("cw-token-123"));
    assert.ok(!JSON.stringify(info).includes("/services/T/B/X"));
    assert.ok(info.find((c) => c.channel === "webhook")!.detail.includes("署名なし"));
    setEnv({ CHATWORK_API_TOKEN: "x" });
    assert.equal(notify.channelInfo().find((c) => c.channel === "chatwork")!.configured, false);
    assert.deepEqual(notify.configuredChannels(), []);
  });

  setEnv({});
  await tick();
  globalThis.fetch = realFetch;
  console.log(`\n${passed} 件 合格`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
