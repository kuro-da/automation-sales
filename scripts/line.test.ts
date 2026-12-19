/**
 * LINE 公式アカウント連携の試験（使い捨てDB・LINE API は fetch の差し替えで偽物・外部送信なし）。
 *   npm run test:line
 * 署名検証 → 友だち追加 → 連携コード → 連携済みの返信でアポ／配信停止 → 送信エージェント（dry / live・上限・二重送信なし）。
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-line-"));
process.env.DATABASE_PATH = join(dir, "line.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";
process.env.LINE_CHANNEL_SECRET = "test-channel-secret";
process.env.LINE_CHANNEL_ACCESS_TOKEN = "test-access-token";
process.env.LINE_MODE = "dry";
process.env.LINE_ADD_FRIEND_URL = "https://lin.ee/testfriend";
process.env.APP_URL = "https://sales.example.test";

/* ---------------------------- fetch の差し替え ---------------------------- */

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}
const calls: Call[] = [];
let pushStatus = 200;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("https://api.line.me/")) throw new Error(`想定外の外部通信: ${url}`);
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  calls.push({ method: init?.method ?? "GET", url, headers, body });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (url.endsWith("/v2/bot/info")) return json({ userId: "Ubot", basicId: "@test-bot", displayName: "テスト公式" });
  if (url.includes("/v2/bot/profile/")) return json({ userId: url.split("/").pop(), displayName: "山田太郎" });
  if (url.endsWith("/message/reply")) return json({});
  if (url.endsWith("/message/push")) return pushStatus === 200 ? json({ sentMessages: [{ id: "1" }] }) : json({ message: "error" }, pushStatus);
  return json({ message: "not found" }, 404);
}) as typeof fetch;

const pushes = () => calls.filter((c) => c.url.endsWith("/message/push"));
const replies = () => calls.filter((c) => c.url.endsWith("/message/reply"));
const textsOf = (c: Call) => ((c.body?.messages as { text: string }[]) ?? []).map((m) => m.text).join("\n");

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

const uid = (n: number) => "U" + n.toString(16).padStart(32, "0");
let evSeq = 0;
function ev(type: string, userId: string, extra: Record<string, unknown> = {}) {
  evSeq++;
  return {
    type,
    webhookEventId: `01TESTEVENT${String(evSeq).padStart(6, "0")}`,
    timestamp: Date.now(),
    mode: "active",
    replyToken: `reply-${evSeq}`,
    deliveryContext: { isRedelivery: false },
    source: { type: "user", userId },
    ...extra,
  };
}
const textEv = (userId: string, text: string) => ev("message", userId, { message: { type: "text", id: `m${evSeq + 1}`, text } });

