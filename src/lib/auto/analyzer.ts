/**
 * カテネコ — 調査エージェント。
 * 未確認リード（meta.verified="no"）のサイトを実際に取得して実在を確かめ、
 * 公開されているメール・問い合わせフォーム・電話・担当者（部署）名と、
 * 文面に使う「パーソナライズの一言（hook）」を抜き出し、適合度 0-100 → ランク A/B/C を付ける。
 * 連絡先はページ上に実際に載っているものだけを採用する（モデルの出力はページ内容と照合する）。
 */
import { getDb } from "../db";
import { getBusiness } from "../businesses";
import { hasApiKey } from "../anthropic";
import { getLead, listLeads, logActivity, type Lead } from "../crm";
import type { AgentResult } from "./store";
import { digits, extractJson, fetchPage, fetchViaClaude, hostOf, isAggregator, isPublicHttpUrl, normalizeUrl, type PageInfo } from "./web";

const MAX_LIMIT = 30;
const PAGE_TEXT_CHARS = 6_000; // 1ページあたりモデルに渡す文字数
const MAX_FETCH_FAILS = 2; // サイト取得失敗がこの回数に達したら invalid

/* ------------------------------ リード更新 ------------------------------ */

/** 調査結果の反映。email/phone/contact_name は空欄のときだけ埋める（手入力の値は上書きしない）。meta はマージ。 */
function updateLeadResearch(
  leadId: string,
  fields: { email?: string; phone?: string; contactName?: string; meta: Record<string, string | number> },
) {
  const lead = getLead(leadId);
  if (!lead) return;
  const email = !lead.email && fields.email ? fields.email : lead.email;
  const phone = !lead.phone && fields.phone ? fields.phone : lead.phone;
  const contactName = !lead.contactName && fields.contactName ? fields.contactName : lead.contactName;
  const meta = { ...lead.meta, ...fields.meta };
  getDb()
    .prepare("UPDATE leads SET email=?, phone=?, contact_name=?, meta=? WHERE id=?")
    .run(email, phone, contactName, JSON.stringify(meta), leadId);
}

/* ------------------------------ 判定スキーマ ------------------------------ */

interface Judgement {
  status: "ok" | "closed" | "irrelevant" | "unknown";
  statusReason: string;
  email: string;
  contactFormUrl: string;
  phone: string;
  contactName: string;
  department: string;
  hook: string;
  fitScore: number;
  fitReason: string;
}

const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["status", "statusReason", "email", "contactFormUrl", "phone", "contactName", "department", "hook", "fitScore", "fitReason"],
  properties: {
    status: {
      type: "string",
      enum: ["ok", "closed", "irrelevant", "unknown"],
      description: "ok=営業中で対象に合う / closed=閉業・休業・移転先不明 / irrelevant=別の会社のサイトや対象外 / unknown=判断できない",
    },
    statusReason: { type: "string", description: "status の根拠（1文）" },
    email: { type: "string", description: "候補リストにある公開メールのうち営業連絡に使えるもの。なければ空文字" },
    contactFormUrl: { type: "string", description: "候補リストにある問い合わせフォームURL。なければ空文字" },
    phone: { type: "string", description: "候補リストにある代表電話。なければ空文字" },
    contactName: { type: "string", description: "ページ本文に書かれている代表者名または担当者名。なければ空文字" },
    department: { type: "string", description: "ページ本文に書かれている窓口部署名（例: 総務部）。なければ空文字" },
    hook: { type: "string", description: "このサイトにしか書いていない具体的な事実を使った、営業文の書き出しに使える1〜2文" },
    fitScore: { type: "integer", description: "営業対象としての適合度 0-100" },
    fitReason: { type: "string", description: "適合度の根拠（1〜2文）" },
  },
};

/* --------------------------------- 本体 --------------------------------- */

