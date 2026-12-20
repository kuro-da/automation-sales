/**
 * 架電（人の電話）まわり。月50アポに届かない分を電話で埋めるため、
 * 「次に誰へ掛けるか（優先キュー）」「掛ける前の要点（ブリーフ）」「AIトークスクリプト（リードごとに1回だけ生成）」
 * 「結果の記録と後続の自動化（アポ確認メール・資料送付メール・再架電・番号無効化）」をここに集約する。
 *
 * - 結果記録は recordCallOutcome() だけを通す（二重送信でも1回しか記録しない）
 * - 作るメール下書き（AP- / M-）は markPersonalized 済み＝ライターは書き換えず、レビュアー→送信の通常経路に乗る
 * - AIスクリプトは与えた事実だけで作らせ、根拠のない数字などは warnings に残す（作り話を通さない）
 */
import { randomUUID } from "node:crypto";
import { autoDb, logCall, CALL_OUTCOME_LABEL, type CallOutcome } from "./store";
import { emitAppointmentEvent } from "./notify";
import { scheduleCallback } from "./inbox";
import { bookingUrl } from "./booking";
import { goalLinks } from "./orders";
import { orderCta, PRICE_CTA } from "../sequences";
import { checkText, dateOptions, markPersonalized, unverifiedLabels, errMsg } from "./wr-checks";
import { generateStructured, hasApiKey, MODEL } from "../anthropic";
import { getBusiness, type Business } from "../businesses";
import { getLead, getOutboxItem, listActivities, listOutbox, listOutboxWithLeads, logActivity, type Lead, type OutboxItem } from "../crm";
import type { Stage } from "../sequences";

/* ------------------------------- tables ------------------------------- */

