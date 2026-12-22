"use client";
import { useState } from "react";

export function AdLink({ food }: { food:boolean }) {
  const [source,setSource]=useState("instagram");
  const [campaign,setCampaign]=useState("");
  const url=new URL(food?"https://yakiniku-senyo.media-b.com/reserve/":"https://tokoton871.shop-pro.jp/");
  url.searchParams.set("utm_source",source.trim());
  url.searchParams.set("utm_medium","paid");
  url.searchParams.set("utm_campaign",campaign.trim());
  return <div className="space-y-3 text-sm">
    <h2 className="font-bold">広告のリンクを作る</h2>
    <div className="flex flex-wrap gap-3">
      <label>媒体<input className="ml-2 rounded border p-2" value={source} onChange={e=>setSource(e.target.value)}/></label>
      <label>キャンペーン<input className="ml-2 rounded border p-2" placeholder="例　winter_01" value={campaign} onChange={e=>setCampaign(e.target.value)}/></label>
    </div>
    <textarea readOnly aria-label="広告用URL" className="w-full rounded-lg bg-slate-100 p-3 font-mono text-xs" onFocus={e=>e.target.select()} value={source.trim() && campaign.trim() ? url.toString() : url.origin + url.pathname}/>
    <p className="text-xs text-slate-600">媒体名とキャンペーン名を入力し、発行したURLを広告のリンク先に設定します。{food?"予約時に広告情報を保存する設定が別途必要です。電話予約や自己申告のInstagramだけでは広告経由と判定できません。":"購入時に注文IDと広告情報を結び付けて記録する設定が別途必要です。"} この画面は外部サイトと未接続です。</p>
  </div>;
}
