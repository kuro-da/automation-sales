/**
 * .env.local 読み書き（src/lib/envfile.ts）の試験。使い捨てフォルダだけを使い、本物の .env.local には触れない。
 *   npm run test:env
 * 書いた値を Next.js 本体の読み込み（@next/env）で読み戻して、同じ値になることも確かめる。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPatch, encodeValue, maskSecret, parseEnv, readEnvFile, updateEnvFile } from "../src/lib/envfile";

const require_ = createRequire(import.meta.url);
const nextEnv = require_("@next/env") as {
  loadEnvConfig: (dir: string, dev?: boolean, log?: { info: () => void; error: () => void }, force?: boolean) => { combinedEnv: Record<string, string | undefined> };
};

const dir = mkdtempSync(join(tmpdir(), "autosales-envfile-"));
const quiet = { info() {}, error() {} };

let passed = 0;
function step(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

/** Next.js が実際に読む値（別フォルダの .env.local として読ませる） */
function nextReads(text: string, keys: string[]): Record<string, string | undefined> {
  const d = mkdtempSync(join(dir, "next-"));
  writeFileSync(join(d, ".env.local"), text);
  for (const k of keys) delete process.env[k];
  const env = nextEnv.loadEnvConfig(d, true, quiet, true).combinedEnv;
  const out: Record<string, string | undefined> = {};
  for (const k of keys) {
    out[k] = env[k];
    delete process.env[k];
  }
  return out;
}

const BS = "\\";
const TRICKY: Record<string, string> = {
  T_PLAIN: "smtp.example.co.jp",
  T_SPACE: "  メディアブレイン 営業担当  ",
  T_HASH: "pa#ss word",
  T_HASH_START: "#abc",
  T_DQUOTE: 'say "hi"',
  T_SQUOTE: "it's",
  T_BOTH: `it's "quoted"`,
  T_BACKTICK_SQ: "a`b'c",
  T_DOLLAR: "p$ss$WORD$",
  T_DOLLAR_BRACE: "x${HOME}y",
  T_BACKSLASH: `C:${BS}Program Files (x86)${BS}Microsoft${BS}Edge${BS}msedge.exe`,
  T_BS_DOLLAR: `a${BS}$b`,
  T_BS_N: `line${BS}nnot-newline`,
  T_JSON: JSON.stringify([{ id: "b2", host: "smtp.x.jp", port: 587, user: "a@x.jp", passEnv: "MAIL_BOX_B2_PASS", fromName: "営業 担当", dailyMax: 50 }]),
  T_FOOTER: "株式会社メディアブレイン|〒409-3851 山梨県中巨摩郡昭和町河西1632-5|TEL 055-000-0000",
  T_EQUALS: "a=b=c",
  T_EMPTY: "",
  T_UNICODE: "ｶﾀｶﾅ・全角　スペース",
};

const ORIGINAL = [
  "# Anthropic API key",
  "ANTHROPIC_API_KEY=sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx",
  "",
  "# 使用モデル",
  "ANTHROPIC_MODEL=claude-sonnet-5",
  "UNKNOWN_KEEP=keep me # inline comment",
  "export EXPORTED=1",
  "# IMAP_HOST=imap.example.co.jp",
  "# IMAP_PORT=993",
  "MAIL_FOOTER='株式会社A|住所|TEL'",
  'MULTI="first',
  'second"',
  "TAIL=end",
  "",
].join("\n");

