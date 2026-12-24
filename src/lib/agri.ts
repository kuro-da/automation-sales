import type { Business } from "./businesses";

export const wholesale = [
  ["飲食店", "季節のメニュー向けの仕入れ", "メニューに使う量と納品の頻度を伺い、用途に合うサイズや規格を確認します"],
  ["スーパー", "青果売場の品ぞろえ", "売場の展開時期と店舗数を伺い、パック規格やケース入数、納品条件を確認します"],
  ["その他販売先", "小売・ギフト向けの卸販売", "販売方法と希望数量を伺い、包装や出荷単位、お届け先ごとの対応可否を確認します"],
] as const;

export function agriOffer(b: Business, industry: unknown, company: string): Business {
  if (b.id !== "agri") return b;
  const type = String(industry || company);
  const index = /スーパー|量販店|食品館/.test(type) ? 1 :
    /飲食|料理|レストラン|食堂|カフェ|居酒屋|ホテル|菓子店/.test(type) ? 0 : 2;
  const [label, hook, hookPitch] = wholesale[index];
  return { ...b, audience: index === 2 ? "仕入れご担当" : label, hook, hookPitch };
}

export const shop = "https://mb-musubi.net/";
export type Product = { id: string; name: string };
export function catalog(html: string): Product[] {
  const items = new Map<string,Product>();
  for (const [tag, body] of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const id = tag.match(/href=["'](?:https:\/\/mb-musubi\.net\/)?\?pid=(\d+)["']/i)?.[1];
    if (!id || !tag.includes("product-list__name")) continue;
    const name = body.replace(/<[^>]*>|【[^】]*】/g,"").split(/[0-9０-９]+個限定|発送|配送|予約受付|販売終了|売り切れ|SOLD OUT/i)[0].trim();
    if (name) items.set(id,{id,name});
  }
  return [...items.values()];
}

export function campaigns({id,name}: Product) {
  const drafts = wholesale.map(([label,hook,pitch]) => ({
    label, text: `【${name}】${hook}のご相談\n\nアグリエールです。${name}のお取り扱いにご関心はありますか。\n${pitch}。\nご希望の時期とおおよその数量をお知らせいただけますと幸いです。`
  }));
  const link = (source:string) => shop+"?pid="+id+"&utm_source="+source+"&utm_medium="+(source==="newsletter"?"email":"social")+"&utm_campaign=agri_"+id;
  return [...drafts,
    {label:"個人向けメール",text:`食卓に旬の楽しみを。むすびの「${name}」\n\nご自宅用や、大切な方への贈りものをお探しですか。\n今週ご紹介するのは「${name}」です。内容量やお届け時期は商品ページでご確認ください。\n${link("newsletter")}`},
    {label:"LINE",text:`今日のおすすめは「${name}」。ご家族で楽しむひと品にいかがですか？\nむすびで詳しく見る\n${link("line")}`},
    {label:"SNS",text:`旬を味わう、食卓のひととき。\n「${name}」をご紹介します。\n${link("sns")}\n#むすび #アグリエール`}
  ];
}
