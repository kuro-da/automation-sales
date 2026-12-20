import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";
import { Shell } from "@/components/Shell";
import { WorldBanner } from "@/components/WorldBanner";
import { coreWorld, worldCss } from "@/lib/core-ui";
import { allWorlds } from "@/lib/worlds";

export const metadata: Metadata = {
  title: "メディアブレイン 営業ポータル",
  description: "全事業の営業自動化ポータル。ワールドを選んで、AI社員と営業を進める。",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // CORE_UI は起動時の設定で決める（ビルド時の値で固定しない）
  await connection();
  const world = coreWorld();
  return (
    <html lang="ja">
      <body>
        {world && <style data-core-ui="internal" dangerouslySetInnerHTML={{ __html: worldCss(world) }} />}
        <Shell
          businesses={allWorlds().map(({ id, short, name, hex }) => ({ id, short, name, hex }))}
          world={world ? { mapUrl: world.mapUrl, label: `${world.region}（${world.app}）から世界地図へ戻る`, banner: <WorldBanner world={world} /> } : undefined}
        >
          {children}
        </Shell>
      </body>
    </html>
  );
}
