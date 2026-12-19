/**
 * 送信：承認済みメールを期日の古い順に送る。sendEmailAction と同じ安全確認に加えて、
 * 「現在の文面に対する合格レビュー」がある物だけ送る。自動送信オフなら何もしない。
 * LINE は API 未連携のため手動（件数だけ数える）。
 */
import { autoDb, getSettings, type AgentResult } from "./store";
import { countSentToday, getLead, getOutboxItem, listOutbox, logActivity } from "../crm";
import { getDb } from "../db";
import { getMailConfig, sendMail } from "../mailer";
import { hasPassingReview } from "./reviewer";
import { checkLead, errMsg, sleep } from "./wr-checks";
import { getBusiness } from "../businesses";

const GAP_MS = 2_000; // 実送信の間隔（SMTP・相手サーバへの配慮）

export async function sendApproved(opts: { limit: number }): Promise<AgentResult> {
  if (!getSettings().autoSend) return { ok: true, count: 0, summary: "自動送信オフ" };

  const limit = Math.max(0, Math.floor(opts.limit || 0));
  const cfg = getMailConfig();
  const now = new Date().toISOString();
  const approved = listOutbox({ status: "approved" }).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const lineManual = approved.filter((i) => i.channel === "line").length;
  // dry で一度処理した物は再処理しない（毎サイクル同じ物を空打ちしてログが膨らむのを防ぐ）
  autoDb().exec("CREATE TABLE IF NOT EXISTS sender_dryrun (outbox_id TEXT PRIMARY KEY, at TEXT NOT NULL)");
  const dried = new Set((autoDb().prepare("SELECT outbox_id FROM sender_dryrun").all() as { outbox_id: string }[]).map((r) => r.outbox_id));
  // dry / test は実送信しない（sent にならない）ので、一度処理した物は記録して再処理しない
  const emails = approved.filter((i) => i.channel === "email" && i.dueAt <= now && !(cfg.mode !== "live" && dried.has(i.id)));

  let sent = 0,
    dry = 0,
    failed = 0,
    held = 0,
    attempted = 0;
  let capped = false;
  let capMsg = "";
  const detail: { id: string; result: string }[] = [];

  for (const item of emails) {
    if (attempted >= limit) break;
    if (cfg.mode !== "dry" && countSentToday("email") >= cfg.dailyLimit) {
      capped = true;
      break;
    }
    const lead = getLead(item.leadId);
    const lc = checkLead(item, lead, lead ? getBusiness(lead.businessId) : undefined);
    if (!lead || lc.block.length) {
      held++;
      detail.push({ id: item.id, result: `保留: ${lc.block.join(" / ")}` });
      continue;
    }
    if (!hasPassingReview(item)) {
      held++;
      detail.push({ id: item.id, result: "保留: 現在の文面に合格レビューがありません" });
      continue;
    }

    if (attempted > 0 && cfg.mode !== "dry") await sleep(GAP_MS);
    // 待ち時間の間に人が送信・取り下げ・編集した可能性があるので、最新の状態で原子的に確保する
    const cur = getOutboxItem(item.id);
    if (!cur || cur.status !== "approved" || cur.subject !== item.subject || cur.body !== item.body) {
      held++;
      detail.push({ id: item.id, result: "保留: 送信直前に状態か文面が変わりました" });
      continue;
    }
    const claimed = cfg.mode === "live" ? Number(getDb().prepare("UPDATE outbox SET status='sent', sent_at=? WHERE id=? AND status='approved'").run(new Date().toISOString(), item.id).changes) === 1 : true;
    if (!claimed) continue;
    attempted++;
    try {
      const r = await sendMail({ to: lead.email, subject: item.subject, body: item.body, leadId: lead.id, outboxId: item.id });
      if (r.deferred) {
        // 送らずに後回し（全ボックス上限／担当ボックスが本日不可／同一ドメインの間引き）。承認済みのまま残す
        if (cfg.mode === "live") getDb().prepare("UPDATE outbox SET status='approved', sent_at=NULL WHERE id=? AND status='sent'").run(item.id);
        attempted--;
        if (r.deferred === "cap" || r.deferred === "none") {
          capped = true;
          capMsg = r.message;
          break;
        }
        held++;
        detail.push({ id: item.id, result: `保留: ${r.message}` });
        continue;
      }
      if (r.ok && r.sent) {
        sent++;
        logActivity(lead.id, `${item.stepKey} を自動送信（email → ${lead.email}）`);
      } else {
        if (cfg.mode === "live") getDb().prepare("UPDATE outbox SET status='approved', sent_at=NULL WHERE id=? AND status='sent'").run(item.id);
        if (r.ok) {
          dry++;
          if (cfg.mode !== "live") autoDb().prepare("INSERT OR IGNORE INTO sender_dryrun (outbox_id, at) VALUES (?, ?)").run(item.id, now);
        } else failed++;
        logActivity(lead.id, `${item.stepKey}: ${r.message}`);
      }
      detail.push({ id: item.id, result: r.message });
    } catch (e) {
      if (cfg.mode === "live") getDb().prepare("UPDATE outbox SET status='approved', sent_at=NULL WHERE id=? AND status='sent'").run(item.id);
      failed++;
      logActivity(lead.id, `${item.stepKey}: 自動送信エラー（${errMsg(e)}）`);
      detail.push({ id: item.id, result: `エラー: ${errMsg(e)}` });
    }
  }

  const parts: string[] = [];
  if (cfg.mode === "dry") parts.push(`ドライラン ${dry}件（MAIL_MODE=dry のため未送信）`);
  else {
    parts.push(`送信 ${sent}件`);
    if (cfg.mode === "test" && dry) parts.push(`テスト送信 ${dry}件`);
  }
  if (failed) parts.push(`失敗 ${failed}件`);
  if (held) parts.push(`保留 ${held}件`);
  if (capped) parts.push(capMsg || `本日の上限（${cfg.dailyLimit}通）に到達`);
  if (lineManual) parts.push(`LINE手動 ${lineManual}件`);
  return {
    ok: failed === 0,
    count: sent,
    summary: parts.join("・"),
    detail,
  };
}
