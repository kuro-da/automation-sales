import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getLead, setLeadMeta, listOutbox, logActivity } from "@/lib/crm";
import { getDb } from "@/lib/db";
import { products } from "@/lib/directSales";
import { isPublicHttpUrl } from "@/lib/auto/web";

export default async function Contact({ params, searchParams }: {params: Promise<{id:string}>; searchParams: Promise<{error?:string}>}) {
  await requireUser();
  const { id } = await params;
  const l = getLead(id);
  if (!l) notFound();
  const back = "/prospects?biz=" + l.businessId;
  async function save(data: FormData) {
    "use server";
    await requireUser();
    const current = getLead(id);
    if (!current || current.unsubscribed || current.status !== "new") notFound();
    const field = (name:string) => String(data.get(name) || "").trim();
    const email = field("email");
    const website = field("website");
    const product = field("product");
    const fail = (error:string):never => redirect("/prospects/"+id+"?error="+encodeURIComponent(error));
    if (website && !isPublicHttpUrl(website)) return fail("公開されている公式サイトのURLを入力してください。");
    if (email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return fail("連絡先メールを1件入力してください。");
    if (listOutbox({ leadId:id }).some(i=>i.status==="approved" || i.status==="sent")) return fail("承認済みまたは送信済みの履歴があるため、変更できません。");
    if (email && getDb().prepare("SELECT 1 FROM leads WHERE id<>? AND lower(trim(email))=lower(?) AND (unsubscribed=1 OR business_id=?)").get(id,email,current.businessId)) return fail("同じメールが登録済み、または配信停止中です。");
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE leads SET email=? WHERE id=?").run(email,id);
      setLeadMeta(id, { website, verified:field("verified")==="yes" && website ? "yes":"no",
        ...(current.businessId==="oa" && (!product || products.some(p=>p[0]===product)) ? {product} : {}) });
      logActivity(id,"新規開拓リストで窓口・提案情報を更新");
      db.exec("COMMIT");
    } catch(e) {
      db.exec("ROLLBACK");
      throw e;
    }
    redirect(back);
  }
  return <form action={save} className="mx-auto max-w-xl space-y-5 rounded-2xl bg-white p-6 shadow-sm">
    <Link href={back} className="text-sm text-brand-700">← 候補一覧</Link>
    <h1 className="text-xl font-bold">{l.company}</h1><p>{l.meta.operator} {l.meta.address}</p>
    <p className="text-sm">{l.notes}</p>
    {(await searchParams).error && <p className="text-red-700">{(await searchParams).error}</p>}
    <label className="block">公式サイト・連絡先の掲載ページ<input className="block w-full rounded-lg border p-3" name="website" type="url" defaultValue={String(l.meta.website || "")}/></label>
    <label className="block">連絡先メール<input className="block w-full rounded-lg border p-3" name="email" type="email" defaultValue={l.email}/></label>
    {l.businessId==="oa" && <label className="block">提案商材<select name="product" className="block w-full rounded-lg border p-3" defaultValue={String(l.meta.product || "")}><option value="">法人直販全般</option>{products.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
    <label className="block"><input name="verified" type="checkbox" value="yes"/> 公式サイトで店舗と窓口を確認しました</label>
    <p className="text-xs text-slate-600">確認未選択の場合は要確認に戻ります。既に保存した原稿は変更されません。送信前に配信キューで見直してください。</p>
    <button className="rounded-lg bg-slate-900 p-3 font-bold text-white">保存して一覧へ</button>
  </form>;
}