let ready = false;
function db() {
  const d = autoDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS call_scripts (
        lead_id TEXT PRIMARY KEY, script TEXT NOT NULL, warnings TEXT NOT NULL DEFAULT '[]',
        model TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_call_logs_lead ON call_logs(lead_id, created_at);
    `);
    ready = true;
  }
  return d;
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? "" : String(v));
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** 不在のときの再架電は最大3回まで（4回目の不在で打ち切り） */
export const MAX_ABSENT_RETRIES = 3;

/* ------------------------------ JST helpers ------------------------------ */

function jst(d: Date) {
  const j = new Date(d.getTime() + 9 * HOUR);
  return { y: j.getUTCFullYear(), mo: j.getUTCMonth(), d: j.getUTCDate(), wd: j.getUTCDay(), h: j.getUTCHours() + j.getUTCMinutes() / 60 };
}

/** JST の (日付, 時) を ISO に */
function jstAt(base: Date, addDays: number, hour: number): Date {
  const j = jst(base);
  return new Date(Date.UTC(j.y, j.mo, j.d + addDays, Math.floor(hour), Math.round((hour % 1) * 60)) - 9 * HOUR);
}

/** "YYYY-MM-DDTHH:mm"（JST）が実在する日時か */
export function validLocalDatetime(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return false;
  const [d, t] = v.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const x = new Date(Date.UTC(y, mo - 1, da, h, mi));
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === da && x.getUTCHours() === h && x.getUTCMinutes() === mi;
}

function fmtLocal(v: string): string {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return v;
  const wd = ["日", "月", "火", "水", "木", "金", "土"][new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
  return `${Number(m[2])}月${Number(m[3])}日（${wd}）${m[4]}:${m[5]}`;
}

/* ------------------------------ call window ------------------------------ */

export interface CallWindow {
  kind: "restaurant" | "clinic" | "retail" | "office";
  label: string; // 例: 14〜17時（ランチ後・仕込み前）
  ranges: [number, number][]; // JST の時（開始, 終了）
}

const WINDOWS: Record<CallWindow["kind"], Omit<CallWindow, "kind">> = {
  restaurant: { label: "14〜17時（ランチ後・仕込み前）", ranges: [[14, 17]] },
  clinic: { label: "13〜15時（午前診と午後診の間）", ranges: [[13, 15]] },
  retail: { label: "10〜11時・14〜16時（開店直後と昼過ぎ）", ranges: [[10, 11], [14, 16]] },
  office: { label: "10〜11時・13〜16時（朝礼後・昼休み明け）", ranges: [[10, 11], [13, 16]] },
};

/** 業種（meta.type 等）から、つながりやすい時間帯を推定する */
export function callWindowFor(lead: Pick<Lead, "meta" | "company">): CallWindow {
  const t = `${s(lead.meta.type)} ${s(lead.meta.brand)} ${lead.company}`;
  let kind: CallWindow["kind"] = "office";
  if (/飲食|レストラン|居酒屋|焼肉|焼き肉|ラーメン|カフェ|喫茶|食堂|料理|寿司|鮨|そば|うどん|バー|ダイニング|ホテル|旅館|弁当|精肉|肉/.test(t)) kind = "restaurant";
  else if (/医院|クリニック|歯科|病院|整骨|接骨|鍼灸|美容|サロン|理容|ネイル|エステ/.test(t)) kind = "clinic";
  else if (/小売|商店|ショップ|販売店|スーパー|ストア|薬局|ドラッグ/.test(t)) kind = "retail";
  return { kind, ...WINDOWS[kind] };
}

/** 今が架電に向く時間か: 2=推奨帯 / 1=営業時間内（平日9〜18時） / 0=時間外 */
export function windowFit(w: CallWindow, now = new Date()): 0 | 1 | 2 {
  const j = jst(now);
  if (j.wd === 0 || j.wd === 6) return 0;
  if (w.ranges.some(([a, b]) => j.h >= a && j.h < b)) return 2;
  return j.h >= 9 && j.h < 18 ? 1 : 0;
}

/** 次に推奨帯が始まる時刻（再架電の予約用）。n で帯をずらし、毎回同じ時間に掛けない */
export function nextWindowSlot(w: CallWindow, from: Date, n = 0): Date {
  const starts = w.ranges.map(([a]) => a);
  for (let add = 1; add < 10; add++) {
    const day = jstAt(from, add, 0);
    const wd = jst(day).wd;
    if (wd === 0 || wd === 6) continue;
    return jstAt(from, add, starts[n % starts.length]);
  }
  return new Date(from.getTime() + DAY);
}

/* -------------------------------- logs -------------------------------- */

export interface CallLog {
  outcome: CallOutcome;
  label: string;
  note: string;
  at: string;
}

export function listCallLogs(leadId: string): CallLog[] {
  return (db().prepare("SELECT outcome, note, created_at FROM call_logs WHERE lead_id=? ORDER BY created_at DESC").all(leadId) as Row[]).map((r) => ({
    outcome: s(r.outcome) as CallOutcome,
    label: CALL_OUTCOME_LABEL[s(r.outcome) as CallOutcome] ?? s(r.outcome),
    note: s(r.note),
    at: s(r.created_at),
  }));
}

/** 直近の「つながった」結果（不在以外）より後の不在回数＝連続不在 */
export function absentStreak(leadId: string): number {
  let n = 0;
  for (const l of listCallLogs(leadId)) {
    if (l.outcome !== "absent") break;
    n++;
  }
  return n;
}

/**
 * 複数リードの架電履歴の要約（連続不在・直近の結果・回数）をまとめて読む（リードごとの SELECT を避ける）。
 * absentStreak() / listCallLogs()[0] と同じ結果。
 */
export function callLogSummaries(leadIds: Iterable<string>): Map<string, { absentStreak: number; lastOutcome: CallOutcome | null; calls: number }> {
  const out = new Map<string, { absentStreak: number; lastOutcome: CallOutcome | null; calls: number }>();
  const ids = [...new Set(leadIds)].filter(Boolean);
  const d = db();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = d
      .prepare(`SELECT lead_id, outcome FROM call_logs WHERE lead_id IN (${chunk.map(() => "?").join(",")}) ORDER BY lead_id, created_at DESC`)
      .all(...chunk) as Row[];
    let cur = "";
    let broke = false;
    for (const r of rows) {
      const id = s(r.lead_id);
      let e = out.get(id);
      if (!e) out.set(id, (e = { absentStreak: 0, lastOutcome: s(r.outcome) as CallOutcome, calls: 0 }));
      if (id !== cur) (cur = id), (broke = false);
      e.calls++;
      if (!broke) {
        if (s(r.outcome) === "absent") e.absentStreak++;
        else broke = true;
      }
    }
  }
  return out;
}

/* -------------------------------- brief -------------------------------- */

export interface CallBrief {
  leadId: string;
  company: string;
  contactName: string;
  phone: string;
  businessId: string;
  businessName: string;
  type: string;
  area: string;
  website: string;
  contactForm: string;
  department: string;
  rank: string;
  score: number;
  verified: string;
  fit: string[]; // なぜこの会社か（調査の根拠）
  cta: string;
  guardrails: string[];
  touches: { at: string; text: string }[]; // これまでの接触（新しい順）
  lastOutcome: CallLog | null;
  attempts: { calls: number; absentStreak: number };
  window: CallWindow & { fitNow: 0 | 1 | 2 };
  bookingUrl: string;
  /** 注文がゴールの事業: その場で送れる注文・価格表の計測リンク（未設定なら undefined） */
  orderUrl?: string;
  priceUrl?: string;
  conversionLabel?: string;
  notes: string;
}

/** 掛ける前の要点（決定論・AI不要）。 */
export function buildCallBrief(lead: Lead, now = new Date()): CallBrief {
  const b = getBusiness(lead.businessId);
  const m = lead.meta;
  const fit: string[] = [];
  for (const [label, k] of [
    ["適合理由", "fitReason"],
    ["切り口", "hook"],
    ["根拠", "evidence"],
  ] as const) {
    const v = s(m[k]).trim();
    if (v) fit.push(`${label}: ${v.slice(0, 300)}`);
  }
  if (lead.notes.trim()) fit.push(`メモ: ${lead.notes.trim().slice(0, 300)}`);

  const touches: { at: string; text: string }[] = [];
  for (const o of listOutbox({ leadId: lead.id })) {
    if (o.status !== "sent" || o.channel === "call") continue;
    touches.push({ at: o.sentAt ?? o.dueAt, text: `${CHANNEL_LABEL[o.channel] ?? o.channel}送信: ${o.subject}` });
  }
  const logs = listCallLogs(lead.id);
  for (const l of logs) touches.push({ at: l.at, text: `架電: ${l.label}${l.note ? `（${l.note.slice(0, 80)}）` : ""}` });
  for (const a of listActivities(lead.id)) {
    if (/^返信受信|^アポ登録|フォーム送信|予約/.test(a.text)) touches.push({ at: a.createdAt, text: a.text.slice(0, 120) });
  }
  touches.sort((x, y) => y.at.localeCompare(x.at));

  const w = callWindowFor(lead);
  const g = goalLinks(lead.id, lead.businessId, now);
  return {
    leadId: lead.id,
    company: lead.company,
    contactName: lead.contactName,
    phone: lead.phone,
    businessId: lead.businessId,
    businessName: b?.name ?? lead.businessId,
    type: s(m.type),
    area: [s(m.area), s(m.city)].filter(Boolean).join(" "),
    website: s(m.website || m.sourceUrl),
    contactForm: s(m.contactForm),
    department: s(m.department),
    rank: s(m.rank).toUpperCase(),
    score: Number(m.score ?? 0) || 0,
    verified: s(m.verified),
    fit,
    cta: b?.cta ?? "",
    guardrails: b?.guardrails ?? [],
    touches: touches.slice(0, 8),
    lastOutcome: logs[0] ?? null,
    attempts: { calls: logs.length, absentStreak: absentStreak(lead.id) },
    window: { ...w, fitNow: windowFit(w, now) },
    bookingUrl: bookingUrl(lead.id, now),
    orderUrl: g.orderLink,
    priceUrl: g.priceLink,
    conversionLabel: g.orderLink || g.priceLink ? g.label : undefined,
    notes: lead.notes,
  };
}

const CHANNEL_LABEL: Record<string, string> = { email: "メール", form: "フォーム", line: "LINE", call: "架電" };

/* -------------------------------- queue -------------------------------- */

export interface QueueEntry {
  item: OutboxItem;
  lead: Lead;
  priority: number;
  reasons: string[];
  isCallback: boolean;
}

const RANK_PTS: Record<string, number> = { S: 40, A: 30, B: 20, C: 10 };

export interface QueueSummary {
  due: number;
  callbacks: number;
  noPhone: number;
  inWindow: number;
  byBusiness: Record<string, number>;
}

/**
 * 架電の候補（未送信の架電アイテム＋リード）。並びは draft → approved、各期日の新しい順。
 * /calls の一覧と queueSummary で同じものを使い回せるように公開している。
 */
export function callCandidates(opts: { businessId?: string; dueBefore?: string } = {}): { item: OutboxItem; lead: Lead }[] {
  const out: { item: OutboxItem; lead: Lead }[] = [];
  // 性能: 架電アイテムとリードを1回のクエリで読む（全ドラフトを読んでアイテムごとに getLead していた）
  for (const status of ["draft", "approved"] as const) {
    out.push(...listOutboxWithLeads({ status, channel: "call", dueBefore: opts.dueBefore, businessId: opts.businessId, activeLeadsOnly: true }));
  }
  return out;
}

function pool(now: Date, businessId?: string, candidates?: { item: OutboxItem; lead: Lead }[]) {
  const endOfDay = jstAt(now, 1, 0).toISOString();
  const nowIso = now.toISOString();
  const out: { item: OutboxItem; lead: Lead }[] = [];
  let noPhone = 0;
  {
    for (const { item, lead } of candidates ?? callCandidates({ dueBefore: endOfDay, businessId })) {
      if (item.channel !== "call" || item.status === "sent" || item.status === "skipped") continue;
      const isCb = item.stepKey.startsWith("CB-");
      // 再架電は約束の時刻が来てから。シーケンスの架電タスクは当日分から
      if (isCb ? item.dueAt > nowIso : item.dueAt >= endOfDay) continue;
      if (lead.unsubscribed || lead.stage === "done" || lead.status === "won" || lead.status === "lost") continue;
      if (businessId && lead.businessId !== businessId) continue;
      if (!lead.phone.trim() || lead.meta.phoneInvalid) {
        noPhone++;
        continue;
      }
      out.push({ item, lead });
    }
  }
  return { out, noPhone };
}

/**
 * 次に掛けるべき架電の優先キュー（1リード1件）。
 * 点数 = ランク + スコア + 約束した再架電 + 時間帯の合い具合 − 連続不在。
 */
export function nextCalls(opts: { businessId?: string; limit?: number; now?: Date } = {}): QueueEntry[] {
  const now = opts.now ?? new Date();
  return rankQueue(pool(now, opts.businessId).out, now, opts.limit);
}

function rankQueue(out: { item: OutboxItem; lead: Lead }[], now: Date, limit?: number): QueueEntry[] {
  const logs = callLogSummaries(out.map((x) => x.lead.id));
  const byLead = new Map<string, QueueEntry>();
  for (const { item, lead } of out) {
    const reasons: string[] = [];
    const rank = s(lead.meta.rank).toUpperCase();
    let p = RANK_PTS[rank] ?? 15;
    if (rank) reasons.push(`ランク${rank}`);
    const score = Math.max(0, Math.min(100, Number(lead.meta.score ?? 0) || 0));
    p += score / 10;
    const isCallback = item.stepKey.startsWith("CB-");
    const log = logs.get(lead.id);
    const streak = log?.absentStreak ?? 0;
    if (isCallback) {
      const promised = log?.lastOutcome === "callback";
      const late = Math.max(0, now.getTime() - Date.parse(item.dueAt)) / HOUR;
      if (promised) {
        p += 25 + Math.min(10, late * 2); // 相手と約束した時刻。遅れるほど優先
        reasons.push("約束の再架電");
      } else {
        p += 5;
        reasons.push("再架電");
      }
    } else if (item.dueAt < jstAt(now, 0, 0).toISOString()) {
      p += 5;
      reasons.push("期日超過");
    }
    const fit = windowFit(callWindowFor(lead), now);
    p += fit === 2 ? 12 : fit === 1 ? 0 : -25;
    if (fit === 2) reasons.push("今がつながりやすい時間帯");
    if (fit === 0) reasons.push("時間外");
    if (streak) {
      p -= streak * 6;
      reasons.push(`不在${streak}回`);
    }
    const entry: QueueEntry = { item, lead, priority: Math.round(p * 10) / 10, reasons, isCallback };
    const prev = byLead.get(lead.id);
    if (!prev || entry.priority > prev.priority) byLead.set(lead.id, entry);
  }
  return [...byLead.values()]
    .sort((a, b) => b.priority - a.priority || (a.item.dueAt < b.item.dueAt ? -1 : a.item.dueAt > b.item.dueAt ? 1 : 0))
    .slice(0, Math.max(1, Math.min(500, limit ?? 50)));
}

/**
 * 架電キューの件数まとめ。candidates に callCandidates() の結果を渡すと、読み直さずにそれを使う（/calls で一覧と共有）。
 */
export function queueSummary(opts: { businessId?: string; now?: Date; candidates?: { item: OutboxItem; lead: Lead }[] } = {}): QueueSummary {
  const now = opts.now ?? new Date();
  const { out, noPhone } = pool(now, opts.businessId, opts.candidates); // 1回だけ読む（従来は pool を2回作っていた）
  const q = rankQueue(out, now, 500);
  const byBusiness: Record<string, number> = {};
  for (const e of q) byBusiness[e.lead.businessId] = (byBusiness[e.lead.businessId] ?? 0) + 1;
  return {
    due: q.length,
    callbacks: q.filter((e) => e.isCallback).length,
    noPhone,
    inWindow: q.filter((e) => windowFit(callWindowFor(e.lead), now) === 2).length,
    byBusiness,
  };
}

/* ------------------------------ AI script ------------------------------ */

export interface CallScript {
  opener: string; // 30秒の第一声
  questions: string[]; // ヒアリング3つ
  objections: { objection: string; rebuttal: string }[]; // よくある断り文句3つ
  closing: string; // 候補日2つを出すクロージング
  dates: string[];
}

export interface CachedScript {
  script: CallScript;
  warnings: string[];
  model: string;
  createdAt: string;
}

export function getCachedScript(leadId: string): CachedScript | null {
  const r = db().prepare("SELECT * FROM call_scripts WHERE lead_id=?").get(leadId) as Row | undefined;
  if (!r) return null;
  try {
    return { script: JSON.parse(s(r.script)), warnings: JSON.parse(s(r.warnings) || "[]"), model: s(r.model), createdAt: s(r.created_at) };
  } catch {
    return null;
  }
}

function saveScript(leadId: string, c: CachedScript) {
  db()
    .prepare(
      `INSERT INTO call_scripts (lead_id, script, warnings, model, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(lead_id) DO UPDATE SET script=excluded.script, warnings=excluded.warnings, model=excluded.model, created_at=excluded.created_at`,
    )
    .run(leadId, JSON.stringify(c.script), JSON.stringify(c.warnings), c.model, c.createdAt);
}

const SCRIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["opener", "questions", "objections", "closing"],
  properties: {
    opener: { type: "string", description: "30秒（150〜220字）で話せる第一声。名乗り・用件・相手にとっての利点・1分だけ時間をもらう依頼" },
    questions: { type: "array", items: { type: "string" }, description: "課題を引き出すヒアリング質問を3つ" },
    objections: {
      type: "array",
      description: "この業種で想定される断り文句と切り返しを3つ",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["objection", "rebuttal"],
        properties: { objection: { type: "string" }, rebuttal: { type: "string" } },
      },
    },
    closing: { type: "string", description: "指定の候補日2つをそのまま使い、どちらか選んでもらうクロージング" },
  },
} as const;

const SYSTEM = `あなたは日本のBtoB電話営業のトークスクリプト作成者です。人の営業担当がそのまま読み上げる台本を作ります。
厳守:
- 与えられた事実（相手企業の調査情報・自社の商材情報）だけを使う。実績・数字・事例・相手の状況を作らない。分からないことは質問にする。
- 「ガードレール」は必ず守る。保証・断定・誇大な表現はしない。既存の取引先を否定しない。
- 「未確認」とされた項目には触れない。
- 丁寧だが簡潔な話し言葉。1文を短く。相手の時間を尊重する。
- 断られても手ぶらで終わらない（資料送付・再架電日など次の接点を取る）切り返しにする。
- クロージングは指定された2つの候補日をそのまま提示する。`;

const inflight = new Map<string, Promise<CachedScript | null>>();

/**
 * AIでリード専用のトークスクリプトを作る（リードごとに1回だけ。キャッシュ済みならそれを返す）。
 * APIキーが無ければ null（画面は架電タスクのテンプレ台本を使う）。
 */
export async function aiCallScript(leadId: string, opts: { force?: boolean; now?: Date } = {}): Promise<CachedScript | null> {
  if (!opts.force) {
    const c = getCachedScript(leadId);
    if (c) return c;
  }
  if (!hasApiKey()) return null;
  const running = inflight.get(leadId);
  if (running) return running;
  const p = (async () => {
    const lead = getLead(leadId);
    const b = lead ? getBusiness(lead.businessId) : undefined;
    if (!lead || !b) return null;
    const brief = buildCallBrief(lead, opts.now);
    const dates = dateOptions(2, opts.now);
    const facts = [
      `## 相手企業`,
      `- 会社名: ${lead.company}`,
      lead.contactName ? `- 担当者: ${lead.contactName}` : `- 担当者: 不明（受付から${brief.department || "担当部署"}につないでもらう）`,
      brief.type && `- 業種: ${brief.type}`,
      brief.area && `- 地域: ${brief.area}`,
      brief.website && `- Webサイト: ${brief.website}`,
      ...brief.fit.map((f) => `- ${f}`),
      brief.touches.length ? `- これまでの接触: ${brief.touches.slice(0, 4).map((t) => t.text).join(" / ")}` : "- これまでの接触: なし（初めての電話）",
      ``,
      `## 自社（${b.sender}）`,
      `- 事業: ${b.name}`,
      `- 主な対象: ${b.audience}`,
      `- 提供価値: ${b.offering}`,
      `- 入口の商材: ${b.hook}（${b.hookPitch}）`,
      `- ゴール: ${b.cta}`,
      ...(brief.orderUrl || brief.priceUrl
        ? [`- 注文の導線: 価格表・注文サイトのURLをメール/SMSで送れる。その場で「${brief.conversionLabel || "注文"}」を希望されたら、URLを送ると伝える（URLそのものは読み上げない）`]
        : []),
      `- 安心材料の型: ${b.proof}`,
      ...(b.info ? [...b.info.company, ...b.info.product].filter(([, v]) => !v.includes("未確認")).map(([k, v]) => `- ${k}: ${v}`) : []),
      `- ガードレール: ${b.guardrails.join(" / ")}`,
      unverifiedLabels(b).length ? `- 未確認（触れない）: ${unverifiedLabels(b).join("・")}` : "",
      ``,
      `## クロージングで出す候補日`,
      ...dates.map((d) => `- ${d}`),
    ]
      .filter((x) => typeof x === "string")
      .join("\n");
    const out = await generateStructured<Omit<CallScript, "dates">>({
      system: SYSTEM,
      userContent: `次の事実だけを使って、${lead.company}への架電トークスクリプトを作ってください。\n\n${facts}`,
      toolName: "call_script",
      toolDescription: "第一声（30秒）・ヒアリング質問3つ・断り文句への切り返し3つ・候補日2つのクロージング",
      inputSchema: SCRIPT_SCHEMA as unknown as Parameters<typeof generateStructured>[0]["inputSchema"],
      maxTokens: 4000,
    });
    const script: CallScript = {
      opener: s(out.opener).trim(),
      questions: (Array.isArray(out.questions) ? out.questions : []).map(String).filter(Boolean).slice(0, 3),
      objections: (Array.isArray(out.objections) ? out.objections : [])
        .map((o) => ({ objection: s(o?.objection).trim(), rebuttal: s(o?.rebuttal).trim() }))
        .filter((o) => o.objection && o.rebuttal)
        .slice(0, 3),
      closing: s(out.closing).trim(),
      dates,
    };
    if (!script.opener || !script.closing) throw new Error("スクリプトが空でした");
    // 作り話の検出: 架電チャネルとして文面チェック（根拠のない数字・保証表現・未確認項目・プレースホルダ）
    const fake = { channel: "call" } as OutboxItem;
    const all = [script.opener, ...script.questions, ...script.objections.flatMap((o) => [o.objection, o.rebuttal]), script.closing].join("\n");
    const warnings = checkText(fake, "", all, lead, b);
    const cached: CachedScript = { script, warnings, model: MODEL, createdAt: new Date().toISOString() };
    saveScript(leadId, cached);
    logActivity(leadId, `AIトークスクリプトを作成${warnings.length ? `（要注意 ${warnings.length}件）` : ""}`);
    return cached;
  })();
  inflight.set(leadId, p);
  try {
    return await p;
  } finally {
    inflight.delete(leadId);
  }
}

