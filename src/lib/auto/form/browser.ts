/**
 * インストール済みの Microsoft Edge / Google Chrome を playwright-core でヘッドレス起動する（ブラウザのダウンロードはしない）。
 * FORM_BROWSER_CHANNEL（msedge / chrome）で優先チャネル、FORM_BROWSER_PATH で実行ファイルを直接指定できる。
 */
import { existsSync } from "node:fs";
import type { Browser, BrowserContext } from "playwright-core";
import { isPublicHttpUrl } from "../web";

const WIN_PATHS: Record<string, string[]> = {
  msedge: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
  chrome: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    `${process.env.LOCALAPPDATA ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
  ],
};
const NIX_PATHS: Record<string, string[]> = {
  msedge: ["/usr/bin/microsoft-edge", "/opt/microsoft/msedge/msedge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  chrome: ["/usr/bin/google-chrome", "/opt/google/chrome/chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
};

function channels(): string[] {
  const pref = (process.env.FORM_BROWSER_CHANNEL ?? "").trim();
  const list = ["msedge", "chrome"];
  return pref ? [pref, ...list.filter((c) => c !== pref)] : list;
}

/** 起動せずに見つかるブラウザを返す（/forms の設定表示用） */
export function findBrowser(): { channel: string; path: string } | null {
  const exe = (process.env.FORM_BROWSER_PATH ?? "").trim();
  if (exe) return existsSync(exe) ? { channel: "path", path: exe } : null;
  const table = process.platform === "win32" ? WIN_PATHS : NIX_PATHS;
  for (const ch of channels()) {
    const p = (table[ch] ?? []).find((x) => x && existsSync(x));
    if (p) return { channel: ch, path: p };
  }
  return null;
}

export async function launchBrowser(): Promise<{ browser: Browser; channel: string }> {
  const { chromium } = await import("playwright-core");
  const exe = (process.env.FORM_BROWSER_PATH ?? "").trim();
  const args = ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check", "--disable-extensions"];
  if (exe) return { browser: await chromium.launch({ executablePath: exe, headless: true, args, timeout: 30_000 }), channel: "path" };
  const errors: string[] = [];
  for (const channel of channels()) {
    try {
      return { browser: await chromium.launch({ channel, headless: true, args, timeout: 30_000 }), channel };
    } catch (e) {
      errors.push(`${channel}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }
  throw new Error(`ブラウザ（Edge / Chrome）を起動できません。${errors.join(" / ")}`);
}

/** 1サイト用のコンテキスト（Cookie 分離・日本語ロケール・社内ネットワークへの遮断） */
export async function newSiteContext(browser: Browser, allowPrivate: boolean): Promise<BrowserContext> {
  const ua = (await browser.newBrowserCDPSession().then(async (s) => {
    const v = (await s.send("Browser.getVersion")) as { userAgent: string };
    await s.detach().catch(() => {});
    return v.userAgent;
  }).catch(() => "")).replace(/HeadlessChrome/g, "Chrome");
  const ctx = await browser.newContext({
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    viewport: { width: 1280, height: 900 },
    userAgent: ua || undefined,
    extraHTTPHeaders: { "accept-language": "ja,en;q=0.6" },
    ignoreHTTPSErrors: true,
    acceptDownloads: false,
  });
  ctx.setDefaultTimeout(10_000);
  ctx.setDefaultNavigationTimeout(25_000);
  await ctx.route("**/*", (route) => {
    const req = route.request();
    const u = req.url();
    if (/^https?:/i.test(u) && !allowPrivate && !isPublicHttpUrl(u)) return route.abort("blockedbyclient");
    if (req.resourceType() === "media") return route.abort();
    return route.continue();
  });
  return ctx;
}