export async function enrichLeads(businessId: string, opts: { limit: number }): Promise<AgentResult> {
  const biz = getBusiness(businessId);
  if (!biz) return { ok: false, count: 0, summary: `事業「${businessId}」が見つかりません` };
  if (!hasApiKey()) return { ok: false, count: 0, summary: "APIキー未設定のためリード調査を実行できません" };
  const limit = Math.max(0, Math.min(MAX_LIMIT, Math.floor(opts.limit || 0)));
  if (limit === 0) return { ok: true, count: 0, summary: "調査件数の指定が0件のためスキップしました" };

  // 未確認を古い順に（listLeads は新しい順なので反転）
  const targets = listLeads({ businessId })
    .filter((l) => l.meta.verified === "no" && !l.unsubscribed && (l.meta.website || l.meta.sourceUrl))
    .reverse()
    .slice(0, limit);
  if (targets.length === 0) return { ok: true, count: 0, summary: "カテネコ: 未確認のリードはありません" };

  const tally = { yes: 0, invalid: 0, retry: 0, error: 0, A: 0, B: 0, C: 0 };
  const results: { id: string; company: string; result: string }[] = [];
  let lastError = "";

  for (const lead of targets) {
    try {
      const r = await researchOne(lead, biz.audience, biz.offering);
      results.push({ id: lead.id, company: lead.company, result: r });
      if (r.startsWith("yes")) {
        tally.yes++;
        const rank = r.split(":")[1] as "A" | "B" | "C";
        if (rank in tally) tally[rank]++;
      } else if (r === "invalid") tally.invalid++;
      else tally.retry++;
    } catch (e) {
      tally.error++;
      lastError = e instanceof Error ? e.message : String(e);
      results.push({ id: lead.id, company: lead.company, result: `error: ${lastError.slice(0, 200)}` });
      // 認証・課金系などは続けても無駄なので打ち切る
      if (/401|403|authentication|credit|billing|permission/i.test(lastError)) break;
    }
  }

  const processed = tally.yes + tally.invalid;
  const parts = [
    `確認済み${tally.yes}件（A${tally.A}・B${tally.B}・C${tally.C}）`,
    tally.invalid ? `無効${tally.invalid}件` : "",
    tally.retry ? `再試行待ち${tally.retry}件` : "",
    tally.error ? `エラー${tally.error}件` : "",
  ].filter(Boolean);
  return {
    ok: tally.error === 0 || processed > 0,
    count: processed,
    summary: `カテネコ: ${targets.length}件を調査 — ${parts.join("・")}`,
    detail: { results, error: lastError || undefined },
  };
}

