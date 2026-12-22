import { CopyNote } from "./CopyNote";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { allWorlds } from "@/lib/worlds";
import { salesBoard, phases, lanes } from "@/lib/salesBoard";
import { callWindowFor } from "@/lib/auto/calls";
import { DealForm } from "./DealForm";

export const dynamic="force-dynamic";
const money=(v:number)=>"¥"+v.toLocaleString("ja-JP");
export default async function Deals({searchParams}:{searchParams:Promise<Record<string,string>>}) {
  await requireUser();
  const sp=await searchParams;
  const worlds=allWorlds();
  const biz=worlds.find(b=>b.id===sp.biz)?.id||"";
  const lane=Object.hasOwn(lanes,sp.lane)?sp.lane:"";
  const q=String(sp.q||"").trim().toLowerCase();
  const {rows,sources,actual,pipeline,quoted,losses}=salesBoard(biz||undefined);
  const filtered=rows.filter(x=>(!lane||x.lane===lane)&&(!sp.id||x.l.id===sp.id)&&(!q||[x.l.company,x.l.contactName,x.l.meta.operator,x.l.phone,x.plan?.note,x.plan?.owner].join(" ").toLowerCase().includes(q)));
  const page=Math.max(1,Math.min(Math.ceil(filtered.length/20),parseInt(sp.page)||1));
  function url(key:string,n=1){return "/deals?"+new URLSearchParams({biz,lane:key,q,page:String(n)});}
  const tabs=[["","すべて"],...Object.entries(lanes)];
  return <main className="space-y-5 text-sm text-slate-800">
    <header className="rounded-3xl bg-slate-950 p-6 text-white shadow-xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><p className="text-xs tracking-widest text-amber-200">営業活動　／　{worlds.find(b=>b.id===biz)?.name||"全事業"}</p>
        <h1 className="mt-2 text-2xl font-black">商談ボード</h1></div>
        <nav className="flex flex-wrap gap-4 text-amber-200"><Link href="/prospects">新規開拓</Link><Link href="/calls/session">連続架電</Link><Link href="/appointments">アポ</Link><Link href="/orders">注文台帳</Link></nav>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[["今月の注文金額",money(actual.amount)],["今月の注文",actual.orders+"件"],["進行中の案件金額",money(pipeline)],["見積提出済",quoted+"件"]].map(([label,value])=><div key={label} className="rounded-2xl bg-white/10 p-4"><div className="text-xs text-slate-300">{label}</div><strong className="mt-2 block break-all text-xl text-amber-100">{value}</strong></div>)}
      </div>
      <p className="mt-4 text-xs text-slate-300">注文金額は注文台帳の実績です。案件金額は進行中の登録額の合計です。下の絞り込みは案件一覧に適用されます。</p>
    </header>
    <details className="rounded-2xl bg-white p-5 shadow-sm">
      <summary className="cursor-pointer font-bold">流入元別の商談・受注率　｜　直近30日の新規登録 {sources.reduce((sum,s)=>sum+s.leads,0)}件</summary>
      <p className="mt-3 text-xs text-slate-500">対象は直近30日に登録したリードです。商談化にはアポ・商談中・成約を含みます。受注率は注文台帳に記録のあるリード数を登録数で割った値です。同じリードの複数注文は1件として数えます。</p>
      <div className="mt-4 overflow-x-auto"><table className="w-full whitespace-nowrap text-right">
        <thead className="bg-slate-50"><tr>{["流入元","登録","商談化","受注先","失注","受注率"].map(label=><th key={label} className="p-3">{label}</th>)}</tr></thead>
        <tbody>{sources.map(s=><tr key={s.source} className="border-b">{[s.source,s.leads,s.meetings,s.buyers,s.lost,(100*s.buyers/s.leads).toFixed(1)+"%"].map((v,i)=><td key={i} className="p-3">{v}</td>)}</tr>)}</tbody>
      </table></div>
      <Link className="mt-3 block text-xs font-bold text-brand-700" href="/analytics">営業分析を開く →</Link>
    </details>
    {sp.msg&&<p role="status" className="rounded-xl bg-emerald-50 p-3 font-bold text-emerald-900">{sp.msg}</p>}
    <form className="flex flex-wrap gap-2">
      <select aria-label="事業" name="biz" defaultValue={biz} className="max-w-full rounded-lg border p-2"><option value="">全事業</option>{worlds.map(b=><option key={b.id} value={b.id}>{b.theme.title}</option>)}</select>
      <input type="hidden" name="lane" value={lane}/>
      <input className="min-w-0 flex-1 rounded-lg border p-2" name="q" aria-label="案件検索" placeholder="会社・店名、担当、電話、対応メモ" defaultValue={q}/>
      <button className="rounded-lg bg-slate-900 px-5 py-2 font-bold text-white">検索</button>
      <Link className="p-2" href="/deals">解除</Link>
    </form>
    <nav className="flex flex-wrap gap-2">{tabs.map(([key,label])=><Link key={key} href={url(key)} className={"rounded-full px-4 py-2 text-xs font-bold "+(lane===key?"bg-slate-900 text-white":"bg-white ring-1 ring-slate-200")}>{label}　{key?rows.filter(r=>r.lane===key).length:rows.length}</Link>)}</nav>
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-bold">対応の優先順　{filtered.length}件</h2><span className="text-xs text-slate-500">注文希望・返信 → 期限到来 → 進行中 → 初回準備</span></div>
    {!filtered.length&&<p className="rounded-xl bg-white p-6">対象の案件はありません。<Link href="/prospects" className="text-brand-700">営業先リストを見る →</Link></p>}
    {filtered.slice((page-1)*20,page*20).map(({l,reason,action,plan,product,due,lane:group,appointment,hasDraft})=>{
      const verified=l.meta.verified==="yes";
      const contact=l.contactName ? l.contactName+" 様" : "ご担当者様";
      const topic=product?.hook || "ご提案";
      const message=plan?.phase==="quote"
        ? "先日お送りしたお見積りについて、仕様や導入時期など、確認しておきたい点はございますか。ご検討中の点を一つでもお知らせいただければ、必要な情報をお送りします。"
        : l.stage==="B" ? "先日はお時間をいただきありがとうございました。"+topic+"について、次にご相談できる日時を二つほどお知らせいただけますか。"
        : (product?.hookPitch || "お仕事の状況をお聞かせいただけますか")+"。ご関心がございましたら、まずはご返信で現状をお聞かせください。";
      const text=l.company+"\n"+contact+"\n\n"+(product?.sender||"営業担当")+"です。\n\n"+message;
      const script=l.meta.product==="pos"?"混雑時に、注文を受けてから厨房やレジに伝えるまでの間で、一番手間がかかるのはどこでしょうか？":"現在の運用で、次に見直したいことはございますか？";
      return <article key={l.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><span className={"rounded-md px-2 py-1 text-xs font-bold "+(group==="reply"?"bg-emerald-100 text-emerald-900":group==="due"?"bg-rose-100 text-rose-800":"bg-slate-100")}>{reason}</span> <span className="text-xs text-slate-500">{product?.short}　{plan?.owner}</span>
            <h3 className="mt-3 break-words text-lg font-bold"><Link href={"/leads/"+l.id}>{l.company} ›</Link></h3>
            <p className="mt-1 text-xs text-slate-500">{l.contactName} {l.meta.operator}　{l.meta.address || l.meta.city}　{product?.hook}</p>
          </div>
          <div className="text-right">{!!plan?.amount&&<strong className="text-lg">{money(plan.amount)}</strong>}<p className="text-sm font-bold text-slate-600">{due&&"予定　"+due.replace("T"," ").slice(0,16)}</p></div>
        </div>
        <p className="my-3 whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-3 font-semibold">{action}</p>
        <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-brand-700">
          {group==="reply"&&<Link href="/inbox">返信確認 →</Link>}
          {appointment&&<Link href="/appointments">アポ結果を記録</Link>}
          {l.phone&&<span className="text-slate-600">{verified?<a href={"tel:"+l.phone.replace(/[^+0-9]/g,"")}>{l.phone}</a>:l.phone}　{callWindowFor(l).label}</span>}
          {!verified&&l.status==="new"&&<Link className="text-amber-800" href={"/prospects/"+l.id}>窓口を確認</Link>}
          {hasDraft&&<Link href={"/outbox?biz="+l.businessId+"&s=draft&q="+encodeURIComponent(l.company)}>原稿を確認</Link>}
          <Link href={"/leads/"+l.id}>対応履歴</Link>
        </div>
        <details open={!!sp.id} className="mt-4 border-t pt-3">
          <summary className="cursor-pointer font-bold text-slate-900">提案内容・次回予定・商談結果を記録</summary>
          <p className="mt-3 text-sm leading-6">{plan?.phase==="quote"?"見積の確認　ご検討にあたり、仕様・金額・導入時期のどこに調整が必要でしょうか。次にどなたと、いつ確認するとよろしいですか？":product?.hookPitch}</p>
          {plan?.note&&<p className="mt-2 text-xs">前回の合意　{plan.note}</p>}
          {!product?.draft&&<div className="my-3 grid gap-3 rounded-xl border border-slate-200 p-4 lg:grid-cols-2">
            <div><strong>電話での確認事項</strong><p className="mt-2 leading-6">{plan?.phase==="quote"?"お見積りは届きましたか？　ご判断に必要な追加資料と、社内での確認予定日を教えていただけますか？":script}</p><p className="mt-2 text-xs text-slate-500">相手の課題・判断する方・次の約束を記録します。</p></div>
            <div><strong>メール文案</strong><p className="my-2 whitespace-pre-line break-words leading-6">{text}</p><CopyNote text={text}/></div>
          </div>}
          <DealForm canCall={verified&&!!l.phone} company={l.company} id={l.id} revision={plan?.revision||0} amount={plan?.amount||0} previous={plan?.note||""} biz={biz} lane={lane} options={Object.entries(phases).filter(([k])=>k!=="won"||!product?.draft)}/>
        </details>
      </article>;
    })}
    <nav className="flex justify-between">{page>1?<Link href={url(lane,page-1)}>← 前の20件</Link>:<span/>}{filtered.length>20*page&&<Link href={url(lane,page+1)}>次の20件 →</Link>}</nav>
    <section className="rounded-2xl bg-white p-5"><h2 className="font-bold">今月の失注理由</h2>{losses.length?losses.slice(0,8).map(([reason,n])=><div className="mt-2 flex justify-between gap-4" key={reason}><span>{reason}</span><strong>{n}件</strong></div>):<p className="mt-2 text-slate-500">今月の失注記録はありません。</p>}</section>
  </main>;
}
