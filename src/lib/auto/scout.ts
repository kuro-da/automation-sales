import { directOffer } from "../directSales";
/**
 * ジョージ — 候補発掘エージェント。
 * Claude の Web 検索（サーバーツール）で、事業の対象（audience）に合う実在の会社・団体を
 * 設定エリアから探し、未確認リード（meta.verified="no"）として登録する。
 * 連絡先は検索結果に出ていたものだけを使い、推測で作らない（確認は カテネコ = enrichLeads が行う）。
 */
import { randomUUID } from "node:crypto";
import { getBusiness } from "../businesses";
import { hasApiKey } from "../anthropic";
import { createLead, listLeads } from "../crm";
import { autoDb, getSettings, type AgentResult } from "./store";
import {
  companyDomain,
  digits,
  extractJson,
  hostOf,
  isAggregator,
  normalizeCompany,
  normalizeUrl,
  runWithServerTools,
  scoutModel,
  webSearchTool,
} from "./web";
import { scoutHintText } from "./learning"; // [learning hook]

const SOURCE = "AI発掘（Web検索）";
const PER_ROUND = 12; // 1回の検索で探す件数
const MAX_ROUNDS = 4; // 1回の実行で検索を回す上限（コスト上限）
const SEARCHES_PER_ROUND = 6; // web_search の max_uses

/* ------------------------- 検索履歴（クエリのローテーション） ------------------------- */

