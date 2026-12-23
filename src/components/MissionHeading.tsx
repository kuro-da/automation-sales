"use client";

import Link from "next/link";
import {usePathname,useSearchParams} from "next/navigation";
import {partyBackdrop} from "@/lib/partyArt";

const missions:Record<string,[string,string]> = {
  today:["本日の依頼","残っている仕事を確認しよう"],
  dashboard:["作戦本部","各地の活動を見渡そう"],
  autopilot:["自動航行","チームの稼働状況を点検しよう"],
  appointments:["約束の手帳","予定と面談の結果を整理しよう"],
  deals:["交渉の広間","次に連絡する相手を決めよう"],
  orders:["受注台帳","注文内容と対応状況を確かめよう"],
  inbox:["伝令所","届いた返信を確認しよう"],
  calls:["通信塔","次の一件に備えよう"],
  forms:["連絡所","送信先と案内文を確認しよう"],
  analytics:["観測所","成果につながった活動を探そう"],
  ads:["市場調査","広告費と成果を比較しよう"],
  prospects:["未踏の地","新しい取引先を探そう"],
  leads:["探索手帳","候補を選び、次の連絡を準備しよう"],
  outbox:["発送所","内容と宛先を確認しよう"],
  automation:["作戦設計","自動化の流れを確認しよう"],
  coach:["修練場","練習したい課題を選ぼう"],
  roleplay:["模擬戦","相手に合わせて提案しよう"],
  consult:["作戦会議","困っている場面を相談しよう"],
  "script-review":["台本工房","トークを磨こう"],
  history:["成長記録","過去の評価を見直そう"],
  guide:["冒険の手引き","進め方を調べよう"],
  reports:["戦績の記録","今週の活動を振り返ろう"],
  setup:["拠点の準備","運用前の設定を確かめよう"],
  integrations:["連絡網","接続状況を確認しよう"],
  settings:["拠点の管理","メンバーと権限を確認しよう"],
  "import-art":["画廊","ワールドを彩ろう"],
};

export function MissionHeading({businesses}:{businesses:{id:string;short:string}[]}) {
  const page=usePathname().split("/")[1];
  const params=useSearchParams();
  const id=params.get("biz")||params.get("brand");
  const b=businesses.find(w=>w.id===id);
  const mission=missions[page];
  if(!mission) return null;
  const scene=b?partyBackdrop(b.id)??"/party/"+b.id+"_scout.webp":"/worlds.webp";
  return <div className="field-banner" style={{backgroundImage:'linear-gradient(90deg,#070d1efc 0%,#091424bc 44%,#07112422),url("'+scene+'")'}}>
    <div><div className="overline">MEDIA BRAIN　 /　{b?.short??"全ワールド"}</div>
    <strong>{mission[0]}</strong><p>{mission[1]}</p></div>
    <Link href={b?"/b/"+b.id:page==="today"?"/":"/today"}>{b?"作戦に戻る":page==="today"?"世界地図":"本日の依頼"} ›</Link>
  </div>
}
