"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { logoutAction, sessionPingAction } from "@/app/auto-actions/auth-actions";

const COACH = ["/coach", "/roleplay", "/consult", "/script-review", "/history"];

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

const MAIN: { href: string; label: string; icon: ReactNode; match: (p: string) => boolean }[] = [
  { href: "/today", label: "今日やること", icon: <Icon d="M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />, match: (p) => p.startsWith("/today") },
  { href: "/", label: "ワールド選択", icon: <Icon d="M12 2l3 7 7 .8-5.3 4.7 1.6 7.2L12 18l-6.3 3.7 1.6-7.2L2 9.8 9 9z" />, match: (p) => p === "/" || p.startsWith("/b/") },
  { href: "/guide", label: "使い方", icon: <Icon d="M2 4h6a4 4 0 014 4v13a3 3 0 00-3-3H2zM22 4h-6a4 4 0 00-4 4v13a3 3 0 013-3h7z" />, match: (p) => p.startsWith("/guide") },
  { href: "/dashboard", label: "ダッシュボード", icon: <Icon d="M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10" />, match: (p) => p.startsWith("/dashboard") },
  { href: "/autopilot", label: "オートパイロット", icon: <Icon d="M12 2l2.5 6.5L21 9l-5 4.5L17.5 21 12 17l-5.5 4L8 13.5 3 9l6.5-.5z" />, match: (p) => p.startsWith("/autopilot") },
  { href: "/appointments", label: "アポ", icon: <Icon d="M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2zM9 16l2 2 4-4" />, match: (p) => p.startsWith("/appointments") },
  { href: "/deals", label: "商談ボード", icon: <Icon d="M3 5h18v15H3zM9 5V2h6v3M3 11h18M10 10v3h4v-3" />, match: (p) => p === "/deals" },
  { href: "/ads", label: "広告効果", icon: <Icon d="M3 3v18h18M7 15l5-6 4 3 5-8" />, match: (p) => p === "/ads" },
  { href: "/orders", label: "注文", icon: <Icon d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18M16 10a4 4 0 01-8 0" />, match: (p) => p.startsWith("/orders") },
  { href: "/inbox", label: "受信", icon: <Icon d="M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13l3.5 7v6a2 2 0 01-2 2H4a2 2 0 01-2-2v-6z" />, match: (p) => p.startsWith("/inbox") },
  { href: "/calls", label: "架電リスト", icon: <Icon d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z" />, match: (p) => p.startsWith("/calls") },
  { href: "/forms", label: "フォーム送信", icon: <Icon d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h5" />, match: (p) => p.startsWith("/forms") },
  { href: "/analytics", label: "営業分析", icon: <Icon d="M3 3v18h18M7 15l4-4 3 3 5-6" />, match: (p) => p.startsWith("/analytics") },
  { href: "/autopilot/line", label: "LINE連携", icon: <Icon d="M21 11.5a8.4 8.4 0 01-9 8.4 9 9 0 01-3.7-.8L3 21l1.9-4.4A8 8 0 013 11.5 8.4 8.4 0 0112 3a8.4 8.4 0 019 8.5z" />, match: (p) => p.startsWith("/autopilot/line") },
  { href: "/setup", label: "本番設定", icon: <Icon d="M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />, match: (p) => p.startsWith("/setup") },
  { href: "/prospects", label: "新規開拓", icon: <Icon d="M21 21l-5-5M18 10a8 8 0 11-16 0 8 8 0 0116 0M7 10h6m-3-3v6" />, match: (p) => p === "/prospects" },
  { href: "/leads", label: "リード", icon: <Icon d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM22 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8" />, match: (p) => p.startsWith("/leads") },
  { href: "/outbox", label: "配信キュー", icon: <Icon d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />, match: (p) => p.startsWith("/outbox") },
  { href: "/automation", label: "自動化フロー", icon: <Icon d="M4 4h6v6H4zM14 14h6v6h-6zM10 7h4a3 3 0 013 3v4" />, match: (p) => p.startsWith("/automation") },
  { href: "/import-art", label: "画像一括取込", icon: <Icon d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12" />, match: (p) => p.startsWith("/import-art") },
  { href: "/integrations", label: "連携設定", icon: <Icon d="M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l1-1" />, match: (p) => p.startsWith("/integrations") },
];

/** メニューのまとまり。毎日使う画面を上に、設定は下に（並びはここで変える） */
const GROUPS: { label: string; hrefs: string[] }[] = [
  { label: "毎日の作業", hrefs: ["/today", "/deals", "/inbox", "/outbox", "/appointments", "/calls", "/prospects", "/leads"] },
  { label: "状況を見る", hrefs: ["/", "/dashboard", "/autopilot", "/analytics", "/ads", "/orders", "/forms"] },
  { label: "設定・その他", hrefs: ["/setup", "/integrations", "/autopilot/line", "/automation", "/import-art", "/guide"] },
];

/** いまのページに当たるメニュー（/autopilot と /autopilot/line のように重なるときは長い方を優先） */
function activeHref(pathname: string): string | undefined {
  return MAIN.filter((l) => l.match(pathname)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

const COACH_LINKS: [string, string][] = [
  ["/coach", "コーチ ホーム"],
  ["/roleplay", "ロープレ"],
  ["/consult", "営業相談（壁打ち）"],
  ["/script-review", "スクリプト添削"],
  ["/history", "振り返り"],
];

export function Nav({ businesses, top }: { businesses: { id: string; short: string; name: string; hex: string }[]; top?: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<{ username: string; role: string } | null>(null);
  const lastPing = useRef(0);
  // セッションの延長と失効の確認（ページ移動ごと・最短1分おき）。失効していたらログイン画面へ
  useEffect(() => {
    if (pathname === "/login" || Date.now() - lastPing.current < 60_000) return;
    lastPing.current = Date.now();
    sessionPingAction()
      .then((u) => {
        if (u) setMe(u);
        else router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      })
      .catch(() => {});
  }, [pathname, router]);
  const inCoach = COACH.some((c) => pathname.startsWith(c));

  const item = (active: boolean) =>
    `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
      active ? "bg-white/10 text-white" : "text-slate-400 hover:bg-white/5 hover:text-white"
    }`;

  return (
    <aside className="mb-side flex flex-col bg-slate-900 text-slate-300 lg:fixed lg:inset-y-0 lg:left-0 lg:w-64 lg:overflow-y-auto">
      {top}
      <Link href="/" className="flex items-center gap-3 px-5 py-5">
        <span className="mb-logo grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-violet-500 text-sm font-black text-white shadow-lg shadow-brand-900/40">MB</span>
        <span className="leading-tight">
          <span className="block text-sm font-bold text-white">営業ポータル</span>
          <span className="block text-[11px] text-slate-500">MEDIA BRAIN</span>
        </span>
      </Link>

      <nav className="flex gap-1 overflow-x-auto px-3 pb-3 lg:flex-col lg:overflow-visible">
        {GROUPS.map((g) => (
          <div key={g.label} className="contents lg:block lg:space-y-0.5">
            <div className="hidden px-3 pb-1 pt-3 text-[10px] font-bold uppercase tracking-wider text-slate-500 lg:block">{g.label}</div>
            {g.hrefs.map((h) => MAIN.find((l) => l.href === h)).filter((l): l is (typeof MAIN)[number] => !!l).map((l) => {
              const on = activeHref(pathname) === l.href;
              return (
                <Link key={l.href} href={l.href} aria-current={on ? "page" : undefined} className={`${item(on)} whitespace-nowrap`}>
                  {l.icon}
                  {l.label}
                </Link>
              );
            })}
          </div>
        ))}
        <Link href="/coach" aria-current={inCoach ? "page" : undefined} className={`${item(inCoach)} whitespace-nowrap`}>
          <Icon d="M12 2a7 7 0 00-4 12.7V18h8v-3.3A7 7 0 0012 2zM9 21h6" />
          営業コーチAI
        </Link>
        {inCoach && (
          <div className="hidden space-y-0.5 border-l border-white/10 pl-3 lg:ml-5 lg:block">
            {COACH_LINKS.map(([href, label]) => (
              <Link key={href} href={href} className={`block rounded px-2 py-1 text-xs ${pathname.startsWith(href) && (href !== "/coach" || pathname === "/coach") ? "font-semibold text-white" : "text-slate-500 hover:text-slate-200"}`}>
                {label}
              </Link>
            ))}
          </div>
        )}
      </nav>

      <div className="flex items-center gap-2 border-t border-white/10 px-5 py-3 text-xs">
        <span className="min-w-0 flex-1 truncate text-slate-400">{me ? `${me.username}${me.role === "admin" ? "（管理者）" : ""}` : ""}</span>
        {me?.role === "admin" && (
          <Link href="/settings/users" className="whitespace-nowrap text-slate-400 hover:text-white">ユーザー管理</Link>
        )}
        <form action={logoutAction}>
          <button type="submit" className="whitespace-nowrap rounded-md border border-white/15 px-2 py-1 text-slate-300 hover:bg-white/10 hover:text-white">ログアウト</button>
        </form>
      </div>

      <div className="hidden px-5 pb-6 pt-3 lg:block">
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">事業</div>
        <ul className="space-y-0.5">
          {businesses.map((b) => (
            <li key={b.id}>
              <Link href={`/b/${b.id}`} className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition ${pathname === `/b/${b.id}` ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"}`}>
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: b.hex }} />
                {b.name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