/** 画面用: キャッシュがあれば返し、無ければ生成を試みる。失敗はメッセージで返す（例外を投げない） */
export async function ensureCallScript(leadId: string): Promise<{ script: CachedScript | null; error?: string }> {
  try {
    return { script: await aiCallScript(leadId) };
  } catch (e) {
    return { script: null, error: errMsg(e) };
  }
}

/* ---------------------------- outcome automation ---------------------------- */

function draftChannel(lead: Lead): "email" | "form" | null {
  if (lead.email.trim()) return "email";
  if (s(lead.meta.contactForm).trim() && !lead.meta.formBlocked) return "form";
  return null;
}

function curStage(lead: Lead): Stage {
  return lead.stage === "A" || lead.stage === "B" || lead.stage === "C" ? lead.stage : "B";
}

function insertDraft(lead: Lead, prefix: "M" | "AP", subject: string, body: string, now: Date): string | null {
  const channel = draftChannel(lead);
  if (!channel) return null;
  const id = randomUUID();
  const res = db()
    .prepare(
      `INSERT OR IGNORE INTO outbox (id, lead_id, step_key, stage, channel, offer_business_id, subject, body, status, due_at, created_at)
       VALUES (?,?,?,?,?, NULL, ?, ?, 'draft', ?, ?)`,
    )
    .run(id, lead.id, `${prefix}-${id.slice(0, 8)}`, curStage(lead), channel, subject.slice(0, 300), body, now.toISOString(), now.toISOString());
  if (Number(res.changes) === 0) return null;
  markPersonalized(id, "template", prefix === "M" ? "架電後の資料送付メール（ライターの清書対象外）" : "架電アポの確認メール（ライターの清書対象外）");
  return id;
}

