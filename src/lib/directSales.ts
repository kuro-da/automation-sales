import type { Business } from "./businesses";

// 商品名と分類は NEW-HOMEPAGE/products.html に準拠。
export const products = [
  ["pos", "POSレジ・ハンディ・呼び出しベル", "飲食店", "注文を受けてから厨房へ伝え、会計するまでの間に、同じ内容を何度も入力する場面はありませんか。今お使いのレジや店内の動線を伺い、お店に合う注文・会計の仕組みをご提案します"],
  ["signage", "デジタルサイネージ", "飲食店・小売店", "ランチとディナーでメニューを切り替えたり、品切れの表示を更新したりする際の手間を伺い、設置場所に合う店頭ディスプレイをご提案します"],
  ["copy", "複合機・プリンター", "法人の総務担当者", "紙の伝票をスキャンして共有するまでの作業を伺い、印刷量や保存先に合う複合機をご紹介します"],
  ["pc", "業務用パソコン・初期設定", "法人の情報システム担当者", "パソコンの入れ替え時期やお使いのソフトを伺い、機種選びから初期設定までの進め方をご提案します"],
  ["network", "ネットワーク・NAS", "複数の拠点を持つ企業", "拠点間のファイル共有やバックアップの状況を伺い、使う人数に合うネットワーク構成をご提案します"],
  ["security", "防犯カメラ", "店舗・事業所", "入口やレジ周辺など、確認したい場所と時間帯を伺い、カメラの配置や録画方法をご提案します"],
] as const;

export function directOffer(b: Business, key: unknown) {
  const product = products.find(p => p[0] === key);
  if (b.id !== "oa" || !product) return b;
  const [, hook, audience, hookPitch] = product;
  return { ...b, hook, audience, hookPitch, offering: hook };
}
