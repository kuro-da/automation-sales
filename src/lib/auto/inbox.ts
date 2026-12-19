import type { AgentResult } from "./store";

/** TODO(inbox): 担当AIが実装する。契約（関数名・引数・戻り値）は変更しないこと。 */
export async function processInbox(opts: { limit: number } = { limit: 50 }): Promise<AgentResult> {
  return { ok: true, count: 0, summary: "未実装" };
}
