import type {DatabaseSync} from "node:sqlite";
import {effects} from "./relics";

// 同じ案件の同じ成果は一度だけ。発生時の装備と加点を保存し、後から再計算しない。
export function installGear(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_gear (
      business_id TEXT NOT NULL, member TEXT NOT NULL, tier INTEGER NOT NULL,
      PRIMARY KEY(business_id,member), UNIQUE(business_id,tier)
    );
    CREATE TABLE IF NOT EXISTS gear_points (
      business_id TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL,
      points INTEGER NOT NULL, PRIMARY KEY(business_id,kind,source)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS unequip_deleted AFTER DELETE ON characters BEGIN
      DELETE FROM world_gear WHERE business_id=OLD.business_id AND member=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS unequip_replaced AFTER INSERT ON characters WHEN NEW.replaces<>'' BEGIN
      DELETE FROM world_gear WHERE business_id=NEW.business_id AND member=NEW.replaces;
    END;
    CREATE TRIGGER IF NOT EXISTS unequip_changed AFTER UPDATE OF replaces ON characters WHEN NEW.replaces<>OLD.replaces BEGIN
      DELETE FROM world_gear WHERE business_id=NEW.business_id AND member=NEW.replaces;
    END;
  `);
  for(const kind of ["lead","draft","sent","won"] as const) {
    const table=kind==="lead"||kind==="won" ? "leads" : "outbox";
    const world=table==="leads"?"NEW.business_id":"(SELECT business_id FROM leads WHERE id=NEW.lead_id)";
    const rows=effects.map((e,tier)=>e.event===kind?"WHEN "+tier+" THEN "+e.xp:"").join(" ");
    const status=kind==="sent"||kind==="won";
    // A status reversal also closes an older, unbonused event, even if it predates equipment.
    for(const op of status?["INSERT","UPDATE OF status"]:["INSERT"]) {
      const update=op!=="INSERT";
      const when=!status?"EXISTS(SELECT 1 FROM world_gear)":update?
        `OLD.status<>NEW.status AND (NEW.status='${kind}' OR OLD.status='${kind}')`:`NEW.status='${kind}'`;
      const amount=`COALESCE(SUM(CASE tier ${rows} ELSE 0 END),0)`;
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS gear_${kind}_${update?"change":"add"} AFTER ${op} ON ${table}
        WHEN ${when} BEGIN
          INSERT INTO gear_points(business_id,kind,source,points)
          SELECT ${world},'${kind}',NEW.id,${update?`CASE WHEN OLD.status='${kind}' THEN 0 ELSE ${amount} END`:amount}
          FROM world_gear WHERE business_id=${world}
          HAVING ${world} IS NOT NULL ${status?"":"AND "+amount+">0"}
          ON CONFLICT(business_id,kind,source) DO NOTHING;
        END;
      `);
    }
  }
}
