import { getLead, logActivity, setStatus, listLeads } from "./crm";
import { autoDb, createAppointment, monthStartJst } from "./auto/store";
import { orderTotals, recordOrder } from "./auto/orders";
import { scheduleCallback } from "./auto/inbox";
import { validLocalDatetime } from "./auto/calls";
import { getBusiness } from "./businesses";
import { directOffer } from "./directSales";

export const phases = { follow: "次回連絡", appointment: "アポ確定", meeting: "商談中", quote: "見積提出済", won: "受注確定", lost: "失注" };
export type Phase = keyof typeof phases;
export const lanes = { reply:"返信・注文希望", due:"期限到来", pending:"商談・予定", prepare:"初回準備" };
export type Lane = keyof typeof lanes;
export const localTime=(d:Date)=>new Date(d.getTime()+9*3600000).toISOString().slice(0,16);

function db() {
  const d=autoDb();
  d.exec(`CREATE TABLE IF NOT EXISTS sales_plan (
    lead TEXT PRIMARY KEY, phase TEXT NOT NULL, amount INTEGER NOT NULL,
    due TEXT NOT NULL, note TEXT NOT NULL, owner TEXT NOT NULL,
    revision INTEGER NOT NULL, changed TEXT NOT NULL
  )`);
  return d;
}

type Plan={lead:string;phase:Phase;amount:number;due:string;note:string;owner:string;revision:number;changed:string};
export class SalesError extends Error {}
function check(ok:unknown,msg:string):asserts ok {
  if(!ok) throw new SalesError(msg);
}
export function savePlan(input:{id:string;phase:string;amount:string;due:string;note:string;owner:string;revision:number;confirm:boolean;callback?:boolean},now=new Date()) {
  const d=db();
  const {id,phase,owner}=input;
  const note=input.note.trim().slice(0,600);
  const amount=Number(input.amount);
  check(Object.hasOwn(phases,phase),"進捗を選択してください。");
  check(input.amount==="" || (/^\d+$/.test(input.amount) && Number.isSafeInteger(amount) && amount<=1e12),"金額は円単位の整数で入力してください。");
  check(note,phase==="lost"?"失注理由を入力してください。":"次の対応や合意内容を入力してください。");
  const closed=phase==="won"||phase==="lost";
  if(closed) check(input.confirm,"受注・失注の確定には確認チェックが必要です。");
  if(phase==="quote"||phase==="won") check(amount>0,"見積・受注金額を入力してください。");
  let due=closed?"":input.due;
  if(!due && !closed && phase!=="appointment") {
    const next=new Date(now.getTime()+(phase==="quote"?3:1)*86400000);
    while([0,6].includes(new Date(next.getTime()+9*3600000).getUTCDay())) next.setUTCDate(next.getUTCDate()+1);
    due=localTime(next).slice(0,10)+"T10:00";
  }
  if(!closed) check(validLocalDatetime(due) && due>localTime(now),"次回日時には未来の日時を指定してください。アポ確定には日時が必須です。");
  d.exec("BEGIN IMMEDIATE");
  try {
    const l=getLead(id);
    check(l && !l.unsubscribed && !l.meta.firstOrderAt && l.meta.verified!=="invalid" && l.stage!=="done" && l.status!=="lost" && l.status!=="won","対象外の案件です。一覧を更新してください。");
    const old=d.prepare("SELECT * FROM sales_plan WHERE lead=?").get(id) as Plan|undefined;
    check((old?.revision??0)===input.revision,"ほかの操作で更新されました。一覧を確認してください。");
    const latest=d.prepare("SELECT intent FROM inbound_messages WHERE lead_id=? ORDER BY received_at DESC LIMIT 1").get(id);
    check(!["unsubscribe","negative"].includes(String(latest?.intent)),"お断り・配信停止の返信があります。受信画面で確認してください。");
    if(input.callback) {
      check(!closed && phase!=="appointment" && l.phone && l.meta.verified==="yes","架電登録には確認済みの電話番号と次回予定が必要です。");
      check(!d.prepare("SELECT 1 FROM outbox WHERE lead_id=? AND channel='call' AND status IN ('draft','approved')").get(id),"既に架電予定があります。架電登録を外して保存してください。");
    }
    if(phase==="appointment"){
      const prior=d.prepare("SELECT id FROM appointments WHERE lead_id=? AND (status='scheduled' OR (status!='canceled' AND created_at>=?))").get(id,new Date(Date.now()-30*86400000).toISOString());
      check(!prior,"登録済みのアポがあります。アポ画面で確認してください。");
      check(createAppointment({leadId:id,source:"manual",scheduledAt:due,notes:note}),"アポを作成できません。");
    } else if(phase==="meeting"||phase==="quote"){
      if(l.status!=="negotiating") setStatus(id,"negotiating");
    } else if(phase==="won"){
      const result=recordOrder({leadId:id,source:"manual",amount,won:true,note,externalId:"board:"+id});
      check(result?.created,"登録済みか事業が未設定です。注文一覧を確認してください。");
    } else if(phase==="lost") setStatus(id,"lost",{lostReason:note});
    if(input.callback) check(scheduleCallback(id,note,new Date(due+":00+09:00").toISOString()),"再架電を登録できません。");
    d.prepare("INSERT OR REPLACE INTO sales_plan (lead,phase,amount,due,note,owner,revision,changed) VALUES (?,?,?,?,?,?,?,?)")
      .run(id,phase,phase==="lost"?0:amount,due,note,owner,input.revision+1,now.toISOString());
    logActivity(id,[phases[phase as Phase],owner,amount?amount.toLocaleString("ja-JP")+"円":"",due.replace("T"," "),note].filter(Boolean).join("　"));
    d.exec("COMMIT");
    return due;
  } catch(e) { d.exec("ROLLBACK"); throw e; }
}

