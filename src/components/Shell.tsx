"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { Suspense } from "react";
import { MissionHeading } from "./MissionHeading";
import "./expedition.css";
import { Nav } from "./Nav";

type Biz = { id: string; short: string; name: string; hex: string };

/** 社内UI（CORE_UI=internal）のときだけサーバーから渡る。標準UIでは undefined。 */
export type WorldChrome = { mapUrl: string; label: string; banner: ReactNode };

/** お客様に見せる公開画面。社内UIでも装飾・地図への導線は出さない。 */
const isCustomerPage = (p: string) => p.startsWith("/book/") || p === "/login" || p.startsWith("/login/") || p.startsWith("/go/");

/** 未保存の入力があるときは、地図へ移る前に確認する */
function MapLink({ world, float }: { world: WorldChrome; float?: boolean }) {
  const dirty = useRef(false);
  const pathname = usePathname();
  useEffect(() => {
    dirty.current = false;
    const mark = (e: Event) => {
      if ((e.target as Element | null)?.closest?.("form")) dirty.current = true;
    };
    const clear = () => {
      dirty.current = false;
    };
    document.addEventListener("input", mark, true);
    document.addEventListener("submit", clear, true);
    return () => {
      document.removeEventListener("input", mark, true);
      document.removeEventListener("submit", clear, true);
    };
  }, [pathname]);
  return (
    <a
      href={world.mapUrl}
      className={`mb-home${float ? " mb-float" : ""}`}
      aria-label={world.label}
      title={world.label}
      onClick={(e) => {
        if (dirty.current && !window.confirm("保存していない入力があります。このまま世界地図へ移動しますか？")) e.preventDefault();
      }}
    >
      {world.banner}
    </a>
  );
}

/** トップ（ワールド選択）は全画面のゲーム画面、それ以外はサイドバー付きの業務画面。 */
export function Shell({ businesses, world, children }: { businesses: Biz[]; world?: WorldChrome; children: React.ReactNode }) {
  const pathname = usePathname();
  const menu = useRef<HTMLDialogElement>(null);
  useEffect(()=>{menu.current?.close()},[pathname]);
  if (pathname.startsWith("/book/") || pathname === "/login") return <>{children}</>;
  const chrome = world && !isCustomerPage(pathname) ? world : undefined;
  if (pathname === "/")
    return (
      <>
        {children}
        {chrome && (
          <div data-world="ship">
            <MapLink world={chrome} float />
          </div>
        )}
      </>
    );
  return (
    <div className="expedition min-h-screen" data-realm={pathname.startsWith("/b/") ? pathname.split("/")[2] : "hub"} data-world={chrome ? "ship" : undefined}>
      <div className="gamebar">
        <button type="button" aria-haspopup="dialog" onClick={()=>menu.current?.showModal()}>
          <svg width="22" height="18" viewBox="0 0 22 18" aria-hidden="true"><path d="M0 2H22M0 9H16M0 16H22" stroke="currentColor" strokeWidth="2"/></svg> メニュー
        </button>
        <Link href="/" className="gamebrand">MB <span>WORLD QUEST</span></Link>
        <nav><Link href="/today">今日の依頼</Link><Link href="/">世界地図</Link></nav>
      </div>
      <dialog ref={menu} className="game-menu" aria-label="営業メニュー" onClick={e=>{
        if(e.target===e.currentTarget || (e.target as Element).closest("a")) menu.current?.close();
      }}>
        <button autoFocus onClick={()=>menu.current?.close()}>閉じる　×</button>
        <Nav businesses={businesses} top={chrome && <MapLink world={chrome} />} />
      </dialog>
      <main>
        <div className="expedition-body">
          {pathname.startsWith("/b/") ? children : <>
            <Suspense fallback={null}><MissionHeading businesses={businesses}/></Suspense>
            <div className="ledger">{children}</div>
          </>}
        </div>
      </main>
    </div>
  );
}
