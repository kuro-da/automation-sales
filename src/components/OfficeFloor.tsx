"use client";

import {GearButton,Insignia} from "./Treasury";
import { useEffect, useState, useRef } from "react";

export interface Member {
  key: string;
  name: string;
  role: string;
  tagline: string;
  rarity: "SSR" | "SR";
  move: string;
  stage: string;
  task: string;
  skills: { name: string; level: number }[];
  portrait: string;
  card: string;
  custom: boolean;
  work: string[];
  meet: string[];
  act: string;
}

interface Props {
  worldId: string;
  members: Member[];
  leadNames: string[]; // 実際のリード名。作業中のセリフに使う
  goals: { label: string; done: boolean }[];
  agenda: { label: string; value: string; tone: "ok" | "warn" | "info" }[];
  hud: { rank: string; level: number; xp: number; xpNext: number; progress: number; streak: number; power: number };
  quest: { name: string; prospect: [number, number]; deal: [number, number] };
  logo: { title: string; sub: string };
  accent: string;
  accent2: string;
}

const locations: Record<string,[string,string,string,string]> = {
  agency:["翠風の見張り台","新たな交易路を探す","遠征会議","城壁から谷を望み、望遠鏡と地図で開拓先を探る隊員たち"],
  sports:["青のスタジアム","連携でゴールを狙う","作戦タイム","夜のスタジアムでパスをつなぎゴールへ攻め込む選手たち"],
  war:["暁の本陣","次の一手を読む","軍議","朝日の差す本陣で地形図を囲み、進路を指し示す武将たち"],
  oa:["月影の竹林","街道を切り開く","直販隊の評定","夜の竹林で街道の先を確かめる剣士たち"],
  web:["星詠みの天文台","星を結び、魔法を編む","星詠みの集い","天球儀を囲んで星の軌道を描く魔法使いたち"],
  food:["宵祭りののれん街","できたての一皿を届ける","開店会議","提灯の明かりの下で料理を振る舞い、お客様を迎える店の仲間たち"],
  meat:["とことん号・甲板","次の寄港地へ出航","航海会議","港を望む甲板で荷物や料理を準備する海賊団"],
  agri:["陽だまりの果樹園","旬の実りを集める","収穫会議","果樹園で果物を摘み、出荷の準備をする仲間たち"],
};
const TONE = { ok: "text-emerald-700", warn: "text-amber-700", info: "text-slate-700" } as const;
type Cam = "default" | "top" | "close";

function Deck({state,failed}:{state:import("./loungeScene").DeckState;failed:()=>void}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const current=useRef(state);
  useEffect(()=>{current.current=state},[state]);
  const fallback=useRef(failed);
  useEffect(()=>{
    const el=canvas.current, lost=fallback.current; el?.addEventListener("webglcontextlost",lost);
    let alive=true,dispose:(()=>void)|undefined;
    import("./loungeScene").then(({mount})=>{
      if(alive && canvas.current) dispose=mount(canvas.current,()=>current.current);
    }).catch(()=>{if(alive)fallback.current()});
    return ()=>{el?.removeEventListener("webglcontextlost",lost);alive=false;dispose?.()};
  },[]);
  return <canvas ref={canvas} aria-label="仕事中の仲間たちの3Dシーン" style={{position:"absolute",inset:0,width:"100%",height:"100%",display:"block",touchAction:"pan-y",cursor:"grab"}}/>;
}

