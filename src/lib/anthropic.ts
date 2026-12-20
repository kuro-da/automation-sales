import Anthropic from "@anthropic-ai/sdk";
import type { ChatMessage } from "./types";

export const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";

let _client: Anthropic | null = null;

export function getClient(): Anthropic {
  if (process.env.CLOUD_PREVIEW === "1") throw new Error("移行検証中は外部AIへのデータ送信を停止しています。");
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY が設定されていません。プロジェクト直下の .env.local に API キーを記入してください。",
    );
  }
  if (!_client) {
    _client = new Anthropic({ apiKey });
  }
  return _client;
}

/** 見本の値（sk-ant-xxxx…）は未設定として扱う */
export function hasApiKey(): boolean {
  const k = process.env.ANTHROPIC_API_KEY?.trim() ?? "";
  return k.startsWith("sk-ant-") && !/^sk-ant-x+$/i.test(k);
}

/** チャットメッセージを Anthropic の messages 形式へ */
export function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

/**
 * system プロンプトと会話履歴から、テキストを逐次返す ReadableStream を作る。
 * クライアントは response.body.getReader() でそのまま読める（プレーンテキスト）。
 */
export async function streamAssistantText(params: {
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
}): Promise<ReadableStream<Uint8Array>> {
  const client = getClient();
  const encoder = new TextEncoder();

  const anthropicStream = client.messages.stream({
    model: MODEL,
    max_tokens: params.maxTokens ?? 1024,
    temperature: params.temperature ?? 0.8,
    system: params.system,
    messages: toAnthropicMessages(params.messages),
  });

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of anthropicStream) {
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            controller.enqueue(encoder.encode(event.delta.text));
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      anthropicStream.abort();
    },
  });
}

/**
 * tool_use を使って構造化 JSON を1つ取り出すヘルパー。
 */
export async function generateStructured<T>(params: {
  system: string;
  userContent: string;
  toolName: string;
  toolDescription: string;
  inputSchema: Anthropic.Tool.InputSchema;
  maxTokens?: number;
}): Promise<T> {
  // 構造化出力（output_config.format）で取り出す。forced tool_choice は新しいモデルで 400 になるため使わない。
  // 未対応モデルで 400 のときだけ「JSONのみ出力」指示＋パースにフォールバック。
  const client = getClient();
  const base = {
    model: MODEL,
    max_tokens: params.maxTokens ?? 3000,
    messages: [{ role: "user" as const, content: params.userContent }],
  };
  const schema = params.inputSchema as unknown as Record<string, unknown>;
  let text = "";
  try {
    const res = await client.messages.create({
      ...base,
      system: `${params.system}

（出力: ${params.toolDescription}）`,
      output_config: { format: { type: "json_schema", schema } },
    });
    if (res.stop_reason === "refusal") throw new Error("モデルが応答を拒否しました。");
    text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  } catch (e) {
    if (!(e instanceof Anthropic.BadRequestError)) throw e;
    const res = await client.messages.create({
      ...base,
      system: `${params.system}

出力は次の JSON Schema に従う JSON オブジェクト1つだけにすること（前後に文章やコードフェンスを付けない）。
${JSON.stringify(schema)}`,
    });
    text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  }
  const s = text.trim();
  try {
    return JSON.parse(s) as T;
  } catch {
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1)) as T;
    throw new Error("構造化された結果を取得できませんでした。");
  }
}
