/**
 * .env.local の安全な読み書き（/setup 画面用）。
 * - コメント・行の順番・知らない項目はそのまま残す（書き換えるのは指定した項目の行だけ）
 * - 値は Next.js（@next/env = dotenv + dotenv-expand）が同じ値として読み戻せる形で書く
 *     ・空白 / # / 引用符 / JSON などは引用符で囲む（' → ` → " の順に、値に含まれない物を使う）
 *     ・$ は \$ にする（$NAME が別の変数に展開されるのを防ぐ）
 *     ・改行は書けない（エラー）
 * - 書き込みは一時ファイル → rename（途中で落ちても壊れない）。直前の内容は .env.local.bak に残す
 * - 値（秘密情報）はログに出さない
 */
import { copyFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ENV_FILE = () => path.join(process.cwd(), ".env.local");

export type EnvPatch = Record<string, string | null | undefined>; // null = 行を削除 / undefined = 変更しない

interface Line {
  raw: string; // 元の行（複数行の値は改行込み）
  key?: string;
}

const KEY_LINE = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/;

/** ファイルを行に分ける（"…" が次の行に続く複数行の値は1行として扱う） */
function splitLines(text: string): Line[] {
  const src = text.replace(/^﻿/, "").split(/\r?\n/);
  const out: Line[] = [];
  for (let i = 0; i < src.length; i++) {
    const m = KEY_LINE.exec(src[i]);
    if (!m) {
      out.push({ raw: src[i] });
      continue;
    }
    let raw = src[i];
    const v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'" || q === "`") && !closes(v, q)) {
      // 閉じ引用符が見つかるまで次の行を含める
      let j = i + 1;
      let acc = raw;
      while (j < src.length) {
        acc += "\n" + src[j];
        if (src[j].includes(q)) break;
        j++;
      }
      if (j < src.length) {
        raw = acc;
        i = j;
      }
    }
    out.push({ raw, key: m[1] });
  }
  return out;
}

function closes(v: string, q: string): boolean {
  // 先頭の引用符の後に同じ引用符がある（\" はエスケープ扱い）
  for (let i = 1; i < v.length; i++) {
    if (v[i] === "\\" && q === '"') {
      i++;
      continue;
    }
    if (v[i] === q) return true;
  }
  return false;
}

/** 1行（KEY=...）の値部分を、Next.js が読むのと同じ値に戻す（変数の展開はしない） */
function decodeValue(rawAfterEq: string): string {
  let v = rawAfterEq.trim();
  const q = v[0];
  if (q === "'" || q === '"' || q === "`") {
    // dotenv: 先頭の引用符と対応する閉じ引用符まで。後ろのコメントは捨てる
    let end = -1;
    for (let i = 1; i < v.length; i++) {
      if (v[i] === "\\" && q !== "`" && v[i + 1] === q) {
        i++;
        continue;
      }
      if (v[i] === q) end = i;
    }
    // dotenv は「最後の」同じ引用符までを値とする（後ろが空白/コメントだけの場合）
    if (end > 0) {
      const tail = v.slice(end + 1).trim();
      if (tail === "" || tail.startsWith("#")) {
        v = v.slice(1, end);
        if (q === '"') v = v.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
        return v.replace(/\\\$/g, "$");
      }
    }
  }
  // 引用符なし: # 以降はコメント、前後の空白は無視
  const hash = v.indexOf("#");
  if (hash >= 0) v = v.slice(0, hash);
  return v.trim().replace(/\\\$/g, "$");
}

/** .env 形式のテキストを読み取る（同じ項目が複数あれば後ろが優先＝dotenv と同じ） */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of splitLines(text)) {
    if (!l.key) continue;
    const eq = l.raw.indexOf("=");
    out[l.key] = decodeValue(l.raw.slice(eq + 1));
  }
  return out;
}

const SAFE_PLAIN = /^[A-Za-z0-9_.,:/@+\-=%~?!*()[\]{}^]*$/;