function greeting(lead: Lead) {
  return `${lead.company}\n${lead.contactName ? `${lead.contactName}様` : "ご担当者様"}`;
}

function subjectFit(primary: string, fallback: string) {
  return primary.length <= 60 ? primary : fallback.slice(0, 60);
}

/** 資料送付メールの呼びかけ: 注文がゴールの事業は価格表・注文リンク（both は予約リンクも）、それ以外は予約リンク */
function materialsCta(lead: Lead, b: Business, now: Date): string[] {
  const g = goalLinks(lead.id, lead.businessId, now);
  const out: string[] = [];
  if (g.priceLink) out.push(PRICE_CTA, g.priceLink, "");
  if (g.orderLink) out.push(orderCta(g.label), g.orderLink, "");
  if (g.bookingLink) {
    out.push(`ご検討の際は「${b.cta}」で、${lead.company}様の状況に合わせて要点だけご説明いたします。`);
    out.push(g.orderLink || g.priceLink ? "ご希望の場合は、ご都合のよい日時をこちらからお選びいただけます。" : "ご都合のよい日時は、こちらからそのままお選びいただけます（ご返信は不要です）。");
    out.push(g.bookingLink);
  } else if (out.length) out.pop();
  return out;
}

/** 資料送付で継続: お礼＋概要＋予約リンクのメール下書き */
export function materialsDraft(lead: Lead, b: Business, now = new Date()): { subject: string; body: string } {
  return {
    subject: subjectFit(`【${b.short}】お電話のお礼と${b.hook}のご案内`, `【${b.short}】お電話のお礼とご案内`),
    body: [
      greeting(lead),
      "",
      `${b.sender}です。`,
      "先ほどはお電話にてお時間をいただき、ありがとうございました。",
      "",
      `お話しした${b.offering}について、ご案内をお送りいたします。`,
      `${b.hookPitch}。`,
      "",
      ...materialsCta(lead, b, now),
      "",
      "ご不明点は、このメールにご返信いただければ担当よりお答えいたします。",
      "",
      b.sender,
    ].join("\n"),
  };
}

