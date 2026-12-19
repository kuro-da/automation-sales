/**
 * ルールで埋まらなかった「必須欄」だけを Claude に埋めてもらう（API キーがある場合のみ）。
 * 氏名・カナ・連絡先など自社の本人情報は推測させない（設定漏れとして扱う）。
 */
import { generateStructured, hasApiKey } from "../../anthropic";
import type { FormMessage, MappedField, RawField, SenderProfile } from "./types";

interface AiAnswer {
  values: { key: string; value: string; skip: boolean }[];
}

const SYSTEM = `あなたは日本企業の問い合わせフォームに、営業のご挨拶を丁寧に送る担当者です。
与えられた「未入力の必須欄」それぞれに入れる値を決めてください。
- 送信者は自社（下記プロフィール）。自社について事実でないことは書かない。分からない数値は無難な範囲（例: 従業員数なら該当する選択肢）を選ぶ。
- 選択肢がある欄は、選択肢の文字列をそのまま value に入れる。問い合わせ種別なら「その他」「ご提案」「サービス・商品について」に近い物。
- 相手を欺く値、個人情報の捏造（他人の氏名・電話など）は入れない。決められない欄は skip=true。
- 値は短く、全角の日本語で自然に。`;

export async function aiFillRequired(params: {
  targets: MappedField[];
  raw: RawField[];
  profile: SenderProfile;
  message: FormMessage;
}): Promise<Map<string, { value: string; display: string }>> {
  const out = new Map<string, { value: string; display: string }>();
  if (!params.targets.length || !hasApiKey()) return out;
  const byKey = new Map(params.raw.map((r) => [r.key, r]));
  const list = params.targets.map((t) => {
    const r = byKey.get(t.key)!;
    return {
      key: t.key,
      label: r.label || r.placeholder || r.name,
      type: r.type,
      hint: r.row.slice(0, 120),
      maxlength: r.maxlength || undefined,
      options: r.options.length ? r.options.map((o) => o.label).filter(Boolean).slice(0, 40) : undefined,
    };
  });
  const p = params.profile;
  const res = await generateStructured<AiAnswer>({
    system: SYSTEM,
    userContent: `## 自社プロフィール
会社: ${p.company} / 部署: ${p.department || "なし"} / 担当: ${p.lastName}${p.firstName ? ` ${p.firstName}` : ""}
所在地: ${p.pref}${p.address} / Web: ${p.url || "なし"}

## 送る本文（要約用）
件名: ${params.message.subject}
${params.message.body.slice(0, 800)}

## 未入力の必須欄（JSON）
${JSON.stringify(list, null, 1)}`,
    toolName: "fill_fields",
    toolDescription: "各欄の key と入れる値",
    inputSchema: {
      type: "object",
      properties: {
        values: {
          type: "array",
          items: {
            type: "object",
            properties: { key: { type: "string" }, value: { type: "string" }, skip: { type: "boolean" } },
            required: ["key", "value", "skip"],
            additionalProperties: false,
          },
        },
      },
      required: ["values"],
      additionalProperties: false,
    },
    maxTokens: 2000,
  });
  for (const v of res?.values ?? []) {
    const r = byKey.get(v.key);
    if (!r || v.skip || !v.value?.trim()) continue;
    const val = v.value.trim();
    if (r.type === "select" || r.type === "radio" || r.type === "checkbox") {
      const o = r.options.find((x) => x.label === val) ?? r.options.find((x) => x.label.includes(val) || (val.length > 1 && val.includes(x.label) && x.label.length > 1));
      if (o) out.set(v.key, { value: r.type === "select" ? o.value : o.key, display: o.label });
    } else {
      out.set(v.key, { value: r.maxlength ? val.slice(0, r.maxlength) : val, display: val });
    }
  }
  return out;
}