/** 値を .env の右辺として書ける形にする */
export function encodeValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("改行を含む値は保存できません");
  const v = value.replace(/\$/g, "\\$");
  if (v === "" ) return "";
  if (SAFE_PLAIN.test(v) && !/^[\s'"`]/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  if (!v.includes("`")) return `\`${v}\``;
  // ' と ` を両方含む: 二重引用符（\" は使えないので " を含む値は保存不可。\n という並びも改行に化けるので不可）
  if (!v.includes('"') && !/\\[nr]/.test(v)) return `"${v}"`;
  throw new Error("この値は .env に保存できない文字の組み合わせです（' ` \" をすべて含む）");
}

export function isValidKey(k: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(k);
}

/** テキストに変更を当てる（コメント・順番・知らない項目は保持）。純粋関数（試験用に公開） */
export function applyPatch(text: string, patch: EnvPatch): { text: string; changed: string[] } {
  const crlf = /\r\n/.test(text);
  const bom = text.startsWith("﻿");
  const lines = splitLines(text);
  const current = parseEnv(text);
  const changed: string[] = [];
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  for (const k of keys) if (!isValidKey(k)) throw new Error(`項目名が正しくありません: ${k}`);

  let out = lines.slice();
  for (const k of keys) {
    const next = patch[k];
    const has = out.some((l) => l.key === k);
    if (next === null) {
      if (!has) continue;
      out = out.filter((l) => l.key !== k);
      changed.push(k);
      continue;
    }
    const value = next as string;
    if (has && current[k] === value) continue;
    const rendered = `${k}=${encodeValue(value)}`;
    if (has) {
      out = out.map((l) => (l.key === k ? { raw: rendered, key: k } : l));
    } else {
      // コメントアウトされた見本（# KEY=...）があればその直後へ、無ければ末尾へ
      const re = new RegExp(`^\\s*#\\s*${k}\\s*=`);
      let at = -1;
      out.forEach((l, i) => {
        if (!l.key && re.test(l.raw)) at = i;
      });
      if (at >= 0) out.splice(at + 1, 0, { raw: rendered, key: k });
      else {
        // 末尾の空行の前に入れる
        let end = out.length;
        while (end > 0 && out[end - 1].raw.trim() === "" && !out[end - 1].key) end--;
        out.splice(end, 0, { raw: rendered, key: k });
      }
    }
    changed.push(k);
  }
  let body = out.map((l) => l.raw).join("\n");
  if (body !== "" && !body.endsWith("\n")) body += "\n";
  if (crlf) body = body.replace(/\r?\n/g, "\r\n");
  return { text: (bom ? "﻿" : "") + body, changed };
}

/* ------------------------------ 再起動が必要な項目 ------------------------------ */

/**
 * 起動時に一度だけ読まれてモジュールに保持される項目（process.env を書き換えても反映されない）。
 *  - ANTHROPIC_API_KEY: anthropic.ts の getClient() がクライアントを使い回す
 *  - ANTHROPIC_MODEL: anthropic.ts の MODEL 定数（ANTHROPIC_SCOUT_MODEL 未設定時の発掘モデルも同じ）
 *  - FORM_SHOT_DIR: form/engine.ts の SHOT_DIR 定数
 *  - DATABASE_PATH: db.ts が最初の接続で決める
 *  - AUTOPILOT_DISABLED: scheduler.ts の起動時に判定
 */
export const RESTART_KEYS = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "FORM_SHOT_DIR", "DATABASE_PATH", "AUTOPILOT_DISABLED"]);

// サーバーのプロセスが再起動すれば消える＝「再起動待ち」の記録としてちょうどよい
const g = globalThis as unknown as { __envPendingRestart?: Set<string> };
const pending = (g.__envPendingRestart ??= new Set<string>());

/** 保存したが、サーバーの再起動まで反映されない項目 */
export function pendingRestart(): string[] {
  return [...pending];
}

/* ------------------------------ ファイル操作 ------------------------------ */

export function readEnvFile(file = ENV_FILE()): { exists: boolean; values: Record<string, string> } {
  if (!existsSync(file)) return { exists: false, values: {} };
  return { exists: true, values: parseEnv(readFileSync(file, "utf8")) };
}

function renameWithRetry(from: string, to: string) {
  // Windows ではエディタやファイル監視が一瞬つかんでいて EPERM/EBUSY になることがある
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 8 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
      const until = Date.now() + 50 * (i + 1);
      while (Date.now() < until) {
        /* 少し待つ */
      }
    }
  }
}

export interface UpdateResult {
  changed: string[];
  restart: string[]; // 再起動しないと反映されない項目（今回変わった物）
  backup: string | null;
}

/**
 * .env.local を更新する。null は行の削除、undefined は無視。
 * applyToProcess（既定 true）: 実行中のサーバーの process.env にも反映し、大半の設定を即時有効にする。
 */
export function updateEnvFile(patch: EnvPatch, opts: { file?: string; applyToProcess?: boolean } = {}): UpdateResult {
  const file = opts.file ?? ENV_FILE();
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const { text, changed } = applyPatch(before, patch);
  if (!changed.length) return { changed, restart: [], backup: null };

  let backup: string | null = null;
  if (existsSync(file)) {
    backup = `${file}.bak`;
    copyFileSync(file, backup);
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* 一時ファイルが無ければ何もしない */
    }
    throw new Error(`.env.local を保存できませんでした（${(e as NodeJS.ErrnoException).code ?? "error"}）`);
  }

  const restart: string[] = [];
  if (opts.applyToProcess !== false) {
    const after = parseEnv(text);
    for (const k of changed) {
      if (patch[k] === null) delete process.env[k];
      else process.env[k] = after[k];
      if (RESTART_KEYS.has(k)) {
        pending.add(k);
        restart.push(k);
      }
    }
  }
  return { changed, restart, backup };
}

/* ------------------------------ 表示用 ------------------------------ */

/**
 * 秘密の値を伏せ字にする。keep=末尾（と先頭）を何文字見せるか。
 * 12文字未満や keep=0 は文字数だけ（例「••••••••（16文字）」）。
 */
export function maskSecret(value: string | undefined | null, keep = 4): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  if (keep <= 0 || v.length < 12) return `••••••••（${v.length}文字）`;
  const k = Math.min(keep, Math.floor(v.length / 4));
  const head = v.startsWith("sk-ant-") ? "sk-ant-" : v.slice(0, k);
  return `${head}…${v.slice(-k)}`;
}

/** 名前から秘密の項目か判断する（パスワード・鍵・トークン） */
export function isSecretKey(key: string): boolean {
  return /(PASS|PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE)/.test(key);
}