/** アポ獲得: 日時の確認メール下書き */
export function appointmentDraft(lead: Lead, b: Business, scheduledAt: string | null, now = new Date()): { subject: string; body: string } {
  const when = scheduledAt ? fmtLocal(scheduledAt) : "";
  return {
    subject: subjectFit(`【${b.short}】${b.cta}のお約束の確認`, `【${b.short}】お打ち合わせのお約束の確認`),
    body: [
      greeting(lead),
      "",
      `${b.sender}です。`,
      "先ほどはお電話にてお時間をいただき、ありがとうございました。",
      "",
      when ? `お約束の日時は ${when} にて承りました。` : "お約束の日時は、あらためて調整のうえご連絡いたします。",
      `当日は「${b.cta}」として、${lead.company}様の状況をうかがいながら要点を短くご説明いたします。`,
      "",
      "日時の変更が必要な場合は、こちらから別の枠をお選びいただけます。",
      bookingUrl(lead.id, now),
      "",
      "ご不明点は、このメールにご返信ください。当日はどうぞよろしくお願いいたします。",
      "",
      b.sender,
    ].join("\n"),
  };
}

/** そのリードの未実施の架電タスクを取り下げる（アポ・不要・番号違いのとき） */
function skipPendingCalls(leadId: string, exceptId: string) {
  db().prepare("UPDATE outbox SET status='skipped' WHERE lead_id=? AND channel='call' AND status IN ('draft','approved') AND id!=?").run(leadId, exceptId);
}

