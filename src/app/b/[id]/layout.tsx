import { GearProvider, Treasury } from "@/components/Treasury";
import { collected, equipment, bonusXp } from "@/lib/rewardStore";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getWorld } from "@/lib/worlds";
import { WorldTabs } from "@/components/WorldTabs";
import { Campaign } from "@/components/Campaign";
import { fullRoster } from "@/lib/team";
import { partyBackdrop } from "@/lib/partyArt";
import { countOutbox, getWorldStats, leadBreakdown, listWorldArtVersions } from "@/lib/crm";
import { autoRunAction } from "../../actions";

export default async function WorldLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = getWorld(id);
  if (!b) notFound();
  const stats = getWorldStats(id);
  const leads = leadBreakdown({businessId:id});
  const scene=partyBackdrop(id,listWorldArtVersions()[id]) ?? "/party/"+id+"_scout.webp";
  const crew=fullRoster(b);
  return <GearProvider key={id} id={id} crew={crew} gear={equipment(id)}><div className="realm">
    <Campaign id={id} title={b.theme.title} world={b.theme.world} name={b.name} scene={scene}
      level={stats.level} xp={stats.xp} progress={stats.levelProgress} rank={stats.rank}
      crew={crew}
      counts={[leads.total,leads.deals,countOutbox({businessId:id}),stats.won]} />
    <Treasury bonus={bonusXp(id)} xp={stats.xp} saved={collected(id)}/>
    <WorldTabs id={id} />
    <div className="realm-tools">
      <form action={`/b/${id}/leads`}>
        <input name="q" aria-label="企業検索" placeholder="企業名・業態・ブランドを検索" />
      </form>
      <Link href={`/b/${id}/settings`}>会社・商品設定</Link>
      <form action={autoRunAction}>
        <input type="hidden" name="businessId" value={id}/>
        <button>自動AP開始 ▶</button>
      </form>
    </div>
    <div className="ledger">{children}</div>
  </div></GearProvider>
}
