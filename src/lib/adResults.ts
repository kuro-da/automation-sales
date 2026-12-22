import { convertShop, convertSenyo } from "./adFiles";
import { getDb } from "./db";
import { parseFile } from "./auto/importer";

export const brands = { meat: "とことん", food: "千与" } as const;
export type Brand = keyof typeof brands;
export const columns = ["ブランド","日付","媒体","キャンペーン","種別","注文予約ID","数量人数","金額円"];
export type RecordRow = {brand:Brand; day:string; source:string; campaign:string; kind:string; ref:string; units:number; yen:number};
export class DataError extends Error {}
export const todayJst = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
export function isDay(s:string) {
  return /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}
function database() {
  const d=getDb();
  d.exec(`CREATE TABLE IF NOT EXISTS ad_results (
    brand TEXT NOT NULL, row_key TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL,
    campaign TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, units INTEGER NOT NULL,
    yen INTEGER NOT NULL, PRIMARY KEY(brand,row_key)
  ); CREATE INDEX IF NOT EXISTS ad_period ON ad_results(brand,day)`);
  return d;
}

function readRow(raw:string[], row:number):RecordRow {
  const [name,day,source,campaign,kind,ref,qty,amount]=columns.map((_,i)=>raw[i]?.trim() || "");
  function fail(reason:string):never { throw new DataError(row+"行目　"+reason); }
  const brand = name==="とことん" ? "meat" : name==="千与" ? "food" : fail("ブランドは「とことん」または「千与」です。");
  if (!isDay(day)) fail("日付は YYYY-MM-DD で指定してください。");
  if (raw.some(s=>s.length>160)) fail("各欄は160文字以内です。");
  if (!source || !campaign) fail("媒体・キャンペーンを入力してください。不明な場合は「不明」と記入します。");
  const cost = kind==="広告費";
  const cancel = kind==="取消";
  if (!cost && !cancel && kind!==(brand==="food"?"予約":"注文")) fail("種別とブランドの組み合わせを確認してください。");
  if (cost ? !!ref : !ref) fail("注文・予約・取消はID必須です。広告費はIDを空欄にします。");
  const integer = (v:string) => /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(v) ? Number(v.replaceAll(",","")) : NaN;
  const units = integer(qty || "0");
  const yen = integer(amount || "0");
  if (!Number.isSafeInteger(units) || units>1000000 || (cost||cancel ? units!==0 : units<1)) fail("注文の販売点数・予約人数は1以上の整数です。広告費・取消では空欄にします。");
  if (!Number.isSafeInteger(yen) || yen>1e11 || (cost||kind==="注文" ? !amount : yen!==0)) fail("注文売上と広告費は0以上の整数で入力します。予約・取消では金額は空欄です。");
  if (cost && (source==="不明" || campaign==="不明")) fail("広告費は媒体・キャンペーンの指定が必要です。");
  return {brand,day,source,campaign,kind,ref,units,yen};
}

export async function readAdsFile(file:File) {
  if (file.size>800000) throw new DataError("800KB以内に分割してください。");
  const table=await parseFile(new Uint8Array(await file.arrayBuffer()),file.name);
  if(table.headers.includes("売上ID")) {
    try { return convertShop(table); }
    catch { throw new DataError("受注一括データの売上ID、受注日、売上詳細ID、販売個数、小計、明細の重複を確認してください。"); }
  }
  if(table.headers.includes("予約ID")) {
    try { return convertSenyo(table); }
    catch { throw new DataError("千与の予約人数4列を確認してください。"); }
  }
  const indexes=columns.map(c=>table.headers.indexOf(c));
  if(indexes.includes(-1)) throw new DataError("ひな形と同じ列見出しを使ってください。");
  return table.rows.map(row=>indexes.map(i=>row[i]||""));
}

export function saveResults(input:string[][], brand:Brand) {
  if(!input.length) throw new DataError("明細がありません。");
  const db=database();
  const find=db.prepare("SELECT * FROM ad_results WHERE brand=? AND row_key=?");
  const put=db.prepare("INSERT OR REPLACE INTO ad_results (brand,row_key,day,source,campaign,kind,ref,units,yen) VALUES (?,?,?,?,?,?,?,?,?)");
  const seen=new Set<string>();
  let added=0, updated=0;
  db.exec("BEGIN IMMEDIATE");
  try {
    input.forEach((raw,i)=>{
      const r=readRow(raw,i+2);
      if(r.brand!==brand) throw new DataError("表示中のブランドだけを取り込めます。");
      const key=r.kind==="広告費"?JSON.stringify([r.day,r.source,r.campaign]):JSON.stringify([r.ref]);
      if(seen.has(key)) throw new DataError((i+2)+"行目が重複しています。1注文・1予約につき1行、広告費は日ごとの合計です。");
      seen.add(key);
      const old=find.get(brand,key);
      if(r.kind==="取消" && !old) throw new DataError((i+2)+"行目の取消対象が見つかりません。");
      if(old && old.kind==="取消" && r.kind!=="取消") throw new DataError((i+2)+"行目は取消済みのIDです。再取込対象から除外してください。");
      if(old && r.kind!=="広告費" && (r.source==="不明" || r.campaign==="不明") && old.source!=="不明" && old.campaign!=="不明") {
        r.source=String(old.source);
        r.campaign=String(old.campaign);
      }
      if(old) updated++; else added++;
      if(r.kind==="取消" && old) {
        db.prepare("UPDATE ad_results SET kind='取消',units=0,yen=0 WHERE brand=? AND row_key=?").run(brand,key);
      } else put.run(brand,key,r.day,r.source,r.campaign,r.kind,r.ref,r.units,r.yen);
    });
    db.exec("COMMIT");
    return {added,updated};
  } catch(e) { db.exec("ROLLBACK"); throw e; }
}

export function adRows(brand:Brand,start:string,end:string) {
  return database().prepare("SELECT brand,day,source,campaign,kind,ref,units,yen FROM ad_results WHERE brand=? AND day BETWEEN ? AND ? ORDER BY day DESC,rowid DESC").all(brand,start,end) as RecordRow[];
}
function empty(source="",campaign="") {
  return {source,campaign,cost:0,count:0,units:0,revenue:0,cancelled:0,hasSpend:false};
}
export type Metrics=ReturnType<typeof empty>;
export function summarize(rows:RecordRow[]) {
  const by=new Map<string,Metrics>();
  const total=empty(), unmatched=empty();
  for(const r of rows) {
    const key=JSON.stringify([r.source,r.campaign]);
    const m=by.get(key) || empty(r.source,r.campaign);
    if(r.kind==="取消") m.cancelled++;
    else if(r.kind==="広告費") {m.cost+=r.yen; m.hasSpend=true;}
    else { m.count++;m.units+=r.units;m.revenue+=r.yen; }
    by.set(key,m);
  }
  const groups=[...by.values()].sort((a,b)=>b.cost-a.cost || b.units-a.units);
  for(const group of groups) {
    const dest=group.hasSpend?total:unmatched;
    for(const k of ["cost","count","units","revenue","cancelled"] as const) dest[k]+=group[k];
    dest.hasSpend ||= group.hasSpend;
  }
  return {groups,total,unmatched};
}
export function ratios(m:Metrics) {
  return {
    roas:m.cost ? 100*m.revenue/m.cost : null,
    perOrder:m.hasSpend && m.count ? m.cost/m.count : null,
    perUnit:m.hasSpend && m.units ? m.cost/m.units : null
  };
}
