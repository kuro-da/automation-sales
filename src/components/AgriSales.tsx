"use client";
import { useState } from "react";
import { loadMusubi } from "@/app/musubi";
import { campaigns, shop, type Product } from "@/lib/agri";

export function AgriSales() {
  const [products,setProducts] = useState<Product[]>([]);
  const [index,setIndex] = useState(0);
  const [message,setMessage] = useState("");
  const [name,setName] = useState("");
  async function sync() {
    setMessage("商品を取得中…");
    const items = await loadMusubi();
    setProducts(items);
    setIndex(0);
    setName(items[0]?.name ?? "");
    setMessage(items.length ? items.length+"件を取得" : "商品を取得できませんでした。むすびの掲載状況と接続をご確認ください。");
  }
  const product = products[index];
  const drafts = product && name.trim() ? campaigns({...product,name:name.trim()}) : [];
  return <section className="space-y-3 rounded-2xl border border-amber-300 bg-slate-950 p-5 text-white">
    <h2 className="font-serif text-xl font-bold text-amber-200">販路開拓とむすびの販促</h2>
    <p className="text-sm">営業リストの業種から飲食店・スーパー・その他販売先を判別し、卸の提案内容を切り替えます。</p>
    <button type="button" disabled={message==="商品を取得中…"} onClick={sync} className="rounded-lg bg-amber-200 px-4 py-2 font-bold text-slate-950">むすびから商品を取得</button>
    <span role="status" className="ml-3 text-sm">{message}</span>
    {product && <>
      <select aria-label="掲載商品" className="w-full rounded bg-white p-2 text-slate-950" value={index} onChange={e=>{
        const n = Number(e.target.value);
        setIndex(n);
        setName(products[n].name);
      }}>{products.map((p,i)=><option key={p.id} value={i}>{p.name}</option>)}</select>
      <label className="block">販促用の商品名<input className="block w-full rounded bg-white p-2 text-slate-950" value={name} onChange={e=>setName(e.target.value)}/></label>
      <p className="text-sm"><a className="text-amber-200 underline" href={shop+"?pid="+product.id} target="_blank" rel="noreferrer">商品ページ</a>で販売状況を確認してください。個人向けの配信先は同意済みの方に限ります。ここでは下書きのみ作成します。</p>
      {drafts.map(d=><details key={d.label} className="border-t border-slate-600 pt-2">
        <summary className="cursor-pointer">{d.label}</summary>
        <p className="my-3 whitespace-pre-wrap break-all text-sm">{d.text}</p>
      </details>)}
      {!!drafts.length && <a className="inline-block rounded border border-amber-200 px-4 py-2" download={"agri-"+product.id+".txt"} href={"data:text/plain;charset=utf-8,"+encodeURIComponent(drafts.map(d=>"■ "+d.label+"\n"+d.text).join("\n\n"))}>6種類の下書きを保存</a>}
    </>}
  </section>;
}
