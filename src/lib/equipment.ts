import {getBusiness} from "./businesses";
import {getDb} from "./db";
import {getWorldStats} from "./crm";
import {equipment,recordRewards} from "./rewardStore";
import {tiers,type Loadout} from "./relics";
import {fullRoster} from "./team";

export function changeEquipment(id:string,member:string,tier:number,expected:Loadout) {
  const b=typeof id==="string" && getBusiness(id);
  if(!b || !Number.isInteger(tier) || tier < -1 || tier>=tiers.length) throw Error("装備情報が不正です");
  const db=getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const crew=fullRoster(b);
    if(!crew.some(c=>c.key===member)) throw Error("このワールドにいない仲間です");
    const current=equipment(id);
    if(!expected || Object.keys(current).length!==Object.keys(expected).length ||
      Object.entries(current).some(([k,v])=>expected[k]!==v)) throw Error("別の端末で装備が変更されました。画面を更新してください");
    if(tier>=recordRewards(id,getWorldStats(id).xp)) throw Error("まだ獲得していないアイテムです");
    db.prepare("DELETE FROM world_gear WHERE business_id=? AND (member=? OR tier=?)").run(id,member,tier);
    if(tier>=0) db.prepare("INSERT INTO world_gear (business_id,member,tier) VALUES (?,?,?)").run(id,member,tier);
    const result=equipment(id);
    db.exec("COMMIT");
    return result;
  } catch(e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