export function salesBoard(businessId?:string, now=new Date()){
  const d=db();
  const time=localTime(now);
  const month=monthStartJst(now);
  const actual=orderTotals({businessId,since:month,until:new Date(+now+1).toISOString()});
  const since=new Date(+now-30*86400000).toISOString();
  // 同じ登録期間の母集団で比較し、複数注文・複数アポを重複カウントしない。
  const sources=d.prepare(`SELECT COALESCE(NULLIF(TRIM(l.source),''),'流入元未登録') AS source,
      COUNT(*) AS leads,
      SUM(CASE WHEN l.status IN ('appointed','negotiating','won') OR
        EXISTS(SELECT 1 FROM appointments a WHERE a.lead_id=l.id AND a.status!='canceled') THEN 1 ELSE 0 END) AS meetings,
      SUM(CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id) THEN 1 ELSE 0 END) AS buyers,
      SUM(CASE WHEN l.status='lost' THEN 1 ELSE 0 END) AS lost
    FROM leads l WHERE created_at>=? AND created_at<=? AND (?='' OR l.business_id=?)
    GROUP BY 1 ORDER BY buyers DESC, meetings DESC, leads DESC`).all(since,now.toISOString(),businessId||"",businessId||"") as
    {source:string;leads:number;meetings:number;buyers:number;lost:number}[];
  const plans=new Map((d.prepare("SELECT * FROM sales_plan").all() as Plan[]).map(p=>[p.lead,p]));
  const replies=new Map((d.prepare(`SELECT lead_id, intent, handled, received_at FROM (
    SELECT lead_id,intent,handled,received_at,row_number() OVER(PARTITION BY lead_id ORDER BY received_at DESC,rowid DESC) AS n
    FROM inbound_messages WHERE lead_id IS NOT NULL) WHERE n=1`).all() as {lead_id:string;intent:string;handled:number;received_at:string}[]).map(r=>[r.lead_id,r]));
  const appointments=new Map((d.prepare("SELECT lead_id, MIN(scheduled_at) AS due FROM appointments WHERE status='scheduled' GROUP BY lead_id").all() as {lead_id:string;due:string}[]).map(a=>[a.lead_id,a.due]));
  const drafts=new Set(d.prepare("SELECT DISTINCT lead_id FROM outbox WHERE status='draft' AND channel='email'").all().map(r=>String(r.lead_id)));
  const leads=listLeads({businessId,excludeDone:true});
  const losses=new Map<string,number>();
  const rows=leads.flatMap(l=>{
    if(l.status==="lost"){
      if(l.stageEnteredAt>=month) {
        const reason=l.lostReason.trim()||"理由未記録";
        losses.set(reason,(losses.get(reason)??0)+1);
      }
      return [];
    }
    const reply=replies.get(l.id);
    if(l.status==="won" || l.unsubscribed || l.meta.firstOrderAt || l.meta.verified==="invalid" || ["unsubscribe","negative"].includes(reply?.intent||"")) return [];
    const plan=plans.get(l.id);
    const appointment=appointments.get(l.id);
    const last=plan?.changed || l.stageEnteredAt;
    const days=Math.floor((+now-Date.parse(last))/86400000);
    const due=plan?.phase==="appointment" ? appointment || "" : [plan?.due,appointment].filter(Boolean).sort()[0] || "";
    const intent=!!l.meta.orderIntentAt && String(l.meta.orderIntentAt)>(plan?.changed||"");
    const checkReply=reply && !reply.handled && reply.intent!=="auto_reply";
    let lane:Lane="prepare",priority=80, reason="連絡先を調査",action="公式サイトで店舗と窓口を確認";
    if(intent || checkReply){
      lane="reply";priority=intent||reply?.intent==="order_intent"?0:1;
      reason=priority===0?"注文希望":reply?.intent==="appointment_yes"?"日時の相談":"未対応の返信";
      action=priority===0?"数量・納期を確認し、受注を記録":"返信内容を読み、返答と次の約束を決める";
    }else if(due && due<=time){
      lane="due";priority=2;reason=due.slice(0,10)<time.slice(0,10)?"期限超過":"対応時刻を迎えました";
      action=plan?.note || "面談の結果を記録";
    }else if(!due && l.stage==="B" && days>=7){
      lane="due";priority=3;reason="次回予定なし・"+days+"日経過";action="検討状況を確認し、次回の連絡日を決める";
    }else if(plan || l.stage==="B" || appointment){
      lane="pending";priority=4;reason=plan?phases[plan.phase]:"商談進行中";action=plan?.note || "次の面談で確認する要件を整理";
    }else if(drafts.has(l.id)){
      priority=5;reason="メール下書きあり";action="宛先と原稿を確認";
    }else if(l.phone){
      priority=6;reason="電話番号あり";action="公開窓口を確認し、担当者と相談できる時間を聞く";
    }else if(l.email){
      priority=7;reason="メール登録済み";action="提案商材を選び初回原稿を作成";
    }
    const b=getBusiness(l.businessId);
    const product=b && directOffer(b,l.meta.product);
    return [{l,plan,lane,priority,reason,action,due,product,appointment,hasDraft:drafts.has(l.id)}];
  }).sort((a,b)=>a.priority-b.priority || (a.due||"~").localeCompare(b.due||"~") || (b.plan?.amount||0)-(a.plan?.amount||0));
  const pipeline=rows.filter(r=>r.plan && r.plan.amount>0);
  return {rows,sources,actual,losses:[...losses].sort((a,b)=>b[1]-a[1]),pipeline:pipeline.reduce((sum,r)=>sum+r.plan!.amount,0),quoted:rows.filter(r=>r.plan?.phase==="quote").length};
}