function main() {
  console.log("envfile 試験");

  step("読み取り: コメント・export・引用符・インラインコメント・複数行", () => {
    const v = parseEnv(ORIGINAL);
    assert.equal(v.ANTHROPIC_API_KEY, "sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx");
    assert.equal(v.UNKNOWN_KEEP, "keep me");
    assert.equal(v.EXPORTED, "1");
    assert.equal(v.MAIL_FOOTER, "株式会社A|住所|TEL");
    assert.equal(v.MULTI, "first\nsecond");
    assert.equal(v.TAIL, "end");
    assert.equal(v.IMAP_HOST, undefined);
  });

  step("更新: 変えた行だけ置き換え、コメント・順番・知らない項目はそのまま", () => {
    const { text, changed } = applyPatch(ORIGINAL, { ANTHROPIC_MODEL: "claude-opus-5-5", NOT_TOUCHED: undefined });
    assert.deepEqual(changed, ["ANTHROPIC_MODEL"]);
    assert.equal(text, ORIGINAL.replace("ANTHROPIC_MODEL=claude-sonnet-5", "ANTHROPIC_MODEL=claude-opus-5-5"));
  });

  step("同じ値なら変更なし・ファイル末尾の改行を保つ", () => {
    const { text, changed } = applyPatch(ORIGINAL, { TAIL: "end" });
    assert.deepEqual(changed, []);
    assert.equal(text, ORIGINAL);
  });

  step("新しい項目は # KEY= の見本の直後へ、見本が無ければ末尾へ", () => {
    const { text } = applyPatch(ORIGINAL, { IMAP_HOST: "imap.example.jp", NEW_ONE: "x" });
    const lines = text.split("\n");
    assert.equal(lines[lines.indexOf("# IMAP_HOST=imap.example.co.jp") + 1], "IMAP_HOST=imap.example.jp");
    assert.equal(lines[lines.length - 2], "NEW_ONE=x");
    assert.equal(lines[lines.length - 1], "");
  });

  step("null で行を削除（複数行の値もまとめて）", () => {
    const { text, changed } = applyPatch(ORIGINAL, { MULTI: null, NOPE: null });
    assert.deepEqual(changed, ["MULTI"]);
    assert.ok(!text.includes("first") && !text.includes('second"'));
    assert.ok(text.includes("TAIL=end"));
  });

  step("引用符が必要な値の書き方（#・空白・引用符・JSON・$・\\）", () => {
    assert.equal(encodeValue("abc.def"), "abc.def");
    assert.equal(encodeValue("pa#ss"), "'pa#ss'");
    assert.equal(encodeValue("a b"), "'a b'");
    assert.equal(encodeValue("it's"), "`it's`");
    assert.equal(encodeValue('[{"a":1}]'), `'[{"a":1}]'`);
    assert.equal(encodeValue("p$x"), `'p${BS}$x'`);
    assert.throws(() => encodeValue("a\nb"), /改行/);
    assert.throws(() => encodeValue(`'\`"`), /保存できない/);
  });

  step("難しい値の往復: 自前の読み取り・Next.js の読み取りの両方で同じ値", () => {
    const { text } = applyPatch(ORIGINAL, TRICKY);
    const mine = parseEnv(text);
    const next = nextReads(text, Object.keys(TRICKY));
    for (const [k, v] of Object.entries(TRICKY)) {
      assert.equal(mine[k], v, `自前 ${k}`);
      assert.equal(next[k], v, `Next.js ${k}`);
    }
    // JSON はそのまま JSON.parse できる
    assert.equal(JSON.parse(next.T_JSON!)[0].passEnv, "MAIL_BOX_B2_PASS");
    // 元の行は残っている
    assert.ok(text.startsWith("# Anthropic API key\nANTHROPIC_API_KEY=sk-ant-x"));
    assert.ok(text.includes("UNKNOWN_KEEP=keep me # inline comment"));
  });

  step("書き換えを2回重ねても値が崩れない", () => {
    const once = applyPatch(ORIGINAL, TRICKY).text;
    const twice = applyPatch(once, { ...TRICKY, TAIL: "end2" }).text;
    const v = parseEnv(twice);
    for (const [k, val] of Object.entries(TRICKY)) assert.equal(v[k], val);
    assert.equal(v.TAIL, "end2");
  });

  step("CRLF・BOM のファイルはその形式を保つ", () => {
    const crlf = "﻿# c\r\nA=1\r\nB=2\r\n";
    const { text } = applyPatch(crlf, { B: "3", C: "x y" });
    assert.equal(text, "﻿# c\r\nA=1\r\nB=3\r\nC='x y'\r\n");
  });

  step("不正な項目名は拒否", () => {
    assert.throws(() => applyPatch("", { "BAD KEY": "x" }), /項目名/);
    assert.throws(() => applyPatch("", { "A=B": "x" }), /項目名/);
  });

  step("ファイル保存: .bak に直前の内容、一時ファイルが残らない、process.env に反映", () => {
    const d = mkdtempSync(join(dir, "file-"));
    const file = join(d, ".env.local");
    writeFileSync(file, ORIGINAL);
    delete process.env.T_SPACE;
    const r = updateEnvFile({ T_SPACE: TRICKY.T_SPACE, ANTHROPIC_MODEL: "claude-haiku-5-5", TAIL: null }, { file });
    assert.deepEqual(r.changed.sort(), ["ANTHROPIC_MODEL", "TAIL", "T_SPACE"]);
    assert.equal(r.backup, `${file}.bak`);
    assert.equal(readFileSync(`${file}.bak`, "utf8"), ORIGINAL);
    assert.deepEqual(readdirSync(d).sort(), [".env.local", ".env.local.bak"]);
    const back = readEnvFile(file);
    assert.equal(back.exists, true);
    assert.equal(back.values.T_SPACE, TRICKY.T_SPACE);
    assert.equal(back.values.TAIL, undefined);
    assert.equal(process.env.T_SPACE, TRICKY.T_SPACE);
    assert.equal(process.env.TAIL, undefined);
    // モデルはモジュールに保持されるので再起動が必要
    assert.deepEqual(r.restart, ["ANTHROPIC_MODEL"]);
    delete process.env.T_SPACE;
    delete process.env.ANTHROPIC_MODEL;
  });

  step("ファイル保存: 変更なしなら書かない（.bak も作らない）・無いファイルは新規作成", () => {
    const d = mkdtempSync(join(dir, "file2-"));
    const file = join(d, ".env.local");
    const r0 = updateEnvFile({ X: "1" }, { file, applyToProcess: false });
    assert.equal(r0.backup, null);
    assert.equal(readFileSync(file, "utf8"), "X=1\n");
    const r1 = updateEnvFile({ X: "1" }, { file, applyToProcess: false });
    assert.deepEqual(r1.changed, []);
    assert.ok(!existsSync(`${file}.bak`));
    assert.equal(process.env.X, undefined);
  });

  step("伏せ字: 秘密を全部は出さない", () => {
    assert.equal(maskSecret(""), "");
    assert.equal(maskSecret(undefined), "");
    const key = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-wxyz";
    const m = maskSecret(key);
    assert.ok(m.startsWith("sk-ant-") && m.endsWith("wxyz"));
    assert.ok(!m.includes("ABCDEFGHIJ"));
    assert.equal(maskSecret("short"), "••••••••（5文字）");
    const pw = "abcd efgh ijkl mnop";
    assert.equal(maskSecret(pw, 0), `••••••••（${pw.length}文字）`);
    assert.ok(!maskSecret("0123456789abcdef").includes("456789ab"));
  });

  console.log(`\n${passed} 件 OK`);
}

try {
  main();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
