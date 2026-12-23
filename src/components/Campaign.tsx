"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";

import {Insignia} from "./Treasury";
type Hero = { key:string; portrait:string; name:string; role:string };
type Props = {
  id:string; title:string; world:string; name:string; scene:string;
  level:number; rank:string; xp:number; progress:number;
  crew:Hero[]; counts:number[];
};
const chapters: Record<string,string[]> = {
  agency:["城壁を越えて","同盟の交渉","親書を届ける","同盟の誓い"],
  sports:["選手を探す","攻撃を組み立てる","ラストパス","ゴールを決める"],
  war:["領地の偵察","軍議を開く","密書をしたためる","城を落とす"],
  oa:["街道を巡る","縁を結ぶ","書状を認める","契りを交わす"],
  web:["星を集める","星座を結ぶ","魔法を編む","宮殿を灯す"],
  meat:["新航路を探す","港で交渉する","海図を描く","宝箱を開く"],
  food:["店先を巡る","縁を深める","招待状を書く","のれんを掲げる"],
  agri:["種をまく","芽を育てる","花を咲かせる","実りを収穫する"],
};
const rooms:Record<string,[string,number,string]> = {
  leads:["探索手帳",0,"企業名や業種から候補を絞り、次に声をかける相手を選ぼう。"],
  tasks:["依頼掲示板",4,"承認待ちや止まっている案件を確認し、ひとつずつ片付けよう。"],
  reports:["戦績の記録",1,"数字の変化を読み、次に力を入れる活動を決めよう。"],
  characters:["仲間の編成",2,"仲間の得意技を見て、担当や新しいメンバーを決めよう。"],
  settings:["拠点の整備",5,"会社と商品の情報を整えて、提案の準備をしよう。"],
};
export function Campaign(p:Props) {
  const path = usePathname();
  // Next may scroll to the nested page below this shared layout on entry.
  useEffect(()=>{
    if (window.location.hash || path!=="/b/"+p.id) return;
    const frame=requestAnimationFrame(()=>window.scrollTo({top:0,behavior:"instant"}));
    return ()=>cancelAnimationFrame(frame);
  },[path,p.id]);
  const room = rooms[path.split("/")[3]];
  const stages = [
    ["リード",50,0,"新規開拓へ","/prospects","候補企業を探し、見込みのある相手をリードに登録しよう。"],
    ["商談化",10,2,"リードを選ぶ","/leads","興味を示した企業を選んで、商談の状況を記録しよう。"],
    ["配信原稿",5,3,"リードを開く","/leads","届けたい相手の詳細を開き、提案の下書きを準備しよう。"],
    ["受注",3,4,"商談ボードへ","/deals","見積の次の一手を決めて、成約した案件の受注を記録しよう。"],
  ] as const;
  const clear=stages.map((s,i)=>p.counts[i]>=s[1]);
  const next=clear.indexOf(false);
  const [chosen,select]=useState<number|null>(null);
  const i=chosen??(next<0?3:next);
  const [label,goal,member,action,href,hint]=stages[i];
  const npc=p.crew[room?.[1]??member];
  const focus=room?.[0]??(next<0 && chosen===null?"全目標を達成！":chapters[p.id]?.[i]??label);
  const lead=room?.[1]??member;
  const sidekicks=(p.id==="meat"?[3,2,1,5,0,4]:[2,3,0,1,5,4]).filter(n=>n!==lead);
  return <section className="campaign" data-compact={!!room} style={{"--scene":'url("'+p.scene+'")'} as CSSProperties}>
    <div className="landscape">
      <div className="cast-splash" aria-hidden="true">
        {[sidekicks[0],lead,sidekicks[1]].map((index,slot)=>
          <div className="cast-cut" key={slot}>
            <img key={index} src={p.crew[index].portrait} alt="" fetchPriority="high" /><Insignia who={p.crew[index].key} large/>
          </div>)}
      </div>
      <div className="realm-heading">
        <div className="overline">{p.world}</div>
        {room?<strong>{p.title}</strong>:<h1>{p.title}</h1>}{p.name!==p.title && <p>{p.name}</p>}{!room && <a href="#lounge" className="lounge-jump">ミーティングラウンジへ ↓</a>}
      </div>
      <div className="level-box">
        <div><strong>Lv. {p.level}</strong> <span>{p.rank}</span></div>
        <meter min={0} max={100} value={p.progress} aria-label="次のレベルまでの進捗"/>
        <small>{p.xp} XP　次まで {40-p.xp%40} XP</small>
      </div>
    </div>
    {!room && <div className="trail" role="group" aria-label="目標を選んで作戦を確認">
      {stages.map(([name,target,who],k)=><button type="button" key={name} onClick={()=>select(k)} aria-pressed={i===k} data-clear={clear[k]}>
        <span className="seal"><img src={p.crew[who].portrait} alt=""/><Insignia who={p.crew[who].key}/><b>{clear[k]?"✓":"0"+(k+1)}</b></span>
        <span className="quest-stats">{name}<strong>{p.counts[k].toLocaleString()} <small>/ {target}</small></strong>
          <i><span style={{width:Math.min(100,p.counts[k]*100/target)+"%"}}/></i>
        </span>
      </button>)}
    </div>}
    <div className="dialogue" aria-live="polite">
      <img key={npc.portrait} src={npc.portrait} alt=""/>
      <div>
        <small>{npc.name}　·　{room?npc.role:clear[i]?"目標達成":label+" あと"+(goal-p.counts[i])+"件"}</small>
        <h2>{focus}</h2>
        <p>{room?.[2]??(clear[i]?next<0?"すべての目標を達成したよ。レポートで成果を振り返ろう。":"この目標は達成済み。次の作戦を確認しよう。":hint)}</p>
      </div>
      {room?<Link href={"/b/"+p.id}>拠点へ ›</Link>:clear[i]?
        next<0?<Link href={path+"/reports"}>戦績を見る ›</Link>:<button onClick={()=>select(next)}>次の目標へ ›</button>:
        <Link href={href+"?biz="+p.id}>{action} ›</Link>}
    </div>
  </section>
}
