/**
 * ADMIN_PASSWORD_HASH を作る。
 *   npx tsx scripts/hash-password.ts            … 対話でパスワードを入力（画面に表示しない）
 *   npx tsx scripts/hash-password.ts "パスワード" … 引数で渡す（シェル履歴に残るので注意）
 * 出力された1行を .env.local の ADMIN_PASSWORD_HASH= に貼り、ADMIN_USER= にユーザー名を書く。
 */
import { createInterface } from "node:readline";
import { hashPassword, passwordProblem } from "../src/lib/auth";

async function readHidden(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
  let muted = false;
  out._writeToOutput = (s: string) => {
    if (!muted || s.includes(prompt)) process.stdout.write(s);
  };
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  let pw = process.argv[2];
  if (!pw) {
    pw = await readHidden("パスワード: ");
    const again = await readHidden("もう一度: ");
    if (pw !== again) {
      console.error("一致しません。");
      process.exit(1);
    }
  }
  const problem = passwordProblem(pw);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const hash = await hashPassword(pw);
  console.log("\n.env.local に次の2行を書いてください（ユーザー名は自由）:\n");
  console.log("ADMIN_USER=admin");
  console.log(`ADMIN_PASSWORD_HASH=${hash}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
