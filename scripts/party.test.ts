import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { partyBackdrop } from "../src/lib/partyArt";

import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sales-party-"));
process.env.DATABASE_PATH = join(dir, "party.db");
const { getDb } = await import("../src/lib/db");
process.on("exit", () => {
  getDb().close();
  rmSync(dir, { recursive: true, force: true });
});
const { allWorlds } = await import("../src/lib/worlds");
const { rosterOf } = await import("../src/lib/team");
const { saveCharacter } = await import("../src/lib/crm");
const worlds = allWorlds();
assert.equal(worlds.length, 8);
const agri = worlds.find(w => w.id === "agri")!;
assert.equal(agri.theme.title, "アグリの冒険");
for (const crop of ["キウイ", "シャインマスカット", "サンシャインレッド", "米", "トウモロコシ"]) {
  assert.ok(agri.offering.includes(crop));
}
for (const file of ["public/agri_map.webp", "public/party/agri_poster.webp"]) {
  await sharp(file).metadata();
}
const images = new Set<string>();
for (const world of worlds) {
  const team = rosterOf(world);
  assert.equal(team.length, 6);
  const background = partyBackdrop(world.id);
  if (background) await sharp("public" + background).metadata();
  for (const member of team) {
    await sharp("public" + member.portrait).metadata();
    images.add(member.portrait);
  }
}
assert.equal(images.size, 48);
const war = worlds.find(w => w.id === "war")!;
const analyst = () => rosterOf(war).find(m => m.role === "テスト担当" || m.key === "analyzer")!;
assert.equal(analyst().portrait, "/party/war_analyzer.webp");
const input = {
  name: "テスト", role: "テスト担当", replaces: "analyzer", rarity: "SR" as const,
  tagline: "", move: "", stage: "", task: "", skills: [],
};
const id = saveCharacter("war", input);
assert.equal(analyst().name, input.name);
assert.equal(analyst().portrait, "/party/war_analyzer.webp");
saveCharacter("war", { ...input, image: { data: readFileSync("public/party/war_scout.webp"), mime: "image/webp" } }, id);
assert.ok(analyst().portrait.startsWith("/api/characters/" + id + "/image"));
assert.equal(partyBackdrop("war", "v1"), "/api/world-art/war?v=v1");
console.log("8 teams, 48 portraits and custom overrides OK");
