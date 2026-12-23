import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tiers, relics, unlocked } from "../src/lib/relics";
import { BUSINESSES } from "../src/lib/businesses";

const dir = mkdtempSync(join(tmpdir(),"sales-relics-"));
process.env.DATABASE_PATH=join(dir,"test.db");
const {getDb}=await import("../src/lib/db");
const {collected,recordRewards}=await import("../src/lib/rewardStore");
try {
  assert.equal(new Set(Object.values(relics).flat()).size,48);
  assert.equal(unlocked(0),0);
  for(const {id} of BUSINESSES) {
    assert.equal(collected(id),0);
    assert.equal(relics[id].length,tiers.length);
    tiers.forEach((threshold,i)=>{
      assert.equal(recordRewards(id,threshold-1),i);
      assert.equal(recordRewards(id,threshold),i+1);
      assert.equal(recordRewards(id,threshold),i+1);
      assert.equal(recordRewards(id,0),i+1);
    });
  }
  assert.equal(recordRewards("demo",800),5);
  console.log("8 worlds, 48 rewards: thresholds, catch-up, isolation, retention OK");
} finally {
  getDb().close();
  rmSync(dir,{recursive:true,force:true});
}