async function main() {
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const line = await import("../src/lib/auto/line");
  const { sendLine } = await import("../src/lib/auto/linesender");
  const { personalizeDrafts } = await import("../src/lib/auto/writer");
  const { reviewDrafts } = await import("../src/lib/auto/reviewer");

  const secret = process.env.LINE_CHANNEL_SECRET!;
  const sign = (raw: string) => createHmac("sha256", secret).update(raw).digest("base64");
  async function deliver(events: unknown[]) {
    const raw = JSON.stringify({ destination: "Ubot", events });
    const r = line.receiveLineWebhook(raw, sign(raw));
    assert.equal(r.status, 200, r.message);
    await line.processLineEvents();
    return r;
  }

  const s = store.defaultSettings();
  store.saveSettings({ ...s, autoApprove: true, autoSend: true });
  const verified = { verified: "yes", rank: "A", score: 85, hook: "地域で長く続く運動教室" };

  console.log("LINE 連携の試験");

  await step("設定: lineConfig が mode・不足キー・上限を返す", () => {
    const c = line.lineConfig();
    assert.equal(c.mode, "dry");
    assert.equal(c.configured, true);
    assert.equal(c.dailyLimit, 200);
    const tok = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    assert.deepEqual(line.lineConfig().missing, ["LINE_CHANNEL_ACCESS_TOKEN"]);
    process.env.LINE_CHANNEL_ACCESS_TOKEN = tok;
  });

  await step("署名検証: 正しい署名は通り、改ざん・別の鍵・空は弾く", () => {
    const raw = JSON.stringify({ destination: "Ubot", events: [] });
    assert.equal(line.verifyLineSignature(raw, sign(raw)), true);
    assert.equal(line.verifyLineSignature(raw + " ", sign(raw)), false);
    assert.equal(line.verifyLineSignature(raw, createHmac("sha256", "other").update(raw).digest("base64")), false);
    assert.equal(line.verifyLineSignature(raw, ""), false);
    assert.equal(line.verifyLineSignature(raw, "!!!"), false);
    assert.equal(line.receiveLineWebhook(raw, "bad").status, 401);
    assert.equal(line.receiveLineWebhook(raw, sign(raw)).status, 200); // 「検証」ボタン（events 空）
  });

  await step("接続テスト: Bot 情報を取得", async () => {
    const r = await line.checkLineToken();
    assert.ok(r.ok, r.message);
    assert.match(r.message, /テスト公式/);
  });

  // 連携前のリード（スポーツ事業＝LINE が主チャネル）
  const gym = crm.createLead({ businessId: "sports", company: "株式会社テストジム", contactName: "山田", meta: verified });
  const user1 = uid(1);

  await step("連携コード: 6文字・同じリードは同じコード・案内文に友だち追加URL", () => {
    const code = line.lineLinkCode(gym.id);
    assert.match(code, /^[A-Z2-9]{6}$/);
    assert.equal(line.lineLinkCode(gym.id), code);
    const invite = line.lineInviteText(gym.id);
    assert.match(invite, /https:\/\/lin\.ee\/testfriend/);
    assert.ok(invite.includes(`コード ${code} を送ってください`));
  });

  await step("友だち追加 → 未連携として記録し、コードのお願いを返信（live）", async () => {
    process.env.LINE_MODE = "live";
    calls.length = 0;
    await deliver([ev("follow", user1)]);
    const pending = line.listPendingFollows();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].userId, user1);
    assert.equal(pending[0].displayName, "山田太郎", "プロフィールの表示名を取得");
    assert.equal(replies().length, 1);
    assert.match(textsOf(replies()[0]), /連携コード/);
  });

  await step("コード送信 → リードと連携（line_id 更新・活動記録）、お礼と予約リンクを返信", async () => {
    calls.length = 0;
    const code = line.lineLinkCode(gym.id);
    await deliver([textEv(user1, `コードです ${code.toLowerCase()}`)]);
    const lead = crm.getLead(gym.id)!;
    assert.equal(lead.lineId, user1);
    assert.equal(line.listPendingFollows().length, 0);
    assert.equal(line.listLinkedLeads()[0]?.leadId, gym.id);
    assert.ok(crm.listActivities(gym.id).some((a) => /LINE 友だち連携/.test(a.text)));
    assert.equal(replies().length, 1);
    const t = textsOf(replies()[0]);
    assert.match(t, /LINE連携ありがとうございます/);
    assert.match(t, /https:\/\/sales\.example\.test\/book\//);
    assert.equal(line.lineInviteText(gym.id), "", "連携済みなら案内文は不要");
  });

  await step("同じイベントの再送（同じ webhookEventId）は二重処理しない", async () => {
    calls.length = 0;
    const e = textEv(user1, "テスト");
    const first = await deliver([e]);
    const again = await deliver([{ ...e, deliveryContext: { isRedelivery: true } }]);
    assert.equal(first.stored, 1);
    assert.equal(again.stored, 0);
  });

  await step("使用済みコードを別の人が送っても乗っ取れない", async () => {
    calls.length = 0;
    await deliver([textEv(uid(9), line.lineLinkCode(gym.id))]);
    assert.equal(crm.getLead(gym.id)!.lineId, user1);
    assert.match(textsOf(replies()[0]), /別のアカウントで連携済み/);
  });

  await step("相対日時の読み替え（来週火曜14時 → 月日つき）", () => {
    const sat = new Date("2026-12-19T03:00:00Z"); // JST 12/19(土) 12:00
    assert.equal(line.relativeDateNote("来週火曜14時でお願いします", sat), "（LINE受信日からの読み替え: 12月22日（火）14:00）");
    assert.equal(line.relativeDateNote("明日の午後3時半", sat), "（LINE受信日からの読み替え: 12月20日（日）15:30）");
    assert.equal(line.relativeDateNote("12月24日 14時で", sat), "");
    assert.equal(line.relativeDateNote("ありがとうございます", sat), "");
  });

  await step("連携済みの「来週火曜14時でお願いします」→ 受付エージェントがアポ登録（source=line）", async () => {
    process.env.LINE_MODE = "dry";
    await deliver([textEv(user1, "来週火曜14時でお願いします")]);
    const appts = store.listAppointments().filter((a) => a.leadId === gym.id);
    assert.equal(appts.length, 1, JSON.stringify(line.listLineEvents(3)));
    assert.equal(appts[0].source, "line");
    assert.match(appts[0].scheduledAt ?? "", /T14:00/);
    assert.equal(crm.getLead(gym.id)!.status, "appointed");
    // 確認返信は LINE の下書きとして配信キューへ
    assert.ok(crm.listOutbox({ leadId: gym.id }).some((o) => o.channel === "line" && o.stepKey.startsWith("R-")));
  });

  await step("連携済みの「配信停止してください」→ 配信停止＋了承の返信", async () => {
    const shop = crm.createLead({ businessId: "food", company: "有限会社テスト食堂", meta: verified });
    const u = uid(2);
    await deliver([ev("follow", u), textEv(u, line.lineLinkCode(shop.id))]);
    assert.equal(crm.getLead(shop.id)!.lineId, u);
    process.env.LINE_MODE = "live";
    calls.length = 0;
    await deliver([textEv(u, "今後のご案内は不要です。配信停止してください。")]);
    assert.equal(crm.getLead(shop.id)!.unsubscribed, true);
    assert.match(textsOf(replies()[0]), /停止いたします/);
    process.env.LINE_MODE = "dry";
  });

  await step("ブロック（unfollow）→ meta.lineBlocked、再フォローで解除", async () => {
    const u = uid(3);
    const l = crm.createLead({ businessId: "sports", company: "株式会社ブロック体操", lineId: u, meta: verified });
    await deliver([ev("unfollow", u)]);
    assert.ok(crm.getLead(l.id)!.meta.lineBlocked);
    assert.equal(crm.getLead(l.id)!.unsubscribed, false, "ブロックは配信停止扱いにしない（LINE だけ止める）");
    await deliver([ev("follow", u)]);
    assert.equal(crm.getLead(l.id)!.meta.lineBlocked, undefined);
    await deliver([ev("unfollow", u)]); // 以降の送信試験ではブロック中のまま
  });

  // 送信エージェント用: 連携済み3件・未連携（@ハンドル）1件・ブロック1件
  const linkedLeads = [4, 5, 6].map((n) =>
    crm.createLead({ businessId: "sports", company: `株式会社送信テスト${n}`, contactName: "佐藤", lineId: uid(n), meta: verified }),
  );
  const handle = crm.createLead({ businessId: "food", company: "株式会社ハンドルのみ", lineId: "@handle-only", meta: verified });

  await step("下書き → 清書 → 検査で LINE 下書きが承認される", async () => {
    crm.runTick();
    await personalizeDrafts({ limit: 100 });
    await reviewDrafts({ limit: 100 });
    for (const l of [...linkedLeads, handle]) {
      const a1 = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey === "A1");
      assert.equal(a1?.channel, "line");
      assert.equal(a1?.status, "approved", `${l.company}: ${a1?.status}`);
    }
  });

  await step("自動送信オフなら何もしない", async () => {
    store.saveSettings({ ...store.getSettings(), autoSend: false });
    const r = await sendLine({ limit: 10 });
    assert.equal(r.summary, "自動送信オフ");
    store.saveSettings({ ...store.getSettings(), autoSend: true });
  });

  await step("dry: 送らずに記録、未連携は数えるだけ、2回目は空打ちしない", async () => {
    calls.length = 0;
    const r = await sendLine({ limit: 50 });
    assert.match(r.summary, /ドライラン \d+件/, r.summary);
    assert.match(r.summary, /友だち未連携 1件/, r.summary);
    assert.equal(pushes().length, 0);
    assert.equal(crm.listOutbox({ status: "sent" }).filter((o) => o.channel === "line").length, 0);
    const again = await sendLine({ limit: 50 });
    assert.match(again.summary, /ドライラン 0件/, again.summary);
  });

  await step("live: 1日上限で止まる（LINE_DAILY_LIMIT=2）", async () => {
    process.env.LINE_MODE = "live";
    process.env.LINE_DAILY_LIMIT = "2";
    calls.length = 0;
    const before = line.linePushedToday();
    const r = await sendLine({ limit: 50 });
    const sentNow = pushes().length;
    assert.equal(before + sentNow, 2, r.summary);
    assert.match(r.summary, /上限/);
    for (const p of pushes()) {
      assert.match(String(p.body?.to), /^U[0-9a-f]{32}$/);
      assert.ok(p.headers["x-line-retry-key"], "再送キー付き");
      assert.equal(p.headers.authorization, "Bearer test-access-token");
    }
  });

  await step("live: 上限を戻すと残りを送り、送信済みは二度送らない・未連携とブロックは送らない", async () => {
    process.env.LINE_DAILY_LIMIT = "200";
    calls.length = 0;
    const r = await sendLine({ limit: 50 });
    assert.ok(r.ok, r.summary);
    const again = await sendLine({ limit: 50 });
    assert.match(again.summary, /LINE 送信 0件/, again.summary);
    const all = line.listLinkedLeads();
    const toIds = new Set(calls.filter((c) => c.url.endsWith("/message/push")).map((c) => String(c.body?.to)));
    assert.ok(!toIds.has(uid(3)), "ブロック中には送らない");
    for (const l of linkedLeads) {
      const a1 = crm.listOutbox({ leadId: l.id }).find((o) => o.stepKey === "A1")!;
      assert.equal(a1.status, "sent", l.company);
    }
    const h = crm.listOutbox({ leadId: handle.id }).find((o) => o.stepKey === "A1")!;
    assert.equal(h.status, "approved", "友だち未連携は承認済みのまま");
    // 同じ下書きへの push は合計1回
    assert.ok(all.length >= 3);
    const sentRows = (await import("../src/lib/db")).getDb()
      .prepare("SELECT outbox_id, COUNT(*) AS n FROM line_messages WHERE kind='push' AND mode='live' AND ok=1 AND outbox_id IS NOT NULL GROUP BY outbox_id")
      .all() as { outbox_id: string; n: number }[];
    assert.ok(sentRows.length >= 3);
    assert.ok(sentRows.every((x) => Number(x.n) === 1), JSON.stringify(sentRows));
  });

  await step("live: API 失敗時は承認済みに戻し、同時実行でも二重送信しない", async () => {
    const extra = crm.createLead({ businessId: "sports", company: "株式会社同時実行", contactName: "鈴木", lineId: uid(7), meta: verified });
    crm.runTick();
    await personalizeDrafts({ limit: 100 });
    await reviewDrafts({ limit: 100 });
    const a1 = () => crm.listOutbox({ leadId: extra.id }).find((o) => o.stepKey === "A1")!;
    assert.equal(a1().status, "approved");
    pushStatus = 500;
    const fail = await sendLine({ limit: 50 });
    assert.equal(fail.ok, false);
    assert.equal(a1().status, "approved");
    pushStatus = 200;
    calls.length = 0;
    await Promise.all([sendLine({ limit: 50 }), sendLine({ limit: 50 })]);
    assert.equal(pushes().filter((p) => p.body?.to === uid(7)).length, 1);
    assert.equal(a1().status, "sent");
  });

  await step("画面用の集計が落ちない", () => {
    const st = line.lineTodayStats();
    assert.ok(st.pushed >= 4);
    assert.ok(line.listLineEvents(10).length > 0);
    assert.ok(line.listLinkCodes().length >= 2);
  });

  console.log(`\n${passed} 件すべて合格`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
