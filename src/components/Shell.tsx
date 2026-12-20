"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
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
    <div className="min-h-screen" data-world={chrome ? "ship" : undefined}>
      <Nav businesses={businesses} top={chrome && <MapLink world={chrome} />} />
      <main className="lg:pl-64">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">{children}</div>
      </main>
    </div>
  );
}