let tableReady = false;
function queryDb() {
  const d = autoDb();
  if (!tableReady) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS scout_queries (
        id TEXT PRIMARY KEY, business_id TEXT NOT NULL, query TEXT NOT NULL,
        focus TEXT NOT NULL DEFAULT '', found INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scout_q_biz ON scout_queries(business_id, created_at);
    `);
    tableReady = true;
  }
  return d;
}

function recentQueries(businessId: string, limit = 60): { query: string; focus: string }[] {
  return queryDb()
    .prepare("SELECT query, focus FROM scout_queries WHERE business_id=? ORDER BY created_at DESC LIMIT ?")
    .all(businessId, limit) as { query: string; focus: string }[];
}

function runCount(businessId: string): number {
  const r = queryDb().prepare("SELECT COUNT(DISTINCT focus) AS n FROM scout_queries WHERE business_id=?").get(businessId) as { n: number };
  return Number(r.n) || 0;
}

function saveQueries(businessId: string, focus: string, queries: string[], found: number) {
  const now = new Date().toISOString();
  const st = queryDb().prepare("INSERT INTO scout_queries (id, business_id, query, focus, found, created_at) VALUES (?,?,?,?,?,?)");
  const list = queries.length ? queries : [`(検索語なし) ${focus}`];
  for (const q of list) st.run(randomUUID(), businessId, q.slice(0, 300), focus, found, now);
}

/* ------------------------------- 出力スキーマ ------------------------------- */

interface Candidate {
  company: string;
  website: string;
  phone: string;
  email: string;
  contactForm: string;
  area: string;
  city: string;
  type: string;
  evidence: string;
  sourceUrl: string;
}

const CANDIDATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["candidates"],
  properties: {
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["company", "website", "phone", "email", "contactForm", "area", "city", "type", "evidence", "sourceUrl"],
        properties: {
          company: { type: "string", description: "正式な会社名・団体名" },
          website: { type: "string", description: "公式サイトURL。検索結果に出ていなければ空文字" },
          phone: { type: "string", description: "検索結果に載っていた代表電話。なければ空文字" },
          email: { type: "string", description: "検索結果に載っていた公開メール。なければ空文字" },
          contactForm: { type: "string", description: "問い合わせフォームURL。なければ空文字" },
          area: { type: "string", description: "都道府県" },
          city: { type: "string", description: "市区町村" },
          type: { type: "string", description: "業種・業態（例: 焼肉店, 介護施設, 税理士事務所）" },
          evidence: { type: "string", description: "対象に合うと判断した根拠（1〜2文）" },
          sourceUrl: { type: "string", description: "根拠を確認したページのURL" },
        },
      },
    },
  },
};

/* --------------------------------- 本体 --------------------------------- */

export async function scoutLeads(businessId: string, opts: { count: number; region?: string; audience?: string; product?: string }): Promise<AgentResult> {
  const biz = getBusiness(businessId);
  if (!biz) return { ok: false, count: 0, summary: `事業「${businessId}」が見つかりません` };
  if (!hasApiKey()) return { ok: false, count: 0, summary: "APIキー未設定のため候補発掘（Web検索）を実行できません" };
  const want = Math.max(0, Math.min(100, Math.floor(opts.count || 0)));
  if (want === 0) return { ok: true, count: 0, summary: "発掘件数の指定が0件のためスキップしました" };

  const audience = opts.audience?.trim() || biz.audience;
  const region = opts.region?.trim() || getSettings().targets[businessId]?.region?.trim() || "山梨県・東京都";
  const model = scoutModel();

  // 既存リードとの重複判定用（同じ事業内）
  const existing = listLeads({ businessId });
  const knownNames = new Set(existing.map((l) => normalizeCompany(l.company)).filter(Boolean));
  const knownDomains = new Set(
    existing.flatMap((l) => [companyDomain(String(l.meta.website ?? "")), companyDomain(String(l.meta.sourceUrl ?? ""))]).filter(Boolean),
  );
  const recentNames = existing.slice(0, 120).map((l) => l.company);

  const inserted: { id: string; company: string }[] = [];
  const skipped = { dup: 0, invalid: 0 };
  const usedQueries: string[] = [];
  let rounds = 0;
  let lastError = "";

  const baseRun = runCount(businessId);
  // [learning hook] 実績の良い業種・エリアのヒント（奇数回目の検索で優先＝半分は新しい切り口を開拓）
  let hints = "";
  try {
    hints = scoutHintText(businessId);
  } catch {
    hints = "";
  }
  while (inserted.length < want && rounds < MAX_ROUNDS) {
    const focus = `run${baseRun + rounds + 1}`;
    rounds++;
    const history = recentQueries(businessId).map((r) => r.query);
    const need = Math.min(PER_ROUND, want - inserted.length);
    const ask = Math.min(PER_ROUND + 3, need + 3); // 重複で落ちる分を少し多めに探す

    let roundFound = 0;
    let queries: string[] = [];
    try {
      const search = await runWithServerTools({
        model,
        system: searchSystem(),
        user: searchPrompt({
          bizName: biz.name,
          audience,
          offering: directOffer(biz, opts.product).offering,
          region,
          ask,
          rotation: baseRun + rounds,
          history: [...usedQueries, ...history].slice(0, 60),
          avoid: [...recentNames, ...inserted.map((x) => x.company)].slice(0, 150),
          hints: (baseRun + rounds) % 2 === 1 ? hints : "", // [learning hook]
        }),
        tools: [webSearchTool(model, SEARCHES_PER_ROUND)],
        maxTokens: 10_000,
        maxContinuations: 3,
        effort: "medium",
      });
      queries = search.queries;
      usedQueries.push(...queries);

      if (!search.text.trim()) {
        saveQueries(businessId, focus, queries, 0);
        continue;
      }

      const parsed = await extractJson<{ candidates?: unknown }>({
        model,
        system:
          "あなたは営業リスト作成の整理係です。与えられた調査メモから候補企業を構造化します。メモに書かれていない情報（特に電話・メール・URL）は絶対に補わず、空文字にしてください。",
        user: `次の調査メモに出てくる候補を、指定のJSON形式で最大${ask}件抽出してください。\n対象: ${audience}\nエリア: ${region}\n\n--- 調査メモ ---\n${search.text.slice(0, 30_000)}\n\n--- 検索で実際に表示されたURL ---\n${search.seenUrls.slice(0, 150).join("\n")}`,
        schema: CANDIDATE_SCHEMA,
        maxTokens: 8000,
      });

      const seenHosts = new Set(search.seenUrls.map(hostOf).filter(Boolean));
      const memo = search.text.normalize("NFKC");
      for (const c of validateCandidates(parsed.candidates)) {
        if (inserted.length >= want) break;
        const website = normalizeUrl(c.website);
        const sourceUrl = normalizeUrl(c.sourceUrl) || website;
        // 検索結果に現れていないURLは採用しない（URLの捏造対策）。検索結果URLが取れなかった場合は確認待ちとして通す。
        const urlSeen = (u: string) => !u || seenHosts.size === 0 || seenHosts.has(hostOf(u));
        const site = website && urlSeen(website) ? website : "";
        const src = sourceUrl && urlSeen(sourceUrl) ? sourceUrl : site;
        if (!c.company.trim() || (!site && !src)) {
          skipped.invalid++;
          continue;
        }
        const nameKey = normalizeCompany(c.company);
        const domKey = companyDomain(site) || companyDomain(src);
        if (!nameKey || knownNames.has(nameKey) || (domKey && knownDomains.has(domKey))) {
          skipped.dup++;
          continue;
        }
        // 連絡先は調査メモ（検索結果に基づく本文）に実際に書かれているものだけ残す
        const phone = c.phone && digits(c.phone).length >= 10 && digits(memo).includes(digits(c.phone)) ? c.phone.trim() : "";
        const email = c.email && memo.toLowerCase().includes(c.email.trim().toLowerCase()) ? c.email.trim().toLowerCase() : "";
        const form = normalizeUrl(c.contactForm);
        const contactForm = form && urlSeen(form) && !isAggregator(form) ? form : "";

        const meta: Record<string, string | number> = {
          verified: "no",
          product: opts.product ?? "",
          sourceUrl: src,
          website: site && !isAggregator(site) ? site : "",
          area: c.area.trim(),
          city: c.city.trim(),
          type: c.type.trim(),
          evidence: c.evidence.trim().slice(0, 400),
          scoutedAt: new Date().toISOString(),
          scoutQuery: queries.slice(0, 3).join(" / ").slice(0, 200),
        };
        if (contactForm) meta.contactForm = contactForm;

        const lead = createLead({
          businessId,
          company: c.company.trim(),
          phone,
          email,
          source: SOURCE,
          notes: c.evidence.trim().slice(0, 400),
          meta,
        });
        knownNames.add(nameKey);
        if (domKey) knownDomains.add(domKey);
        inserted.push({ id: lead.id, company: lead.company });
        roundFound++;
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      saveQueries(businessId, focus, queries, roundFound);
      break;
    }
    saveQueries(businessId, focus, queries, roundFound);
    if (roundFound === 0 && rounds >= 2) break; // 2回続けて新規ゼロなら打ち切り
  }

  const detail = { region, model, rounds, queries: usedQueries, inserted, skipped, error: lastError || undefined };
  if (lastError && inserted.length === 0) {
    return { ok: false, count: 0, summary: `ジョージ: 発掘に失敗しました（${lastError.slice(0, 120)}）`, detail };
  }
  const extra = [
    skipped.dup ? `重複${skipped.dup}件除外` : "",
    skipped.invalid ? `不完全${skipped.invalid}件除外` : "",
    lastError ? "途中でエラーあり" : "",
  ]
    .filter(Boolean)
    .join("・");
  return {
    ok: true,
    count: inserted.length,
    summary: `ジョージ: ${region}で新規候補${inserted.length}件を発掘（目標${want}件・検索${usedQueries.length}回${extra ? `・${extra}` : ""}）`,
    detail,
  };
}

/* -------------------------------- プロンプト -------------------------------- */

function searchSystem(): string {
  return [
    "あなたは日本のBtoB営業チームのリサーチャー「ジョージ」です。Web検索で、営業先として実在する会社・団体・店舗を探します。",
    "守ること:",
    "- 検索結果で実在が確認できたものだけを挙げる。名前・URL・電話・メールを推測や補完で作らない。",
    "- 電話・メール・問い合わせフォームは、検索結果に実際に載っていたものだけを書く。無ければ「不明」と書く。",
    "- できるだけ公式サイトのURLを挙げる。ポータル（食べログ・iタウンページ等）しか無い場合はそのURLを根拠URLとして書く。",
    "- 既に知っている会社（除外リスト）や、過去に使った検索語と同じ切り口は避け、別の市区町村・業態・キーワードで探す。",
    "- 大手チェーンの本部や全国企業より、指定エリアに拠点を持つ中小の事業者を優先する。",
  ].join("\n");
}

function searchPrompt(p: {
  bizName: string;
  audience: string;
  offering: string;
  region: string;
  ask: number;
  rotation: number;
  history: string[];
  avoid: string[];
  hints?: string; // [learning hook]
}): string {
  return [
    `事業: ${p.bizName}`,
    `提供価値: ${p.offering}`,
    `営業対象: ${p.audience}`,
    `対象エリア: ${p.region}`,
    "",
    `この対象に当てはまる実在の事業者を、対象エリア内から${p.ask}件探してください。`,
    ...(p.hints ? [p.hints, ""] : []), // [learning hook]
    `今回は切り口の番号 #${p.rotation} です。エリア内の市区町村と、対象に含まれる業種・業態のサブタイプを組み合わせ、番号ごとに違う組み合わせ（例: 番号が変われば別の市・別の業態）で検索してください。`,
    "",
    p.history.length ? `過去に使った検索語（これと重ならない検索をする）:\n${p.history.map((q) => `- ${q}`).join("\n")}` : "過去の検索語: なし",
    "",
    p.avoid.length ? `既に登録済みの会社（除外）:\n${p.avoid.join("、")}` : "",
    "",
    "最後に、見つけた候補を1社ずつ次の項目で書き出してください:",
    "会社名 / 公式サイトURL / 電話 / メール / 問い合わせフォームURL / 都道府県 / 市区町村 / 業種 / 対象に合う根拠（1〜2文） / 根拠を確認したURL",
  ].join("\n");
}

/* -------------------------------- 検証 -------------------------------- */

function validateCandidates(raw: unknown): Candidate[] {
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const out: Candidate[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const c: Candidate = {
      company: str(o.company),
      website: str(o.website),
      phone: str(o.phone),
      email: str(o.email),
      contactForm: str(o.contactForm),
      area: str(o.area),
      city: str(o.city),
      type: str(o.type),
      evidence: str(o.evidence),
      sourceUrl: str(o.sourceUrl),
    };
    for (const k of ["website", "phone", "email", "contactForm", "sourceUrl"] as const) {
      if (/^(不明|なし|無し|-|n\/a|unknown|none)$/i.test(c[k])) c[k] = "";
    }
    if (c.email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(c.email)) c.email = "";
    if (c.company) out.push(c);
  }
  return out;
}
