/**
 * LINE 送信エージェント：承認済みの LINE 下書きを、連携済みリード（leads.line_id が LINE userId）へ push する。
 * - 自動送信オフなら何もしない。LINE_MODE=dry は記録だけ（同じ物を毎サイクル空打ちしない）。
 * - 現在の文面に合格レビューがある物だけ。配信停止・ブロック（meta.lineBlocked）・無効リードは送らない。
 * - 1日上限 LINE_DAILY_LIMIT（JST）。送信前に outbox を原子的に確保し、X-Line-Retry-Key で API 側の二重配信も防ぐ。
 * - userId が無いリードの物は承認済みのまま残し「友だち未連携」として数える（連携コードで友だち追加後に送られる）。
 */
import { getSettings, type AgentResult } from "./store";
import { getLead, getOutboxItem, listOutbox, logActivity } from "../crm";
import { getDb } from "../db";
import { getBusiness } from "../businesses";
import { hasPassingReview } from "./reviewer";
import { checkLead, errMsg, sleep } from "./wr-checks";
import { isLineUserId, LINE_TEXT_MAX, lineConfig, lineDb, linePush, linePushedToday, recordLineMessage } from "./line";

const GAP_MS = 300; // 実送信の間隔
const MAX_FAILS = 3; // 同じ下書きの live 失敗がこれ以上なら自動では再送しない

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 下書きIDから決まる再送キー（同じ下書きの再送は LINE 側で1通にまとまる） */
function retryKeyFor(outboxId: string): string {
  if (UUID_RE.test(outboxId)) return outboxId.toLowerCase();
  const h = Buffer.from(outboxId).toString("hex").padEnd(32, "0").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** LINE で送る本文（件名は使わない） */
export function lineTextOf(item: { subject: string; body: string }): string {
  return item.body.replace(/\r\n/g, "\n").trim();
}

export async function sendLine(opts: { limit: number }): Promise<AgentResult> {
  if (!getSettings().autoSend) return { ok: true, count: 0, summary: "自動送信オフ" };
  const cfg = lineConfig();
  if (cfg.mode === "live" && !cfg.configured) {
    return { ok: false, count: 0, summary: `LINE 未設定（${cfg.missing.join("・")}）のため送信しません` };
  }
  const limit = Math.max(0, Math.floor(opts.limit || 0));
  const d = lineDb();
  const now = new Date().toISOString();
  const dried = new Set(
    (d.prepare("SELECT DISTINCT outbox_id FROM line_messages WHERE kind='push' AND mode='dry' AND outbox_id IS NOT NULL").all() as { outbox_id: string }[]).map(
      (r) => r.outbox_id,
    ),
  );
  const failCount = (id: string) =>
    Number((d.prepare("SELECT COUNT(*) AS n FROM line_messages WHERE outbox_id=? AND mode='live' AND ok=0").get(id) as { n: number }).n) || 0;

  const items = listOutbox({ status: "approved" })
    .filter((i) => i.channel === "line" && i.dueAt <= now)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));

  let sent = 0,
    dry = 0,
    failed = 0,
    held = 0,
    unlinked = 0,
    blocked = 0,
    attempted = 0;
  let capped = false;
  const detail: { id: string; result: string }[] = [];

  for (const item of items) {
    const lead = getLead(item.leadId);
    if (!lead) {
      held++;
      detail.push({ id: item.id, result: "保留: リードが見つかりません" });
      continue;
    }
    if (!isLineUserId(lead.lineId)) {
      unlinked++;
      continue; // 友だち追加＋連携コードで userId が入るまで承認済みのまま待つ
    }
    if (lead.meta.lineBlocked) {
      blocked++;
      detail.push({ id: item.id, result: "保留: LINE でブロックされています" });
      continue;
    }
    if (cfg.mode === "dry" && dried.has(item.id)) continue;
    if (attempted >= limit) break;
    const lc = checkLead(item, lead, getBusiness(lead.businessId));
    if (lc.block.length) {
      held++;
      detail.push({ id: item.id, result: `保留: ${lc.block.join(" / ")}` });
      continue;
    }
    if (!hasPassingReview(item)) {
      held++;
      detail.push({ id: item.id, result: "保留: 現在の文面に合格レビューがありません" });
      continue;
    }
    const text = lineTextOf(item);
    if (!text || text.length > LINE_TEXT_MAX) {
      held++;
      detail.push({ id: item.id, result: `保留: 本文が${text ? `${LINE_TEXT_MAX}字を超えています（${text.length}字）` : "空です"}` });
      continue;
    }
    if (cfg.mode === "live" && failCount(item.id) >= MAX_FAILS) {
      held++;
      detail.push({ id: item.id, result: `保留: 送信失敗が${MAX_FAILS}回続いたため自動では再送しません` });
      continue;
    }

    if (cfg.mode === "dry") {
      attempted++;
      dry++;
      recordLineMessage({ kind: "push", userId: lead.lineId, leadId: lead.id, outboxId: item.id, mode: "dry", ok: true, text });
      logActivity(lead.id, `${item.stepKey}: LINE ドライラン（LINE_MODE=dry のため未送信）`);
      detail.push({ id: item.id, result: "ドライラン" });
      continue;
    }

    if (linePushedToday() >= cfg.dailyLimit) {
      capped = true;
      break;
    }
    if (attempted > 0) await sleep(GAP_MS);
    // 待っている間に人が送信・取り下げ・編集した可能性があるので、最新の状態で原子的に確保する
    const cur = getOutboxItem(item.id);
    if (!cur || cur.status !== "approved" || cur.subject !== item.subject || cur.body !== item.body) {
      held++;
      detail.push({ id: item.id, result: "保留: 送信直前に状態か文面が変わりました" });
      continue;
    }
    const claimed = Number(getDb().prepare("UPDATE outbox SET status='sent', sent_at=? WHERE id=? AND status='approved'").run(new Date().toISOString(), item.id).changes) === 1;
    if (!claimed) continue;
    attempted++;
    const revert = () => getDb().prepare("UPDATE outbox SET status='approved', sent_at=NULL WHERE id=? AND status='sent'").run(item.id);
    try {
      const r = await linePush(lead.lineId, text, retryKeyFor(item.id));
      recordLineMessage({ kind: "push", userId: lead.lineId, leadId: lead.id, outboxId: item.id, mode: "live", ok: r.ok, status: r.status, text, error: r.ok ? "" : r.message });
      if (r.ok) {
        sent++;
        logActivity(lead.id, `${item.stepKey} を自動送信（LINE）`);
        detail.push({ id: item.id, result: "送信" });
        continue;
      }
      revert();
      failed++;
      logActivity(lead.id, `${item.stepKey}: LINE 送信失敗（${r.message}）`);
      detail.push({ id: item.id, result: r.message });
      if (r.status === 429) {
        capped = true; // 月間・レート上限。今サイクルはやめる
        break;
      }
    } catch (e) {
      revert();
      failed++;
      recordLineMessage({ kind: "push", userId: lead.lineId, leadId: lead.id, outboxId: item.id, mode: "live", ok: false, text, error: errMsg(e) });
      logActivity(lead.id, `${item.stepKey}: LINE 送信エラー（${errMsg(e)}）`);
      detail.push({ id: item.id, result: `エラー: ${errMsg(e)}` });
    }
  }

  const parts: string[] = [];
  parts.push(cfg.mode === "dry" ? `LINE ドライラン ${dry}件（LINE_MODE=dry のため未送信）` : `LINE 送信 ${sent}件`);
  if (failed) parts.push(`失敗 ${failed}件`);
  if (held) parts.push(`保留 ${held}件`);
  if (blocked) parts.push(`ブロック ${blocked}件`);
  if (unlinked) parts.push(`友だち未連携 ${unlinked}件`);
  if (capped) parts.push(`本日の上限（${cfg.dailyLimit}通）またはLINE側の上限に到達`);
  return { ok: failed === 0, count: sent, summary: parts.join("・"), detail };
}
