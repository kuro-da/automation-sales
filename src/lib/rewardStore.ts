import { getDb } from "./db";
import { unlocked } from "./relics";

export function collected(id:string) {
  const row=getDb().prepare("SELECT earned FROM world_relics WHERE business_id=?").get(id);
  return Number(row?.earned??0);
}

export function recordRewards(id:string,xp:number) {
  const earned=unlocked(xp);
  if(earned) getDb().prepare(`
    INSERT INTO world_relics (business_id,earned) VALUES (?,?)
    ON CONFLICT(business_id) DO UPDATE SET earned=excluded.earned
    WHERE excluded.earned > world_relics.earned
  `).run(id,earned);
  return collected(id);
}
