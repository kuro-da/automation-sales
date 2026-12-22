"use server";
import { requireUser } from "@/lib/auth";
import { savePlan, SalesError } from "@/lib/salesBoard";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

export async function updateDeal(_state:string, form:FormData):Promise<string> {
  const user=await requireUser();
  const str=(k:string)=>String(form.get(k)??"").trim();
  let due="";
  try {
    due=savePlan({id:str("id"),revision:Number(str("revision")),phase:str("phase"),amount:str("amount"),
      due:str("due"),note:str("note"),owner:user.username,confirm:str("confirm")==="on",callback:str("callback")==="on"});
  } catch(e) {
    if(e instanceof SalesError) return e.message;
    throw e;
  }
  revalidatePath("/","layout");
  const q=new URLSearchParams({biz:str("biz"),lane:str("lane"),msg:due?"次回対応を登録しました　"+due.replace("T"," "):"結果を記録しました"});
  redirect("/deals?"+q);
}
