"use client";

import {useEffect,useRef,useState,useId} from "react";
import {grades,relics,tiers,unlocked} from "@/lib/relics";
import {syncRewards} from "@/app/reward-actions";

const shapes:Record<string,string>={
  agency:"M32 3 39 24 59 32 39 39 32 61 25 39 5 32 25 24Z M32 16V32H16Z M32 48V32H48Z",
  sports:"M9 5H25L36 24 24 30Z M39 5H55L40 30 30 23Z M32 22a19 19 0 1 0 0 38 19 19 0 1 0 0-38 M32 29l4 8 9 1-7 7 2 8-8-4-8 4 2-8-7-7 9-1Z",
  war:"M8 36Q10 14 32 14T56 36L62 53 43 47 38 57H26L21 47 2 53Z M6 5Q32 38 58 5L48 26 32 37 16 26Z M17 37H47L36 43 32 40 28 43Z",
  oa:"M51 3 61 3 59 15 26 46 19 39Z M8 34 13 29 36 52 31 57Z M5 54 16 43 22 49 11 60Z M27 36 54 9 32 35Z",
  web:"M32 2 38 15 53 17 42 27 45 42 32 35 19 42 22 27 11 17 26 15Z M29 39H35V59L32 62 29 59Z M32 16 38 23 32 30 26 23Z",
  meat:"M32 3a10 10 0 0 0-4 19v4H15v6H28V49Q15 47 13 38L20 39 4 29 3 48 9 43Q13 54 32 61 51 54 55 43L61 48 60 29 44 39 51 38Q49 47 36 49V32H49V26H36V22A10 10 0 0 0 32 3M32 9a4 4 0 1 0 0 8 4 4 0 1 0 0-8",
  food:"M20 5H44V11H20Z M18 14H46Q60 30 46 46H18Q4 30 18 14Z M20 49H44V54H35V61H29V54H20Z M32 19 40 30 32 41 24 30Z",
  agri:"M30 18Q28 2 9 5Q14 20 30 18 M34 18Q36 2 55 5Q50 20 34 18 M32 23C4 8 1 55 26 59L32 57 38 59C63 55 60 8 32 23M17 38Q18 28 26 30L21 40Z",
};
const colors=["#b4dfb2","#ffa974","#d7eeff","#ffd352","#92e9ff","#f7a2ff"];
function Icon({id,tier}:{id:string;tier:number}){
  const uid=useId();
  return <svg viewBox="0 0 72 72" aria-hidden="true">
    <defs><linearGradient id={uid} x2=".4" y2="1"><stop stopColor="white"/><stop offset=".52" stopColor={colors[tier]}/><stop offset="1" stopColor={colors[tier]} stopOpacity=".55"/></linearGradient></defs>
    {tier>=1 && <circle cx="36" cy="36" r="32" fill="none" stroke={colors[tier]} strokeWidth="1.5" strokeDasharray={tier===1?"2 4":"none"}/>}
    {tier>=2 && <path d="M36 1 71 36 36 71 1 36Z" fill="none" stroke={colors[tier]} strokeWidth="1.5"/>}
    {tier>=4 && <g stroke={colors[tier]} fill="none">
      <circle cx="36" cy="36" r="29" strokeDasharray="1 3"/>
      <path d="M16 5 56 5 67 56 16 67 5 16Z" opacity=".45"/>
    </g>}
    {tier===5 && <g fill="#ffea98" stroke="#552340" strokeWidth=".5">
      {[0,90,180,270].map(n=><path key={n} transform={"rotate("+n+" 36 36)"} d="M24 7 22 0 30 5 36 0 42 5 50 0 48 7 36 10Z"/>)}
    </g>}
    <path transform={tier>0?"translate(12 12) scale(.75)":"translate(4 4)"} d={shapes[id]} fillRule="evenodd" fill={"url(#"+uid+")"} stroke={colors[tier]} strokeLinejoin="round"/>
    {tier>2 && <path fill="#ffe59c" d="M9 2l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM62 51l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z"/>}
  </svg>
}
export function Treasury({id,xp,saved}:{id:string;xp:number;saved:number}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [total,setTotal]=useState(saved);
  const [selected,equip]=useState(-1);
  const [fresh,announce]=useState(false);
  const [failed,fail]=useState(false);
  const [retry,again]=useState(0);
  const key="mb-relic-"+id;
  const count=Math.max(saved,total,unlocked(xp));
  const active=selected>=0 && selected<count?selected:count-1;
  const target=tiers[count];
  const prize=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=prize.current;
    if(!node || !fresh || dialog.current?.open) return;
    node.showModal();
    const timer=setTimeout(()=>node.close(),5500);
    return ()=>{clearTimeout(timer);node.close()};
  },[fresh,total]);
  useEffect(()=>{
    try {
      const stored=Number(localStorage.getItem(key)??-1);
      if(Number.isInteger(stored)) equip(stored);
    } catch {}
    if(unlocked(xp)<=saved) return;
    let live=true;
    syncRewards(id).then(n=>{if(live){setTotal(n);announce(n>saved);fail(false);}}).catch(()=>{if(live)fail(true)});
    return ()=>{live=false};
  },[id,xp,saved,key,retry]);
  const names=relics[id];
  if(!names) return null;
  return <>
    <button type="button" aria-haspopup="dialog" className="relic-strip" data-fresh={fresh} onClick={()=>{dialog.current?.showModal();announce(false)}}>
      <Icon id={id} tier={fresh?count-1:Math.max(0,active)}/>
      <span aria-live="polite"><small>{fresh?"アイテム獲得！":active<0?"最初の宝物":"装備中"}</small>
        <b>{names[fresh?count-1:Math.max(0,active)]}</b></span>
      <span className="loot-meter"><small>{target?names[count]+" まで あと "+Math.max(0,target-xp)+" XP":"全アイテム獲得！"}</small>
        <i><span style={{width:(target?Math.min(100,xp/target*100):100)+"%"}}/></i></span>
      <strong>宝物庫　{count}/{tiers.length} ›</strong>
    </button>
    <dialog className="reward-show" ref={prize} aria-label="アイテム獲得" onClick={e=>{if(e.target===e.currentTarget)prize.current?.close()}}>
      {count>0 && <>
        <div className="prize-light" aria-hidden="true"/>
        <div className="prize-copy">
          <small>✦　{grades[count-1]}　✦</small>
          <h2>アイテム獲得！</h2>
          <Icon id={id} tier={count-1}/>
          <strong>{names[count-1]}</strong>
          <p>{tiers[count-1].toLocaleString()} XP 達成　 /　宝物庫 {count} of {tiers.length}</p>
          <button onClick={()=>{prize.current?.close();dialog.current?.showModal();announce(false)}}>宝物庫を開く　›</button>
          <button onClick={()=>prize.current?.close()}>閉じる　×</button>
        </div>
      </>}
    </dialog>
    {failed && <button onClick={()=>again(r=>r+1)}>獲得記録を保存できませんでした。再試行</button>}
    <dialog className="vault" ref={dialog} aria-label="宝物庫">
      <button className="vault-close" autoFocus onClick={()=>dialog.current?.close()}>閉じる ×</button>
      <div className="overline">TREASURY　/　{xp} XP</div><h2>宝物庫　{count} / {tiers.length}</h2>
      <p>リード 1件で 3 XP、配信原稿 1件で 1 XP、送信済みならさらに 5 XP、受注 1件で 50 XP。</p>
      <div className="inventory">{names.map((name,i)=><button key={name} disabled={i>=count} aria-pressed={i===active}
        onClick={()=>{equip(i);try{localStorage.setItem(key,String(i))}catch{}}}>
        <small>{grades[i]}　{tiers[i]} XP</small><Icon id={id} tier={i}/><b>{name}</b>
        <small>{i>=count?"あと "+(tiers[i]-xp)+" XP":active===i?"◆ 装備中":"装備する"}</small>
      </button>)}</div>
      <p>獲得アイテムはワールドで共有。装備はこのブラウザの見た目に反映されます。</p>
    </dialog>
  </>
}
