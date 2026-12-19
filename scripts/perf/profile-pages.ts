/**
 * 画面ごとの「データ読み込み」の速さを測る（ページと同じ lib 関数を同じ順で呼ぶ）。本番DB（data/portal.db）には触れない。
 *
 *   npm run perf                              … デモDB（data/demo/demo.db）のコピーで測る
 *   npm run perf -- --scale 10                … デモDBを10倍に増やしたコピーで測る（リード・配信・受信・アポ・架電…すべて10倍）
 *   npm run perf -- --scale 10 --cycle        … 加えて、サイクル系の関数（runTick・架電キュー・清書/検査の候補選び）も測る
 *   npm run perf -- --db <絶対パス> --runs 5 --budget 1000 --only outbox,leads
 *
 * しくみ:
 *  - 元のDBは読み取り専用で開き、VACUUM INTO で一時フォルダにコピーしてから、そのコピーに DATABASE_PATH を向ける。
 *  - --scale N は、リードと、リードに紐づく行（配信・活動・アポ・受信・架電・レビュー・フォーム送信…）を N 倍に複製する
 *    （ID には「~k」を付けて別物にする。会社名にも「#k」を付ける）。
 *  - 各画面のローダーを1回ずつ空回し（スキーマ作成・索引作成を除くため）してから、--runs 回測って中央値を出す。
 *  - 予算（--budget、既定 1000ms）を超えた画面があれば終了コード1。
 *
 * ここで測るのはサーバー側のデータ読み込み（SQL＋JSの加工）。描画の重さは件数（1ページ50件など）で抑えている。
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORTAL = resolve(ROOT, "data", "portal.db").toLowerCase();

const args = process.argv.slice(2);
const opt = (name: string, fb?: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fb;
};
const flag = (name: string) => args.includes(name);

const SRC = resolve(opt("--db", join(ROOT, "data", "demo", "demo.db"))!);
const SCALE = Math.max(1, Math.floor(Number(opt("--scale", "1"))));
const RUNS = Math.max(1, Math.floor(Number(opt("--runs", "3"))));
const BUDGET = Number(opt("--budget", "1000"));
const ONLY = (opt("--only", "") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const CYCLE = flag("--cycle");
const KEEP = flag("--keep");

/* ------------------------------- DB の用意 ------------------------------- */

function prepareDb(): { path: string; dir: string } {
  if (SRC.toLowerCase() === PORTAL) throw new Error("data/portal.db は計測に使いません（--db でデモDBやコピーを指定してください）");
  if (!existsSync(SRC)) throw new Error(`DBがありません: ${SRC}（npm run demo:seed で作れます）`);
  const dir = join(tmpdir(), "automation-sales-perf", `${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `perf-x${SCALE}.db`);
  rmSync(path, { force: true });
  const src = new DatabaseSync(SRC, { readOnly: true });
  src.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  src.close();
  if (SCALE > 1) scaleDb(path, SCALE);
  return { path, dir };
}

/** 複製時に「~k」を付ける列（リード・配信・アポなどの ID と、それを指す列） */
const ID_COLS = new Set(["id", "lead_id", "outbox_id", "reply_outbox_id", "appointment_id", "message_id", "token_key"]);
/** リードに紐づくテーブル（auth・設定・実験の定義などは複製しない） */
const SCALE_TABLES = [
  "leads",
  "outbox",
  "activities",
  "appointments",
  "inbound_messages",
  "call_logs",
  "outbox_reviews",
  "form_submissions",
  "appointment_reminders",
  "booking_events",
  "experiment_assignments",
  "wr_personalized",
  "wr_review_hash",
  "call_scripts",
  "mail_sends",
  "mail_lead_box",
  "agent_runs",
  "line_messages",
  "line_link_codes",
];

function scaleDb(path: string, n: number) {
  const d = new DatabaseSync(path);
  const t0 = performance.now();
  const have = new Set((d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name));
  d.exec("BEGIN");
  for (const table of SCALE_TABLES) {
    if (!have.has(table)) continue;
    const cols = (d.prepare(`PRAGMA table_info("${table}")`).all() as { name: string; type: string; pk: number }[]).filter(
      // INTEGER の自動採番の主キーは複製時に振り直す
      (c) => !(c.pk === 1 && /int/i.test(c.type) && c.name === "id"),
    );
    const names = cols.map((c) => `"${c.name}"`).join(", ");
    const maxRowid = Number((d.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM "${table}"`).get() as { m: number }).m);
    for (let k = 1; k < n; k++) {
      const exprs = cols
        .map((c) => {
          if (ID_COLS.has(c.name)) return `CASE WHEN "${c.name}" IS NULL OR "${c.name}" = '' THEN "${c.name}" ELSE "${c.name}" || '~${k}' END`;
          if (table === "leads" && c.name === "company") return `"company" || ' #${k}'`;
          if (table === "line_link_codes" && c.name === "code") return `"code" || '${k}'`;
          return `"${c.name}"`;
        })
        .join(", ");
      d.exec(`INSERT OR IGNORE INTO "${table}" (${names}) SELECT ${exprs} FROM "${table}" WHERE rowid <= ${maxRowid}`);
    }
  }
  d.exec("COMMIT");
  const count = (t: string) => (have.has(t) ? Number((d.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n) : 0);
  console.log(
    `  ×${n} に複製（${Math.round(performance.now() - t0)}ms）: leads ${count("leads")} / outbox ${count("outbox")} / activities ${count("activities")} / inbound ${count(
      "inbound_messages",
    )} / appointments ${count("appointments")} / call_logs ${count("call_logs")}`,
  );
  d.close();
}

