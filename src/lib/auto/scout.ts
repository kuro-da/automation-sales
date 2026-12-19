import type { AgentResult } from "./store";

/** TODO(scout): 担当AIが実装する。契約（関数名・引数・戻り値）は変更しないこと。 */
export async function scoutLeads(businessId: string, opts: { count: number }): Promise<AgentResult> {
  return { ok: true, count: 0, summary: "未実装" };
}
