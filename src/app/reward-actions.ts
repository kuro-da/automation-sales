"use server";

import { requireUser } from "@/lib/auth";
import { getBusiness } from "@/lib/businesses";
import { getWorldStats } from "@/lib/crm";
import { recordRewards } from "@/lib/rewardStore";

import {revalidatePath} from "next/cache";
import {changeEquipment} from "@/lib/equipment";
import type {Loadout} from "@/lib/relics";

export async function syncRewards(id:string) {
  await requireUser();
  if(typeof id!=="string" || !getBusiness(id)) throw new Error("ワールドが見つかりません");
  return recordRewards(id,getWorldStats(id).xp);
}

export async function applyGear(id:string,member:string,tier:number,expected:Loadout){
  await requireUser();
  try {
    const gear=changeEquipment(id,member,tier,expected);
    revalidatePath("/b/"+id,"layout");
    return {gear,error:""};
  } catch(e) {
    return {gear:null,error:e instanceof Error && !/SQLITE|database|constraint/i.test(e.message)?e.message:"装備の変更に失敗しました"};
  }
}
