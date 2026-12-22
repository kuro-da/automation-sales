import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { adRows, brands, columns, isDay, ratios, summarize, todayJst, type Metrics } from "@/lib/adResults";
import { AdLink } from "./AdLink";
import { saveAd } from "./actions";

export const dynamic="force-dynamic";
const panel="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
const field="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2";
const btn="rounded-lg bg-slate-900 px-4 py-2 font-bold text-white";
const num=(x:number|null,suffix="")=>x==null?"—":x.toLocaleString("ja-JP",{maximumFractionDigits:1})+suffix;

export default async function Ads({searchParams}:{searchParams:Promise<Record<string,string>>}) {
  await requireUser();
  const q=await searchParams;
  const brand=q.brand==="food"?"food":"meat";
  const food=brand==="food";
  const name=brands[brand];
  const kind=food?"予約":"注文";
  const unit=food?"人":"点";
  const today=todayJst();
  const start=isDay(q.start)?q.start:today.slice(0,7)+"-01";
  const end=isDay(q.end)?q.end:today;
  const rows=adRows(brand,start,end);
  const {groups,total,unmatched}=summarize(rows);
  function values(m:Metrics) {
    const r=ratios(m);
    return [m.hasSpend?num(m.cost,"円"):"—",num(m.count,"件"),num(m.units,unit),...(food?[]:[num(m.revenue,"円"),num(r.roas,"%")]),num(r.perOrder,"円"),num(r.perUnit,"円")];
  }
  const labels=["広告費",kind+"件数",food?"予約人数":"販売点数",...(food?[]:["売上","ROAS"]),"1件あたり","1"+unit+"あたり"];
  const metrics=values(total);
  const hidden=<><input type="hidden" name="brand" value={brand}/><input type="hidden" name="start" value={start}/><input type="hidden" name="end" value={end}/></>;
  const template="data:text/csv;charset=utf-8,"+encodeURIComponent("\uFEFF"+columns.join(",")+"\r\n");
  return <main className="space-y-5 text-sm text-slate-800">
    <div className="rounded-3xl bg-slate-950 p-6 text-white">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">広告効果　{food?"肉処 千与":"とことん871"}</h1>
        <nav className="flex gap-2">{(["meat","food"] as const).map(b=><Link key={b} className={"rounded-full px-4 py-2 font-bold "+(brand===b?"bg-amber-200 text-slate-900":"bg-white/10")} href={"/ads?brand="+b+"&start="+start+"&end="+end}>{brands[b]}・{b==="food"?"予約":"EC"}</Link>)}</nav>
      </div>
      <form className="mt-5 flex flex-wrap items-center gap-3">
        <input type="hidden" name="brand" value={brand}/>
        <input type="date" aria-label="開始日" className="rounded-lg p-2 text-slate-900" name="start" defaultValue={start}/>〜
        <input type="date" aria-label="終了日" className="rounded-lg p-2 text-slate-900" name="end" defaultValue={end}/>
        <button className="rounded-lg bg-white/15 px-4 py-2">期間を反映</button>
      </form>
      {start>end && <p role="alert">開始日を終了日以前にしてください。</p>}
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {labels.map((s,i)=><div className="rounded-xl bg-white/10 p-4" key={s}><div className="text-xs text-slate-300">{s}</div><strong className="mt-1 block text-2xl text-amber-100">{metrics[i]}</strong></div>)}
      </div>
      <p className="mt-4 text-xs leading-6 text-slate-300">{kind}受付日と広告費の発生日で集計。期間内に媒体・キャンペーン名が一致する広告費がある成果だけを上に表示します。取消は除外。{food?"人数は予約時の合計です。":"ROASは売上÷広告費×100。利益率とは異なります。"}</p>
    </div>
    {(q.msg||q.error)&&<p role="status" className={q.error?"rounded-xl bg-red-50 p-3":"rounded-xl bg-emerald-50 p-3"}>{q.error||q.msg}</p>}
    <section className={panel}>
      <h2 className="text-lg font-bold">媒体・キャンペーン別</h2>
      <p className="my-3 text-slate-600">広告費との照合待ち　{unmatched.count}件・{unmatched.units}{unit}　／　取消 {total.cancelled+unmatched.cancelled}件</p>
      <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-right">
        <thead className="bg-slate-100"><tr>{["媒体","キャンペーン",...labels].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead>
        <tbody>{groups.map((r,i)=><tr key={i} className="border-b">{[r.source,r.campaign,...values(r)].map((x,j)=><td className="p-3" key={j}>{x}</td>)}</tr>)}</tbody>
      </table></div>
      {!rows.length && <p className="py-6 text-center text-slate-500">この期間の登録はありません。広告費と{kind}実績を下で入力してください。</p>}
    </section>
    <section className={panel}>
      <h2 className="text-lg font-bold">広告費・{kind}実績を登録</h2>
      <p className="my-3 text-xs leading-6">広告費は日付・媒体・キャンペーンごとの合計を入力。同じキーの再入力は上書きです。{kind}は1件につき1行で、同じIDを使うと更新できます。取消も元のIDを使います。流入元を特定できない場合は「不明」と入力します。</p>
      <form action={saveAd} key={brand} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {hidden}
        <label>種別<select className={field} name="kind"><option>広告費</option><option>{kind}</option><option>取消</option></select></label>
        <label>日付<input className={field} required name="day" type="date" defaultValue={today}/></label>
        <label>媒体<input className={field} required name="source" placeholder="instagram"/></label>
        <label>キャンペーン<input className={field} required name="campaign" placeholder="winter_01"/></label>
        <label>{kind}ID<input className={field} name="ref" placeholder="広告費は空欄"/></label>
        <label>{food?"予約人数":"販売点数"}<input className={field} name="units" type="number" min="0" placeholder="広告費・取消は空欄"/></label>
        <label>{food?"広告費":"広告費または売上"}（円）<input className={field} type="number" min="0" name="yen" placeholder={food?"予約・取消は空欄":"取消は空欄"}/></label>
        <button className={btn}>保存して再集計</button>
      </form>
      <details open className="mt-5 border-t pt-4"><summary className="cursor-pointer font-bold">CSV・Excelで一括登録</summary>
        <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-6">{food?"千与のフォーム用CSVは「予約ID」「受付日」「mens-adult」「mens-young」「womens-adult」「womens-young」を指定。人数4欄を合計します。確定予約だけを取り込んでください。":"カラーミーショップの受注一括データ（sales_all.csv）は項目名付きで出力し、有効な受注の全商品明細を取り込んでください。売上IDごとに販売個数と商品小計を合算します。送料や注文全体への値引きは差し引きません。"} utm_source・utm_campaign の2列を追加すると広告費と照合します。ない場合は「不明」で登録。広告費は別途入力します。</p>
        <p className="my-3 text-xs leading-6">ブランドは「{name}」、日付は YYYY-MM-DD、種別は「広告費」「{kind}」「取消」。数量人数は{food?"予約人数（大人と子どもの合計）":"注文ごとの合計販売点数"}。800KB以内。氏名・住所は不要です。<a className="text-brand-700 underline" download="ad-results.csv" href={template}>CSVひな形</a></p>
        <form action={saveAd} className="flex flex-wrap gap-2">{hidden}<input name="file" type="file" accept=".csv,.tsv,.xlsx" required/><button className={btn}>一括登録</button></form>
      </details>
    </section>
    <section className={panel}><AdLink key={brand} food={food}/></section>
    <details className={panel}><summary className="cursor-pointer font-bold">期間内の登録明細（{rows.length}行）</summary>
      {rows.map((r,i)=><p key={i} className="border-b py-2">{r.day}　{r.source} / {r.campaign}　{r.kind}　{r.ref}　{r.units}{unit}　{num(r.yen,"円")}</p>)}
    </details>
  </main>;
}