export function OfficeFloor({ worldId, members, leadNames, goals, agenda, hud, quest, logo, accent, accent2 }: Props) {
  const [place,mission,council,description]=locations[worldId];
  const [inMeeting,setMeeting]=useState(false);
  const [night,setNight]=useState(false);
  const [cam,setCam]=useState<Cam>("default");
  const [chosen,choose]=useState<string|null>(null);
  const [step,setStep]=useState(0);
  const [paused,pause]=useState(false);
  const [flat,setFlat]=useState(false);
  const [failed,setFailed]=useState(false);
  const deck=!flat&&!failed;
  const holder=step%members.length;
  const me=members.find(m=>m.key===chosen)??members[holder];
  const lines=inMeeting?me.meet:me.work;
  const lead=leadNames.length?leadNames[Math.floor(step/members.length)%leadNames.length]:null;
  const line=(!inMeeting && lead && me.act?me.act.replace("{lead}",lead):lines[Math.floor(step/members.length)%lines.length])||me.task;
  // 仲間を選択したら、プロフィールを読めるように自動送りを止める。
  useEffect(()=>{
    if(paused || chosen) return;
    const timer=setInterval(()=>setStep(s=>s+1),6500);
    return ()=>clearInterval(timer);
  },[paused,chosen]);
  function advance(){
    const current=members.findIndex(m=>m.key===me.key);
    setStep(s=>Math.floor(s/members.length)*members.length+current+1);
    choose(null);
  }
  return (
    <div className="space-y-4">
      <section className="field-lounge" id="lounge" aria-label="ミーティングラウンジ">
        <header>
          <div><small>仕事場　 /　{logo.sub}</small><h2>{place}</h2></div>
          <div className="field-actions">
            {worldId==="agri" && <a href="/animations/agri#scene-list" className="rounded-lg bg-amber-200 px-3 py-2 text-sm font-bold text-slate-950">達成アニメーション</a>}
            {<button type="button" onClick={()=>{setFlat(deck);setFailed(false)}}>{deck?"仕事場のイラスト":failed?"3Dを再試行":worldId==="meat"?"3D甲板":"3D表示"}</button>}
            <button type="button" aria-pressed={inMeeting} onClick={()=>setMeeting(v=>!v)}>{inMeeting?"活動に戻る":council+"を開く"}</button>
            <button type="button" onClick={()=>setNight(v=>!v)}>{night?"昼に戻す":"夜景"}</button>
            <button type="button" onClick={()=>setCam(cam==="default"?"close":cam==="close"?"top":"default")}>{cam==="default"?"近景":cam==="close"?"全景":"標準"}</button>
          </div>
        </header>
        {deck?<div style={{position:"relative",width:"100%",aspectRatio:"1.85",minHeight:220,overflow:"hidden",background:"#122639"}}>
          <Deck key={worldId} failed={()=>setFailed(true)} state={{world:worldId,active:members.indexOf(me),select:i=>{if(members[i])choose(members[i].key)},night,meeting:inMeeting,paused,cam}}/>
          <div className="field-title" style={{pointerEvents:"none",display:"flex",alignItems:"end",justifyContent:"space-between",padding:"4% 2% 1%"}}>
            <strong style={{fontSize:"clamp(14px,2vw,26px)"}}>{inMeeting?council:mission}</strong>
            <span style={{fontSize:"clamp(9px,1vw,14px)",color:"white"}}>左右にドラッグ・仲間をタップ</span>
          </div>
        </div>:<div className="lounge-art" data-cam={cam} data-night={night}>
          <img src={"/lounge/"+worldId+".webp"} loading="lazy" alt={description}/>
          <div className="field-title"><small>{inMeeting?"COUNCIL":"FIELD QUEST"}</small><strong>{inMeeting?council:mission}</strong></div>
        </div>
        }<div className="field-line">
          <span className="gear-portrait"><img src={me.portrait} alt=""/><Insignia who={me.key}/></span>
          <div><b>{me.name}　<small>{me.role}</small></b><p>{line}</p></div>
          <div className="field-actions">
            <button type="button" onClick={()=>{if(chosen){setStep(s=>s-s%members.length+members.indexOf(me));choose(null);pause(false)}else pause(v=>!v)}}>{paused||chosen?"自動再生":"一時停止"}</button>
            <button type="button" onClick={advance}>次の仲間 ›</button>
          </div>
        </div>
        <div className="field-crew" role="group" aria-label="仲間を選択">
          {members.map(m=><button type="button" key={m.key} onClick={()=>choose(m.key)} aria-pressed={me.key===m.key}>
            <span className="gear-portrait"><img src={m.portrait} alt=""/><Insignia who={m.key}/></span>
            <span><b>{m.name}</b><small>{m.stage}</small></span>
          </button>)}
        </div>
        <div className="field-agenda">
          <strong>{inMeeting?"本日の議題":"今週の目標"}</strong>
          {inMeeting?agenda.map(a=><span key={a.label}>{a.label}　<b className={TONE[a.tone]}>{a.value}</b></span>):
            goals.map(g=><span key={g.label}>{g.done?"✓":"◇"}　{g.label}</span>)}
        </div>
      </section>
      {/* GAME HUD */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[auto_1fr_auto_auto]">
        <HudCard label="TEAM RANK">
          <div className="text-4xl font-black leading-none" style={{ color: accent }}>{hud.rank}</div>
          <div className="mt-1 text-[11px] text-slate-500">TEAM Lv.{hud.level}</div>
        </HudCard>
        <HudCard label="TEAM EXPERIENCE">
          <div className="text-lg font-black text-slate-900">{hud.xp.toLocaleString()} / {hud.xpNext.toLocaleString()} XP</div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full" style={{ width: `${Math.max(4, hud.progress)}%`, background: `linear-gradient(90deg, ${accent}, ${accent2})` }} />
          </div>
        </HudCard>
        <HudCard label="AP STREAK">
          <div className="text-xl font-black text-slate-900">{hud.streak} COMBO</div>
          <div className="text-[11px] text-slate-500">連続営業日</div>
        </HudCard>
        <HudCard label="TEAM POWER">
          <div className="text-xl font-black text-slate-900">{hud.power.toLocaleString()}</div>
          <div className="text-[11px] text-slate-500">営業戦闘力</div>
        </HudCard>
      </div>

      <div className="grid gap-4 grid-cols-1 xl:grid-cols-[1fr_300px]">
        <div>
          {/* タイムライン（既存の timeline3d） */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
            <span className="mr-1 text-[10px] font-black tracking-widest text-slate-400">FLOW</span>
            {members.map((m, i) => (
              <span key={m.key} className="flex items-center gap-1.5">
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition ${m.key === me.key ? "text-white shadow" : "bg-slate-100 text-slate-500"}`}
                  style={m.key === me.key ? { backgroundColor: accent } : undefined}
                >
                  {m.role}
                </span>
                {i < members.length - 1 && <span className="text-slate-300">→</span>}
              </span>
            ))}
            <span className="ml-auto text-[11px] text-slate-400">{inMeeting ? "会議中" : lead ? `活動例「${lead}」` : "活動例"}</span>
          </div>

          {/* DAILY MISSION */}
          <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-[10px] font-black tracking-widest" style={{ color: accent }}>DAILY MISSION</div>
            <div className="mt-0.5 text-sm font-black text-slate-900">{quest.name}</div>
            <QuestLine label="優先候補（Aランク）" cur={quest.prospect[0]} max={quest.prospect[1]} accent={accent} accent2={accent2} />
            <QuestLine label="商談化" cur={quest.deal[0]} max={quest.deal[1]} accent={accent} accent2={accent2} />
          </div>
        </div>

        {/* PARTY / PROFILE */}
        <aside className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-[10px] font-black tracking-widest text-slate-400">DESK / PROFILE</div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <div className="gear-portrait mx-auto max-w-[280px]"><img src={me.card} alt={me.name} className="mx-auto mt-3 aspect-square w-full max-w-[280px] rounded-2xl bg-slate-900 object-contain" /><Insignia who={me.key}/></div><GearButton who={me.key}/>
          <div className="mt-3 flex items-center gap-2">
            <span className="text-lg font-black text-slate-900">{me.name}</span>
            <span className="rounded px-1.5 py-0.5 text-[10px] font-black text-white" style={{ backgroundColor: me.rarity === "SSR" ? accent : "#64748b" }}>{me.rarity}</span>
            {me.custom && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">登録キャラ</span>}
          </div>
          <div className="text-xs text-slate-500">{me.role}{me.tagline && `・${me.tagline}`}</div>
          <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{me.task}</p>
          {me.move && <div className="mt-2 text-[11px] font-semibold" style={{ color: accent }}>必殺技：{me.move}</div>}
          <ul className="mt-3 space-y-1.5">
            {me.skills.map((k) => (
              <li key={k.name} className="flex items-center gap-2 text-[11px] text-slate-600">
                <span className="w-24 shrink-0">{k.name}</span>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <span className="block h-full rounded-full" style={{ width: `${k.level}%`, background: `linear-gradient(90deg, ${accent}, ${accent2})` }} />
                </span>
                <span className="w-6 text-right font-bold tabular-nums">{k.level}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 text-[10px] font-semibold text-slate-400">担当工程：{me.stage}</div>
        </aside>
      </div>
    </div>
  );
}

function HudCard({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
      <div className="mb-1 text-[10px] font-black tracking-widest text-slate-400">{label}</div>
      {children}
    </div>
  );
}

function QuestLine({ label, cur, max, accent, accent2 }: { label: string; cur: number; max: number; accent: string; accent2: string }) {
  return (
    <div className="mt-2">
      <div className="flex justify-between text-xs text-slate-600">
        <span>{label}</span>
        <b className="text-slate-900">{cur} / {max}</b>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, (cur / max) * 100)}%`, background: `linear-gradient(90deg, ${accent}, ${accent2})` }} />
      </div>
    </div>
  );
}
