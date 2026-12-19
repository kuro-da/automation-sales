import type { AgentResult } from "./store";

/** TODO(reviewer): 担当AIが実装する。契約（関数名・引数・戻り値）は変更しないこと。 */
export async function reviewDrafts(opts: { businessId?: string; limit: number }): Promise<AgentResult> {
  return { ok: true, count: 0, summary: "未実装" };
}