function markPhoneInvalid(lead: Lead, note: string, now: Date) {
  const meta = { ...lead.meta, phoneInvalid: lead.phone || "1", phoneInvalidAt: now.toISOString() };
  db().prepare("UPDATE leads SET phone='', meta=? WHERE id=?").run(JSON.stringify(meta), lead.id);
  logActivity(lead.id, `電話番号 ${lead.phone} を無効化（番号違い・廃業${note ? `：${note}` : ""}）。メール・フォームで継続`, now.toISOString());
}

export interface CallOutcomeResult {
  ok: boolean;
  duplicate?: boolean;
  message: string;
  leadId?: string;
  appointmentId?: string | null;
  draftId?: string | null;
  callbackId?: string | null;
}

/**
 * 架電結果を記録し、後続を自動化する唯一の入口。
 * 同じ架電タスクへの二重送信は、原子的な「実施済みに確保」で弾く（記録・アポ計上は1回だけ）。
 */
export function recordCallOutcome(input: {
  outboxId: string;
  outcome: string;
  note?: string;
  scheduledAt?: string | null; // "YYYY-MM-DDTHH:mm"（JST）
  now?: Date;
}): CallOutcomeResult {
  const now = input.now ?? new Date();
  const d = db();
  const outcome = input.outcome as CallOutcome;
  if (!Object.hasOwn(CALL_OUTCOME_LABEL, outcome)) return { ok: false, message: "結果の種類が正しくありません" };
  const item = getOutboxItem(input.outboxId);
  if (!item) return { ok: false, message: "架電タスクが見つかりません" };
  if (item.channel !== "call") return { ok: false, message: "架電タスクではありません" };
  const at = (input.scheduledAt ?? "").trim() || null;
  if (at && !validLocalDatetime(at)) return { ok: false, message: "日時の形式が正しくありません" };
  const note = (input.note ?? "").trim().slice(0, 1000);

  // 原子的に確保（draft/approved → sent）。0件なら記録済み
  const claimed = Number(d.prepare("UPDATE outbox SET status='sent', sent_at=? WHERE id=? AND status IN ('draft','approved')").run(now.toISOString(), item.id).changes) === 1;
  if (!claimed) return { ok: false, duplicate: true, leadId: item.leadId, message: "この架電は記録済みです（二重送信を防止）" };
  logActivity(item.leadId, `${item.stepKey} を実施済みに記録（call）`, now.toISOString());

  const lead0 = getLead(item.leadId);
  if (!lead0) return { ok: false, message: "リードが見つかりません" };
  const b = getBusiness(lead0.businessId);

  logCall(lead0.id, outcome, note, outcome === "appointment" ? at : null);
  const res: CallOutcomeResult = { ok: true, leadId: lead0.id, message: `${lead0.company}: ${CALL_OUTCOME_LABEL[outcome]}を記録` };
  const extra: string[] = [];

  switch (outcome) {
    case "appointment": {
      const appt = d
        .prepare("SELECT id FROM appointments WHERE lead_id=? AND status!='canceled' ORDER BY created_at DESC LIMIT 1")
        .get(lead0.id) as Row | undefined;
      res.appointmentId = appt ? s(appt.id) : null;
      emitAppointmentEvent("created", res.appointmentId);
      skipPendingCalls(lead0.id, item.id);
      const lead = getLead(lead0.id)!;
      if (b) {
        const t = appointmentDraft(lead, b, at, now);
        res.draftId = insertDraft(lead, "AP", t.subject, t.body, now);
        extra.push(res.draftId ? "確認メールの下書きを作成" : "確認メールは宛先が無いため未作成");
      }
      break;
    }
    case "materials": {
      if (b) {
        const t = materialsDraft(lead0, b, now);
        res.draftId = insertDraft(lead0, "M", t.subject, t.body, now);
        extra.push(res.draftId ? "資料送付メールの下書きを作成" : "メール・フォームが無いため資料送付は未作成");
        if (res.draftId) logActivity(lead0.id, "架電後の資料送付メールを下書き（配信キューでレビュー→送信）", now.toISOString());
      }
      // 送付後のフォロー電話（指定があればその日時、無ければ3営業日後の推奨帯）
      const due = at ? new Date(`${at}:00+09:00`) : nextWindowSlot(callWindowFor(lead0), new Date(now.getTime() + 2 * DAY));
      res.callbackId = scheduleCallback(lead0.id, item.body, due.toISOString());
      if (res.callbackId) extra.push(`フォロー架電を${fmtIso(due)}に予約`);
      break;
    }
    case "callback": {
      const due = at ? new Date(`${at}:00+09:00`) : nextWindowSlot(callWindowFor(lead0), now);
      res.callbackId = scheduleCallback(lead0.id, item.body, due.toISOString());
      if (res.callbackId) extra.push(`再架電を${fmtIso(due)}に予約`);
      break;
    }
    case "absent": {
      const streak = absentStreak(lead0.id); // 今回を含む
      if (streak <= MAX_ABSENT_RETRIES) {
        const due = at ? new Date(`${at}:00+09:00`) : nextWindowSlot(callWindowFor(lead0), now, streak);
        res.callbackId = scheduleCallback(lead0.id, item.body, due.toISOString());
        if (res.callbackId) extra.push(`再架電を${fmtIso(due)}に予約（不在${streak}回目）`);
      } else {
        extra.push(`不在${streak}回のため架電は打ち切り（メール・フォームで継続）`);
        logActivity(lead0.id, `不在${streak}回のため架電を打ち切り`, now.toISOString());
      }
      break;
    }
    case "rejected":
      skipPendingCalls(lead0.id, item.id);
      break;
    case "invalid":
      markPhoneInvalid(lead0, note, now);
      skipPendingCalls(lead0.id, item.id);
      break;
  }
  if (extra.length) res.message += `／${extra.join("／")}`;
  return res;
}

