import type { ParsedTable } from "./auto/importer";

// 営業先DBには購入者・予約者の個人情報を保存しない。
function dateCell(value:string) {
  const m=value.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/);
  return m ? [m[1],m[2].padStart(2,"0"),m[3].padStart(2,"0")].join("-") : "";
}
export function convertShop(table:ParsedTable) {
  const columns=table.headers.map(h=>h.replace(/\s/g,""));
  const get=(r:string[],h:string)=>(r[columns.indexOf(h)]||"").trim();
  const orders=new Map<string,string[]>();
  const details=new Set<string>();
  const number=(s:string)=>/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)? Number(s.replaceAll(",","")) : NaN;
  for(const r of table.rows) {
    const id=get(r,"売上ID"), detail=get(r,"売上詳細ID"), day=dateCell(get(r,"受注日"));
    const key=JSON.stringify([id,detail]);
    const units=number(get(r,"購入商品販売個数")), yen=number(get(r,"購入商品小計"));
    if(!day || !id || !detail || !Number.isSafeInteger(units) || units<1 || !Number.isSafeInteger(yen) || details.has(key)) throw new Error("invalid order detail");
    details.add(key);
    const source=get(r,"utm_source")||"不明", campaign=get(r,"utm_campaign")||"不明";
    const order=orders.get(id)||["とことん",day,source,campaign,"注文",id,"0","0"];
    if(order[1]!==day || order[2]!==source || order[3]!==campaign) throw new Error("inconsistent order");
    order[6]=String(Number(order[6])+units);
    order[7]=String(Number(order[7])+yen);
    orders.set(id,order);
  }
  return [...orders.values()];
}

export function convertSenyo(table:ParsedTable) {
  const get=(r:string[],h:string)=>(r[table.headers.indexOf(h)]||"").trim();
  const fields=["mens-adult","mens-young","womens-adult","womens-young"];
  if(!fields.every(h=>table.headers.includes(h))) throw new Error("missing headcount");
  return table.rows.map(r=>{
    const units=fields.reduce((sum,k)=>{
      const n=get(r,k);
      if(n && !/^\d+$/.test(n)) throw new Error("invalid headcount");
      return sum+Number(n);
    },0);
    return ["千与",dateCell(get(r,"受付日")),get(r,"utm_source")||"不明",get(r,"utm_campaign")||"不明","予約",get(r,"予約ID"),String(units),""];
  });
}
