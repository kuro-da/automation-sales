"use server";

import { requireUser } from "@/lib/auth";
import { getBusiness } from "@/lib/businesses";
import { getWorldStats } from "@/lib/crm";
import { recordRewards } from "@/lib/rewardStore";

export async function syncRewards(id:string) {
  await requireUser();
  if(typeof id!=="string" || !getBusiness(id)) throw new Error("ワールドが見つかりません");
  return recordRewards(id,getWorldStats(id).xp);
}