function fmtIso(d: Date): string {
  const j = new Date(d.getTime() + 9 * HOUR);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`;
}

/* ------------------------------ session stats ------------------------------ */

/** 今日（JST）の架電実績: 件数・接続（不在・番号違い以外）・アポ */
export function todaySessionStats(now = new Date()): { calls: number; connects: number; appointments: number } {
  const since = jstAt(now, 0, 0).toISOString();
  const rows = db().prepare("SELECT outcome, COUNT(*) AS n FROM call_logs WHERE created_at>=? GROUP BY outcome").all(since) as Row[];
  let calls = 0,
    connects = 0,
    appointments = 0;
  for (const r of rows) {
    const n = Number(r.n) || 0;
    calls += n;
    if (r.outcome !== "absent" && r.outcome !== "invalid") connects += n;
    if (r.outcome === "appointment") appointments += n;
  }
  return { calls, connects, appointments };
}

/* ------------------------------ session view ------------------------------ */

/** 架電セッション画面に渡す1件分（シリアライズ可能な形） */
export interface SessionLead {
  outboxId: string;
  stepKey: string;
  dueAt: string;
  isCallback: boolean;
  priority: number;
  reasons: string[];
  templateScript: string;
  brief: CallBrief;
  aiScript: CachedScript | null;
}

export function sessionQueue(opts: { businessId?: string; limit?: number; now?: Date } = {}): SessionLead[] {
  const now = opts.now ?? new Date();
  return nextCalls({ ...opts, now }).map((e) => ({
    outboxId: e.item.id,
    stepKey: e.item.stepKey,
    dueAt: e.item.dueAt,
    isCallback: e.isCallback,
    priority: e.priority,
    reasons: e.reasons,
    templateScript: e.item.body,
    brief: buildCallBrief(e.lead, now),
    aiScript: getCachedScript(e.lead.id),
  }));
}
