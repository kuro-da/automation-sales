/**
 * デモ用シーダーの試験（使い捨てDB・外部送信なし・APIキーなし）。
 *   npm run test:demo
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-demo-"));
const dbPath = join(dir, "demo-test.db");
// 「今日」を固定して決定的にする（同じ seed・同じ終点なら毎回同じDB）
const NOW = new Date("2026-12-18T09:30:00Z"); // 金曜 18:30 JST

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

type Row = Record<string, string | number | null>;

async function main() {
  const { seedDemo } = await import("./seed");

  await step("本番DB・相対パス・demo を含まないパスへのシードは拒否する", async () => {
    await assert.rejects(seedDemo({ dbPath: join(process.cwd(), "data", "portal.db"), quiet: true }));
    await assert.rejects(seedDemo({ dbPath: "data/demo/x.db", quiet: true }));
    await assert.rejects(seedDemo({ dbPath: join(process.cwd(), "data", "other.db"), quiet: true }));
  });

  const summary = await seedDemo({ dbPath, quiet: true, now: NOW });
  console.log(`  （シード ${(summary.ms / 1000).toFixed(1)}秒）`);

  const { getDb } = await import("../../src/lib/db");
  const store = await import("../../src/lib/auto/store");
  const analytics = await import("../../src/lib/auto/analytics");
  const exps = await import("../../src/lib/auto/experiments");
  const { BUSINESSES } = await import("../../src/lib/businesses");
  const db = getDb();
  const all = (sql: string, ...a: string[]) => db.prepare(sql).all(...a) as Row[];
  const one = (sql: string, ...a: string[]) => Number((db.prepare(sql).get(...a) as { n: number }).n) || 0;

  await step("シード先は一時ファイル（DATABASE_PATH）で、送信モードはすべて dry", () => {
    assert.equal(process.env.DATABASE_PATH, dbPath);
    assert.equal(process.env.MAIL_MODE, "dry");
    assert.equal(process.env.FORM_MODE, "dry");
    assert.equal(process.env.LINE_MODE, "dry");
    assert.equal(process.env.ANTHROPIC_API_KEY, "");
  });

  const active = BUSINESSES.filter((b) => !b.draft).map((b) => b.id);

  await step("下書き以外の全事業にリードがあり、件数が 120〜320 件", () => {
    for (const id of active) {
      const n = one("SELECT COUNT(*) AS n FROM leads WHERE business_id=?", id);
      assert.ok(n >= 120 && n <= 320, `${id}: ${n}件`);
    }
    assert.equal(one("SELECT COUNT(*) AS n FROM leads WHERE business_id NOT IN (" + active.map(() => "?").join(",") + ")", ...active), 0);
  });

  await step("各事業に送信・返信・架電・アポがある", () => {
    for (const b of summary.businesses) {
      assert.ok(b.sent >= 100, `${b.id} 送信 ${b.sent}`);
      assert.ok(b.replies >= 10, `${b.id} 返信 ${b.replies}`);
      assert.ok(b.calls >= 50, `${b.id} 架電 ${b.calls}`);
      assert.ok(b.appointmentsMtd >= 3 && b.appointmentsMtd <= 90, `${b.id} 今月のアポ ${b.appointmentsMtd}`);
    }
  });

  await step("今月のアポ数は事業ごとにばらつく（順調な事業と遅れている事業がある）", () => {
    const mtd = summary.businesses.map((b) => b.appointmentsMtd);
    assert.ok(Math.max(...mtd) - Math.min(...mtd) >= 10, `差が小さい: ${mtd.join(",")}`);
    assert.ok(new Set(mtd).size >= 3, `同じ値ばかり: ${mtd.join(",")}`);
    const total = store.countMonthAppointments(undefined, NOW);
    assert.equal(total, mtd.reduce((a, b) => a + b, 0));
  });

  await step("連絡先はすべて架空（example.jp ドメイン・0XX-0000-XXXX）", () => {
    const fake = (host: string) => /(^|\.)example\.jp$/.test(host) || /\.example$/.test(host);
    for (const r of all("SELECT email, phone, meta FROM leads")) {
      const email = String(r.email ?? "");
      if (email) assert.ok(fake(email.split("@")[1] ?? ""), `メール: ${email}`);
      if (r.phone) assert.match(String(r.phone), /^0\d{1,2}-0000-\d{4}$/, `電話: ${r.phone}`); // 番号違いの架電後は空になる
      const meta = JSON.parse(String(r.meta)) as Record<string, string>;
      for (const k of ["website", "sourceUrl", "contactForm", "checkedUrl"]) {
        if (meta[k]) assert.ok(fake(new URL(meta[k]).hostname), `${k}: ${meta[k]}`);
      }
    }
    for (const r of all("SELECT from_addr FROM inbound_messages")) {
      const from = String(r.from_addr);
      if (/^U[0-9a-f]{32}$/.test(from)) continue;
      assert.ok(fake(from.split("@")[1] ?? ""), `受信元: ${from}`);
    }
    for (const r of all("SELECT url FROM form_submissions")) assert.ok(fake(new URL(String(r.url)).hostname), `フォーム: ${r.url}`);
    // 送信済みメールの本文にも実在ドメインのリンクが混ざっていない（予約リンクは localhost）
    for (const r of all("SELECT body FROM outbox WHERE status='sent' AND channel='email' LIMIT 300")) {
      for (const m of String(r.body).matchAll(/https?:\/\/([^/\s]+)/g)) {
        assert.ok(fake(m[1]) || /^localhost(:\d+)?$/.test(m[1]), `本文のURL: ${m[0]}`);
      }
    }
  });

  await step("ファネルは単調（接触 ≥ 返信 ≥ アポ）— 今月・直近30日、全体と各事業", () => {
    for (const kind of ["month", "30d"]) {
      const period = analytics.resolvePeriod({ kind }, NOW);
      for (const id of [null, ...active]) {
        const r = analytics.getAnalytics({ businessId: id, period, now: NOW });
        const f = Object.fromEntries(r.funnel.map((x) => [x.key, x.value]));
        const label = `${kind}/${id ?? "全体"}: ${JSON.stringify(f)}`;
        assert.ok(f.leads >= f.researched, label);
        assert.ok(f.contacted >= f.replied, label);
        assert.ok(f.replied >= f.appointment, label);
        assert.ok(f.appointment >= f.done, label);
        assert.ok(f.appointment > 0, label);
      }
    }
  });

  await step("分析（内訳・日次推移・架電）が全事業で例外なく計算できる", () => {
    const period = analytics.resolvePeriod({ kind: "30d" }, NOW);
    for (const id of [null, ...active]) {
      const r = analytics.getAnalytics({ businessId: id, period, now: NOW });
      assert.ok(r.series.length >= 28);
      assert.ok(r.breakdowns.channel.length >= 1);
      assert.ok(r.calls.some((c) => c.count > 0));
    }
  });

  await step("アポの入口が複数（予約ページ・メール返信・架電・LINE）、すっぽかし・実施済みもある", () => {
    const sources = new Set(all("SELECT DISTINCT source FROM appointments").map((r) => String(r.source)));
    for (const s of ["booking", "email_reply", "call", "line"]) assert.ok(sources.has(s), `source ${s} がない: ${[...sources]}`);
    const statuses = new Set(all("SELECT DISTINCT status FROM appointments").map((r) => String(r.status)));
    for (const s of ["scheduled", "done", "no_show"]) assert.ok(statuses.has(s), `status ${s} がない`);
    assert.ok(one("SELECT COUNT(*) AS n FROM appointment_reminders") > 0);
    assert.ok(one("SELECT COUNT(*) AS n FROM outbox WHERE step_key LIKE 'NS-%'") > 0, "すっぽかしの再調整下書きがない");
  });

  await step("フォーム送信の結果に submitted / captcha / refused がある", () => {
    const st = new Set(all("SELECT DISTINCT status FROM form_submissions").map((r) => String(r.status)));
    for (const s of ["submitted", "captcha", "refused"]) assert.ok(st.has(s), `${s} がない: ${[...st]}`);
  });

  await step("返信の意図が複数あり、配信停止・お断りも含む", () => {
    const it = new Set(all("SELECT DISTINCT intent FROM inbound_messages").map((r) => String(r.intent)));
    for (const s of ["appointment_yes", "interested_question", "not_now", "negative", "unsubscribe"]) assert.ok(it.has(s), `${s} がない`);
  });

  await step("A/Bテスト: 割り当てがあり、勝者確定済みの実験と実行中の実験がある", () => {
    assert.ok(one("SELECT COUNT(*) AS n FROM experiment_assignments") > 200);
    const list = exps.listExperiments();
    assert.ok(list.some((e) => e.status === "concluded" && e.winner), "勝者確定の実験がない");
    const running = list.filter((e) => e.status === "running");
    assert.ok(running.length >= 2);
    assert.ok(running.some((e) => exps.experimentStats(e, { fresh: true }).totalSent > 50));
  });

  await step("エージェント実行ログが約30日分、週次レポートの履歴が複数週", () => {
    const days = new Set(all("SELECT started_at FROM agent_runs WHERE agent='cycle'").map((r) => analytics.jstDate(String(r.started_at))));
    assert.ok(days.size >= 28, `サイクル ${days.size}日分`);
    assert.ok(one("SELECT COUNT(*) AS n FROM weekly_reports") >= 3);
    assert.equal(one("SELECT COUNT(*) AS n FROM weekly_reports WHERE mode!='dry'"), 0);
  });

  await step("時刻は過去〜今の範囲（作成日時が未来にならない）", () => {
    const now = new Date(NOW.getTime() + 60_000).toISOString();
    for (const [t, c] of [["leads", "created_at"], ["outbox", "sent_at"], ["inbound_messages", "received_at"], ["appointments", "created_at"], ["call_logs", "created_at"], ["agent_runs", "started_at"]]) {
      assert.equal(one(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} > ?`, now), 0, `${t}.${c} に未来の時刻`);
    }
    const from = new Date(NOW.getTime() - 32 * 86_400_000).toISOString();
    assert.equal(one("SELECT COUNT(*) AS n FROM leads WHERE created_at < ?", from), 0);
  });

  console.log(`\nデモシーダーの試験: ${passed}件 合格`);
}

main()
  .then(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows で DB ハンドルが残る場合は放置（OSの一時フォルダ） */
    }
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