/** 1件調査して "yes:A" | "invalid" | "retry" を返す */
async function researchOne(lead: Lead, audience: string, offering: string): Promise<string> {
  const now = new Date().toISOString();
  const website = normalizeUrl(String(lead.meta.website ?? ""));
  const sourceUrl = normalizeUrl(String(lead.meta.sourceUrl ?? ""));
  const start = website || sourceUrl;

  if (!start) {
    updateLeadResearch(lead.id, { meta: { verified: "invalid", invalidReason: "確認できるURLなし", verifiedAt: now } });
    logActivity(lead.id, "カテネコ: 確認できるURLが無いため無効にしました");
    return "invalid";
  }

  // ---- サイト取得（トップ → 問い合わせ・会社概要を最大2ページ） ----
  const pages: PageInfo[] = [];
  let home = await fetchPage(start);
  if (!home.ok && isPublicHttpUrl(start)) {
    const viaClaude = await fetchViaClaude(start).catch(() => null);
    if (viaClaude) home = { ...home, ok: true, url: viaClaude.url, text: viaClaude.text, ...scanText(viaClaude.text) };
  }
  if (!home.ok) {
    const fails = (Number(lead.meta.fetchFails) || 0) + 1;
    const dead = fails >= MAX_FETCH_FAILS || home.status === 404 || home.status === 410 || /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(home.error ?? "");
    if (dead) {
      updateLeadResearch(lead.id, {
        meta: { verified: "invalid", invalidReason: `サイトに到達できない（${home.error ?? "不明"}）`, fetchFails: fails, verifiedAt: now },
      });
      logActivity(lead.id, `カテネコ: サイトに到達できないため無効にしました（${home.error ?? "不明"}）`);
      return "invalid";
    }
    updateLeadResearch(lead.id, { meta: { fetchFails: fails, lastCheckedAt: now } });
    logActivity(lead.id, `カテネコ: サイト取得に失敗（${home.error ?? "不明"}）。次回再確認します`);
    return "retry";
  }
  pages.push(home);

  const extra = [...home.contactLinks.slice(0, 1), ...home.aboutLinks.slice(0, 1)].filter((u) => u !== home.url && isPublicHttpUrl(u));
  for (const u of extra.slice(0, 2)) {
    const p = await fetchPage(u, 10_000);
    if (p.ok) pages.push(p);
  }

  // ---- ページ上に実際にある連絡先の候補 ----
  const emails = uniq(pages.flatMap((p) => p.emails));
  const phones = uniq(pages.flatMap((p) => p.phones));
  const forms = uniq([String(lead.meta.contactForm ?? ""), ...pages.flatMap((p) => p.contactLinks)].map(normalizeUrl).filter(Boolean));
  const allText = pages.map((p) => p.text).join("\n").normalize("NFKC");

  // ---- Claude で判定（構造化出力） ----
  const j = await extractJson<Partial<Judgement>>({
    system: [
      "あなたは営業チームの調査担当「カテネコ」です。取得済みのWebページ内容だけを根拠に、営業先リードを確認します。",
      "- 連絡先（メール・電話・フォームURL）は「ページ上の候補」リストから選ぶ。リストに無いものは書かない。",
      "- 担当者名・部署名はページ本文に書かれているものだけ。無ければ空文字。",
      "- hook はそのサイト固有の具体的事実（取り組み・こだわり・新店舗・受賞・募集など）に触れる。誇張やお世辞の決まり文句は避ける。",
      "- ページが別会社・ドメイン売り出し・閉店告知なら status をそれに合わせる。",
    ].join("\n"),
    user: [
      `営業する側の提供価値: ${offering}`,
      `営業対象: ${audience}`,
      "",
      `リード: ${lead.company}`,
      `想定エリア: ${[lead.meta.area, lead.meta.city].filter(Boolean).join(" ") || "不明"} / 業種: ${lead.meta.type ?? "不明"}`,
      `発掘時の根拠: ${lead.meta.evidence ?? ""}`,
      "",
      "ページ上の候補:",
      `- メール: ${emails.join(", ") || "なし"}`,
      `- 電話: ${phones.join(", ") || "なし"}`,
      `- 問い合わせURL: ${forms.join(", ") || "なし"}`,
      "",
      ...pages.map((p, i) => `--- ページ${i + 1}: ${p.url}（${p.title}）---\n${p.text.slice(0, PAGE_TEXT_CHARS)}`),
    ].join("\n"),
    schema: JUDGE_SCHEMA,
    maxTokens: 3000,
  });

  // ---- ページ内容との照合（捏造の除去） ----
  const email = pick(j.email, (v) => emails.includes(v.toLowerCase()))?.toLowerCase() ?? "";
  const phone = pick(j.phone, (v) => digits(v).length >= 10 && phones.some((p) => digits(p) === digits(v))) ?? "";
  const form = pick(normalizeUrl(j.contactFormUrl ?? ""), (v) => forms.includes(v) && !isAggregator(v)) ?? "";
  const contactName = pick(j.contactName, (v) => allText.includes(v.normalize("NFKC")) && v.length <= 40) ?? "";
  const department = pick(j.department, (v) => allText.includes(v.normalize("NFKC")) && v.length <= 40) ?? "";
  const score = clamp(Math.round(Number(j.fitScore) || 0), 0, 100);
  const rank = score >= 75 ? "A" : score >= 50 ? "B" : "C";
  const status = j.status ?? "unknown";
  const hook = String(j.hook ?? "").trim().slice(0, 300);
  const fitReason = String(j.fitReason ?? "").trim().slice(0, 300);

  if (status === "closed" || status === "irrelevant") {
    const reason = `${status === "closed" ? "閉業・休業の可能性" : "対象外・別サイト"}: ${String(j.statusReason ?? "").slice(0, 200)}`;
    updateLeadResearch(lead.id, { meta: { verified: "invalid", invalidReason: reason, score, verifiedAt: now, checkedUrl: home.url } });
    logActivity(lead.id, `カテネコ: 無効と判定（${reason}）`);
    return "invalid";
  }

  const meta: Record<string, string | number> = {
    verified: "yes",
    score,
    rank,
    verifiedAt: now,
    checkedUrl: home.url,
    fetchFails: 0,
  };
  if (hook) meta.hook = hook;
  if (fitReason) meta.fitReason = fitReason;
  if (department) meta.department = department;
  if (form) meta.contactForm = form;
  // ポータル経由で見つけた会社のサイトに辿り着いた場合は公式サイトとして記録
  if (!lead.meta.website && !isAggregator(home.url)) meta.website = home.url;
  if (status === "unknown") meta.verifyNote = String(j.statusReason ?? "判断材料が少ない").slice(0, 200);

  updateLeadResearch(lead.id, { email, phone, contactName, meta });
  const found = [email && "メール", form && "フォーム", phone && "電話", (contactName || department) && "担当"].filter(Boolean).join("・");
  logActivity(
    lead.id,
    `カテネコ: 実在確認（${hostOf(home.url)}）— 適合度${score}点・ランク${rank}${found ? `・取得: ${found}` : "・連絡先は未掲載"}${hook ? `／一言: ${hook.slice(0, 80)}` : ""}`,
  );
  return `yes:${rank}`;
}

/* -------------------------------- 小物 -------------------------------- */

function uniq(a: string[]): string[] {
  return [...new Set(a.filter(Boolean))];
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

function pick(v: unknown, ok: (s: string) => boolean): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s && ok(s) ? s : null;
}

/** Claude の web_fetch で得たプレーンテキストからメール・電話を拾う（リンク情報は無い） */
function scanText(text: string): Pick<PageInfo, "emails" | "phones" | "contactLinks" | "aboutLinks" | "title"> {
  const t = text.normalize("NFKC");
  const emails = uniq((t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).map((e) => e.toLowerCase()));
  const phones = uniq((t.match(/(?:\+81[-\s]?|0)\d{1,4}[-\s(（)）]{0,2}\d{1,4}[-\s)）]{1,2}\d{3,4}/g) ?? []).filter((p) => digits(p).length >= 10));
  const contactLinks = uniq((t.match(/https?:\/\/[^\s"'<>）)]+/g) ?? []).filter((u) => /contact|inquiry|toiawase|form/i.test(u)));
  return { emails: emails.slice(0, 10), phones: phones.slice(0, 10), contactLinks: contactLinks.slice(0, 5), aboutLinks: [], title: "" };
}
