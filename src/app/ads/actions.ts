"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { brands, readAdsFile, saveResults, DataError } from "@/lib/adResults";
import { ImportError } from "@/lib/auto/importer";

export async function saveAd(data:FormData) {
  await requireUser();
  const value=(key:string)=>String(data.get(key) || "").trim();
  const brand=value("brand");
  if(brand!=="meat" && brand!=="food") redirect("/ads");
  const q=new URLSearchParams({brand,start:value("start"),end:value("end")});
  try {
    const file=data.get("file");
    const rows=file instanceof File ? await readAdsFile(file) :
      [[brands[brand],value("day"),value("source"),value("campaign"),value("kind"),value("ref"),value("units"),value("yen")]];
    const result=saveResults(rows,brand);
    q.set("msg","新規 "+result.added+"件、更新 "+result.updated+"件。集計対象は指定期間内の明細です。");
    revalidatePath("/ads");
  } catch(e) {
    q.set("error",e instanceof DataError || e instanceof ImportError ? e.message : "登録できませんでした。ファイル形式と入力内容を確認してください。");
  }
  redirect("/ads?"+q);
}