/* ------------------------------- 計測 ------------------------------- */

type Loader = () => unknown | Promise<unknown>;

async function main() {
  console.log(`画面のデータ読み込み計測  元DB: ${SRC}  ×${SCALE}  runs=${RUNS}  予算=${BUDGET}ms`);
  const { path, dir } = prepareDb();
  Object.assign(process.env, {
    DATABASE_PATH: path,
    AUTOPILOT_DISABLED: "1",
    REMINDERS_ENABLED: "0",
    MAIL_MODE: "dry",
    FORM_MODE: "dry",
    LINE_MODE: "dry",
    ANTHROPIC_API_KEY: "",
    SMTP_HOST: "",
    IMAP_HOST: "",
    LINE_CHANNEL_ACCESS_TOKEN: "",
    LINE_CHANNEL_SECRET: "",
  });

  const crm = await import("../../src/lib/crm");
  const store = await import("../../src/lib/auto/store");
  const inbox = await import("../../src/lib/auto/inbox");
  const calls = await import("../../src/lib/auto/calls");
  const reminders = await import("../../src/lib/auto/reminders");
  const pacing = await import("../../src/lib/auto/pacing");
  const orchestrator = await import("../../src/lib/auto/orchestrator");
  const readiness = await import("../../src/lib/auto/readiness");
  const analytics = await import("../../src/lib/auto/analytics");
  const learning = await import("../../src/lib/auto/learning");
  const reports = await import("../../src/lib/auto/reports");
  const line = await import("../../src/lib/auto/line");
  const formsender = await import("../../src/lib/auto/formsender");
  const booking = await import("../../src/lib/auto/booking");
  const experiments = await import("../../src/lib/auto/experiments");
  const mailboxes = await import("../../src/lib/auto/mailboxes");
  const worlds = await import("../../src/lib/worlds");
  const { BUSINESSES } = await import("../../src/lib/businesses");

  const PER = 50;
  const biz = BUSINESSES.find((b) => !b.draft)!.id;
  const DAY = 86_400_000;

  // 各ローダーは src/app の対応するページと同じ関数を呼ぶ（ページを変えたらここも合わせる）
  const pages: [string, Loader][] = [
    [
      "outbox",
      () => {
        const counts = crm.countOutboxByStatus({});
        const items = crm.listOutbox({ status: "draft", limit: 30, offset: 0 });
        crm.getLeadsByIds(items.map((i) => i.leadId));
        return counts;
      },
    ],
    [
      "outbox?q=&biz=",
      () => {
        const f = { businessId: biz, q: "株式会社" };
        crm.countOutboxByStatus(f);
        const items = crm.listOutbox({ status: "sent", ...f, limit: 30, offset: 30 });
        return crm.getLeadsByIds(items.map((i) => i.leadId));
      },
    ],
    [
      "leads",
      () => {
        const total = crm.countLeads({});
        return [total, crm.listLeads({ limit: PER, offset: PER * 3 })];
      },
    ],
    [
      "leads?q=&stage=",
      () => {
        const f = { q: "商", stage: "A" as const };
        return [crm.countLeads(f), crm.listLeads({ ...f, limit: PER })];
      },
    ],
    [
      "appointments",
      () => {
        store.getSettings();
        store.countMonthAppointmentsByBusiness();
        const f = { since: undefined, businessId: undefined };
        store.countAppointments(f);
        const appts = store.listAppointments({ ...f, limit: PER, offset: 0 });
        return reminders.resultDueSet(appts.filter((a) => a.status === "scheduled").map((a) => a.id));
      },
    ],
    [
      "calls",
      () => {
        const candidates = calls.callCandidates();
        calls.queueSummary({ candidates });
        const tasks = [...candidates];
        tasks.sort((a, b) => String(a.lead.meta.rank ?? "").localeCompare(String(b.lead.meta.rank ?? "")) || a.item.dueAt.localeCompare(b.item.dueAt));
        return inbox.todayCallStats();
      },
    ],
    ["calls/session", () => calls.sessionQueue({ limit: 40 })],
    [
      "inbox",
      () => {
        const stats = inbox.inboxStats();
        return [stats, inbox.listInbound({ limit: PER, offset: 0 })];
      },
    ],
    ["api/leads/search", () => crm.searchLeadOptions("商", { limit: 20 })],
    [
      "autopilot",
      () => {
        store.getSettings();
        pacing.planAll();
        orchestrator.cycleStatus();
        store.listAgentRuns({ limit: 300 });
        return readiness.readiness();
      },
    ],
    [
      "analytics",
      () => {
        analytics.analyticsBusinesses();
        return analytics.getAnalytics({ businessId: null, period: analytics.resolvePeriod({}) });
      },
    ],
    [
      "analytics?biz=",
      () => {
        // 画面では React の cache() で同じ期間のデータ読み込みを共有する（ここ＝画面の外では共有されないので、実際より遅めに出る）
        const now = new Date();
        analytics.getAnalytics({ businessId: biz, period: analytics.resolvePeriod({}) });
        learning.scoutFocusHints(biz, { now });
        return learning.bestSendHours(biz, { now });
      },
    ],
    [
      "dashboard",
      () => {
        crm.getBusinessStats();
        crm.leadBreakdown();
        crm.countOutboxByStatus();
        return crm.listOutboxWithLeads({ status: "draft", limit: 5 });
      },
    ],
    [
      "/ (world select)",
      () => {
        const all = crm.getAllWorldStats();
        crm.listWorldArtVersions();
        return worlds.allWorlds().map((b) => crm.worldStatsOf(all, b.id));
      },
    ],
    [
      "b/[id]",
      () => {
        crm.getWorldStats(biz);
        crm.leadBreakdown({ businessId: biz });
        crm.listBusinessActivities(biz, 7);
        crm.countLeads({ businessId: biz, stage: "B", stageEnteredBefore: new Date(Date.now() - 14 * DAY).toISOString() });
        crm.countOutbox({ businessId: biz });
        crm.listLeads({ businessId: biz, limit: 30 });
        return crm.listActiveDeals(biz, 6);
      },
    ],
    [
      "b/[id]/leads",
      () => {
        crm.leadBreakdown({ businessId: biz });
        crm.distinctLeadMeta("area", { businessId: biz });
        crm.distinctLeadMeta("type", { businessId: biz });
        const q = { businessId: biz, q: "店", meta: { verified: "no" } };
        return [crm.countLeads(q), crm.listLeads({ ...q, limit: PER })];
      },
    ],
    [
      "b/[id]/tasks",
      () => {
        const stalledQ = { businessId: biz, stage: "B" as const, stageEnteredBefore: new Date(Date.now() - 14 * DAY).toISOString() };
        const missingQ = { businessId: biz, noContact: true, excludeDone: true };
        crm.countOutbox({ status: "draft", businessId: biz });
        crm.countOutbox({ status: "approved", businessId: biz });
        crm.countLeads(stalledQ);
        crm.countLeads(missingQ);
        crm.listOutboxWithLeads({ status: "draft", businessId: biz, limit: 100 });
        crm.listLeads({ ...stalledQ, limit: 100 });
        return crm.listLeads({ ...missingQ, limit: 100 });
      },
    ],
    [
      "b/[id]/reports",
      () => {
        crm.listLeads({ businessId: biz });
        crm.countOutbox({ businessId: biz, status: "sent" });
        crm.countOutbox({ businessId: biz, status: "sent", channel: "email" });
        return crm.countOutbox({ businessId: biz, status: "sent", channel: "line" });
      },
    ],
    [
      "leads/[id]",
      () => {
        const lead = crm.listLeads({ limit: 1 })[0];
        if (!lead) return null;
        crm.getLead(lead.id);
        crm.listOutbox({ leadId: lead.id });
        return crm.listActivities(lead.id);
      },
    ],
    [
      "forms",
      () => {
        formsender.formConfig();
        formsender.countFormsTodayByStatus();
        formsender.listFormSubmissions(100);
        crm.countOutbox({ status: "approved", channel: "form" });
        return BUSINESSES.filter((b) => !b.draft).map((b) => formsender.getSenderProfile(b.id));
      },
    ],
    [
      "autopilot/line",
      () => {
        line.lineConfig();
        line.lineTodayStats();
        line.listLinkedLeads();
        line.listPendingFollows();
        line.listLineEvents(40);
        line.listLinkCodes(30);
        return crm.listOutboxWithLeads({ status: "approved", channel: "line" });
      },
    ],
    [
      "reports/weekly",
      () => {
        const now = new Date();
        const week = reports.lastCompletedWeek(now);
        const r = reports.buildWeeklyReport(now, { week, now });
        reports.renderWeeklyText(r);
        return reports.getWeeklySend(week.weekStart);
      },
    ],
    [
      "autopilot/reminders",
      () => {
        reminders.getReminderSettings();
        reminders.listUpcoming(new Date());
        reminders.listResultDue();
        return reminders.listReminders({ limit: 50 });
      },
    ],
    [
      "autopilot/booking",
      () => {
        const r = booking.getRules(biz);
        booking.groupByWeek(booking.availableSlots(biz, { rules: r }));
        booking.listBookings({ limit: 100 });
        return crm.listLeads({ businessId: biz, limit: 300 });
      },
    ],
    [
      "autopilot/experiments",
      () => {
        const all = experiments.listExperiments({});
        return all.map((e) => experiments.experimentStats(e));
      },
    ],
    ["autopilot/mailboxes", () => [mailboxes.mailCapacityToday(), mailboxes.poolPolicy()]],
  ];

  const cycle: [string, Loader][] = [
    ["cycle: nextCalls(50)", () => calls.nextCalls({ limit: 50 })],
    ["cycle: queueSummary", () => calls.queueSummary()],
    ["cycle: planAll", () => pacing.planAll()],
    ["cycle: planFor(1事業)", () => pacing.planFor(biz)],
    ["cycle: getWorldStats(全体)", () => crm.getWorldStats()],
    ["cycle: runTick (2回目以降)", () => crm.runTick()],
    ["cycle: listOutbox(approved)", () => crm.listOutbox({ status: "approved" })],
    ["cycle: leadOptions (旧・全件)", () => inbox.leadOptions()],
  ];
  if (CYCLE) {
    const writer = await import("../../src/lib/auto/writer");
    const reviewer = await import("../../src/lib/auto/reviewer");
    cycle.push(["cycle: personalizeDrafts(20)", () => writer.personalizeDrafts({ limit: 20 })]);
    cycle.push(["cycle: reviewDrafts(20)", () => reviewer.reviewDrafts({ limit: 20 })]);
  }

  const list = [...pages, ...(CYCLE ? cycle : [])].filter(([name]) => !ONLY.length || ONLY.some((o) => name.includes(o)));
  // 空回し（スキーマ・索引の作成、JIT を計測から外す）
  for (const [, fn] of list) await fn();
  // サーバーと同じく、イベントループを1周させて DB を開いた後の統計更新（db.ts の PRAGMA optimize）を走らせる
  await new Promise((r) => setImmediate(r));

  const rows: { name: string; ms: number }[] = [];
  for (const [name, fn] of list) {
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t = performance.now();
      await fn();
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    rows.push({ name, ms: times[Math.floor(times.length / 2)] });
  }

  console.log("");
  let over = 0;
  for (const r of rows) {
    const bad = !r.name.startsWith("cycle:") && r.ms > BUDGET;
    if (bad) over++;
    console.log(`  ${bad ? "✗" : "✓"} ${r.name.padEnd(30)} ${r.ms.toFixed(1).padStart(8)} ms`);
  }
  console.log(over ? `\n予算 ${BUDGET}ms を超えた画面: ${over}件` : `\nすべての画面が予算 ${BUDGET}ms 以内`);

  (await import("../../src/lib/db")).getDb().close();
  if (!KEEP) rmSync(dir, { recursive: true, force: true });
  else console.log(`DB: ${path}`);
  process.exitCode = over ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
