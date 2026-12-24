export const tiers = [10, 40, 120, 320, 800, 2000] as const;
export const grades = ["旅立ち","銅","銀","金","秘宝","伝説"] as const;
export const relics:Record<string,string[]> = {
  agency:["旅人の羅針盤","開拓団の方位磁針","銀風の羅針盤","黎明の導針","北極星の磁針","翠風の天球儀"],
  sports:["新人のメダル","挑戦者の銅章","疾風の銀章","王者の金章","蒼雷の勲章","無敗の覇者の証"],
  war:["足軽の兜","赤備えの兜","白銀の陣兜","金獅子の兜","月輪の大兜","天下統一の神兜"],
  oa:["稽古の木刀","縁の小太刀","白露の銀刀","金糸の太刀","紅蓮の名刀","縁結びの神剣"],
  web:["星屑の杖","月光の杖","銀河の魔杖","太陽の王笏","流星の聖杖","星詠みの創世杖"],
  meat:["見習いの錨","赤銅の錨","銀波の錨","黄金の船錨","深海の宝錨","七つの海の大錨"],
  food:["軒先の提灯","夕暮れの提灯","銀月の提灯","黄金の灯籠","宵祭りの灯籠","千客万来の神灯"],
  agri:["若葉の実","朝露の果実","白銀の果実","黄金の果実","虹色の果実","豊穣の神果"],
};
export function unlocked(xp:number) {
  return tiers.filter(t=>xp>=t).length;
}

export const effects = [
  {event:"lead",label:"リード登録",xp:1},
  {event:"draft",label:"配信原稿作成",xp:1},
  {event:"sent",label:"送信完了",xp:2},
  {event:"won",label:"受注",xp:10},
  {event:"sent",label:"送信完了",xp:3},
  {event:"won",label:"受注",xp:25},
] as const;
export function effectLabel(i:number) {
  return effects[i].label+" ＋"+effects[i].xp+" XP";
}
export type Loadout=Record<string,number>;
