"use client";
import { useActionState, useState } from "react";
import { updateDeal } from "./action";

const field="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900";
export function DealForm({id,biz,lane,revision,amount,options,previous,company,canCall}:{
 canCall:boolean;id:string;biz:string;lane:string;revision:number;amount:number;options:[string,string][];previous:string;company:string;
}) {
 const [phase,setPhase]=useState("follow");
 const [error,save,pending]=useActionState(updateDeal,"");
 const close=phase==="won"||phase==="lost";
 return <form action={save} className="mt-4 grid gap-3 rounded-xl bg-slate-50 p-4 text-xs font-medium sm:grid-cols-3">
   <input type="hidden" name="id" value={id}/><input type="hidden" name="revision" value={revision}/>
   <input type="hidden" name="biz" value={biz}/><input type="hidden" name="lane" value={lane}/>
   <label>今回の結果<select name="phase" className={field} value={phase} onChange={e=>setPhase(e.target.value)}>{options.map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   {phase!=="lost"&&<label>{phase==="won"?"受注金額":"案件金額"}（円）<input type="number" min={phase==="won"||phase==="quote"?1:0} required={phase==="won"||phase==="quote"} name="amount" className={field} defaultValue={amount||""}/></label>}
   {!close&&<label>{phase==="appointment"?"確定した面談日時":"次回対応日時"}（日本時間）<input className={field} name="due" type="datetime-local" required={phase==="appointment"}/></label>}
   {!close&&phase!=="appointment"&&<p className="text-slate-500 sm:col-span-3">日時を省略すると{phase==="quote"?"3日後":"翌日"}の10時に設定します。土日は翌月曜に繰り越します。外部送信はありません。</p>}
   <label className="sm:col-span-3">{phase==="lost"?"失注理由":phase==="won"?"注文内容":"合意内容・次に確認すること"}<textarea key={phase} required name="note" maxLength={600} className={field} placeholder={phase==="lost"?"価格・時期・競合など":previous||"例　店長に繁忙時間の注文方法を伺い、機器構成を提案する"}/></label>
   {canCall&&!close&&phase!=="appointment"&&<label className="sm:col-span-3"><input type="checkbox" name="callback"/> 次回予定を再架電リストにも登録する（自動発信なし）</label>}
   {close&&<label key={phase} className="rounded-lg bg-amber-50 p-3 text-amber-950 sm:col-span-3"><input type="checkbox" name="confirm" required/> {company}の{phase==="won"?"注文を新規登録して成約にし、自動配信を停止します。既に注文を登録した場合は使用しないでください。":"失注を確定し、別商材の提案対象に移します。連絡拒否の場合はリード詳細から配信停止にしてください。"}</label>}
   {error&&<p role="alert" className="text-red-700 sm:col-span-3">{error}</p>}
   <button disabled={pending} className="rounded-lg bg-slate-900 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{pending?"登録中…":close?"結果を確定する":"記録して次へ"}</button>
 </form>;
}
