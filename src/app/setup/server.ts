/**
 * /setup のサーバー側の共通処理（現在値の取得・表示用の値・LINE 項目の読み取り）。
 * 秘密の値はここから先（ブラウザ）へは伏せ字でしか渡さない。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isSecretKey, maskSecret, pendingRestart, readEnvFile } from "@/lib/envfile";
import type { FieldDef, FieldView, MailboxRow } from "./fields";

/** 保存済みの値（.env.local 優先。無ければ起動時の環境変数） */
export function currentValues(): (k: string) => string {
  const file = readEnvFile().values;
  return (k: string) => (Object.prototype.hasOwnProperty.call(file, k) ? file[k] : (process.env[k] ?? ""));
}

export function toView(defs: FieldDef[], get: (k: string) => string): FieldView[] {
  const restart = new Set(pendingRestart());
  return defs.map((d) => {
    let v = get(d.key);
    if (d.kind === "secret") {
      if (d.key === "ANTHROPIC_API_KEY" && /^sk-ant-x+$/i.test(v.trim())) v = ""; // 見本の値は未設定扱い（hasApiKey と同じ）
      const keep = d.key === "ANTHROPIC_API_KEY" ? 4 : 0;
      return { ...d, value: "", secretSet: !!v.trim(), masked: maskSecret(v, keep), restart: restart.has(d.key) };
    }
    return { ...d, value: v, restart: restart.has(d.key) };
  });
}

/* ------------------------------ 法定表示（MAIL_FOOTER） ------------------------------ */

export function splitFooter(footer: string): { company: string; address: string; phone: string; extra: string } {
  const parts = footer.split("|").map((x) => x.trim()).filter(Boolean);
  return { company: parts[0] ?? "", address: parts[1] ?? "", phone: parts[2] ?? "", extra: parts.slice(3).join("\n") };
}

export function joinFooter(p: { company: string; address: string; phone: string; extra: string }): string {
  const clean = (s: string) => s.replace(/[|\r\n]+/g, " ").trim();
  return [p.company, p.address, p.phone, ...p.extra.split(/\r?\n/)].map(clean).filter(Boolean).join("|");
}

export function footerPlaceholder(footer: string): boolean {
  return !footer.trim() || /000-0000|住所をここに/.test(footer);
}

/* ------------------------------ LINE（.env.example から自動で拾う） ------------------------------ */

/** .env.example に書かれた LINE_* の項目（直前のコメントを説明として使う） */
export function lineFieldsFromExample(): FieldDef[] {
  const file = path.join(process.cwd(), ".env.example");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const out: FieldDef[] = [];
  const seen = new Set<string>();
  let comments: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const m = /^#?\s*(LINE_[A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) {
      const key = m[1];
      if (!seen.has(key)) {
        seen.add(key);
        const sample = m[2].trim();
        const secret = isSecretKey(key);
        const mode = /_MODE$/.test(key);
        out.push({
          key,
          label: key,
          kind: secret ? "secret" : mode ? "select" : /^\d+$/.test(sample) ? "number" : "text",
          options: mode
            ? [
                { value: "dry", label: "dry — 送らず記録だけ" },
                { value: "live", label: "live — 実際に送る" },
              ]
            : undefined,
          allowCustom: mode,
          help: comments.join(" ") || undefined,
          placeholder: !secret && sample && !/x{6,}/i.test(sample) ? sample : undefined,
          wide: secret,
        });
      }
      comments = [];
      continue;
    }
    if (line.startsWith("#")) {
      const c = line.replace(/^#+\s*/, "");
      // 「--- 見出し ---」は説明に使わない
      if (c && !/^---/.test(c)) comments.push(c);
      else comments = [];
    } else comments = [];
  }
  return out;
}

/* ------------------------------ 送信ボックス（MAIL_ACCOUNTS） ------------------------------ */

export function rawMailAccounts(json: string): { rows: Record<string, unknown>[]; error: string } {
  if (!json.trim()) return { rows: [], error: "" };
  try {
    const v = JSON.parse(json);
    if (!Array.isArray(v)) return { rows: [], error: "MAIL_ACCOUNTS が JSON 配列ではありません" };
    return { rows: v.filter((x) => x && typeof x === "object"), error: "" };
  } catch (e) {
    return { rows: [], error: `MAIL_ACCOUNTS の JSON が読めません: ${(e as Error).message}` };
  }
}

export function boxPassEnvName(id: string): string {
  return `MAIL_BOX_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASS`;
}

export function mailboxRows(get: (k: string) => string): { rows: MailboxRow[]; error: string } {
  const { rows, error } = rawMailAccounts(get("MAIL_ACCOUNTS"));
  const s = (r: Record<string, unknown>, k: string) => (typeof r[k] === "string" ? (r[k] as string) : typeof r[k] === "number" || typeof r[k] === "boolean" ? String(r[k]) : "");
  return {
    error,
    rows: rows.map((r) => {
      const passEnv = s(r, "passEnv");
      const pass = s(r, "pass") || (passEnv ? get(passEnv) : "");
      return {
        origId: s(r, "id"),
        id: s(r, "id"),
        host: s(r, "host"),
        port: s(r, "port"),
        secure: r.secure === true || r.secure === "true",
        user: s(r, "user"),
        from: s(r, "from"),
        fromName: s(r, "fromName"),
        dailyMax: s(r, "dailyMax"),
        warmupStart: s(r, "warmupStart"),
        passEnv,
        passSet: !!pass,
        passMasked: maskSecret(pass, 0),
      };
    }),
  };
}
