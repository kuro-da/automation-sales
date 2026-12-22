import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { hasApiKey } from "@/lib/anthropic";
import { getMailConfig, missingConfig } from "@/lib/mailer";
import { getSettings } from "@/lib/auto/store";
import { rosterOf } from "@/lib/team";
import { allWorlds } from "@/lib/worlds";
import { products, directOffer } from "@/lib/directSales";
import { goal, prospects } from "@/lib/prospects";
import { buildDraft, stepsFor } from "@/lib/sequences";
import { prospectAction } from "./actions";
import { Submit } from "./Submit";

export const dynamic = "force-dynamic";
const field = "block mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const panel = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";

export default async function Prospects({ searchParams }: { searchParams: Promise<{biz?: string; message?: string}> }) {
  await requireUser();
  const query = await searchParams;
  const worlds = allWorlds();
  const b = worlds.find(w => w.id === (query.biz || "oa")) ?? worlds[0];
  const rows = prospects(b.id);
  const settings = getSettings();
  const ai = hasApiKey();
  const mail = getMailConfig();
  const ready = !missingConfig({ ...mail, mode: "live" }).length;
  const left = goal - rows.length;
  const drafts = rows.filter(r => r.item?.channel === "email" && r.item.status === "draft").length;
  const available = rows.filter(r => r.valid && !r.duplicate && !r.item).length;
  const inputs = (task: string) => <><input type="hidden" name="biz" value={b.id}/><input type="hidden" name="task" value={task}/></>;
  return <main className="space-y-5 text-slate-800">
    <section className="overflow-hidden rounded-3xl bg-slate-950 text-white">
      <div className="flex justify-between gap-3">
        <div className="p-6">
          <p className="text-xs font-bold tracking-widest text-amber-200">{b.theme.title}　／　新規開拓</p>
          <h1 className="mt-3 text-2xl font-black">営業先リストと初回メール</h1>
          <p className="mt-2 text-sm text-slate-300">新規の候補を事業ごとに最新100社まで表示。配信停止・注文済み・無効の候補は除外します。</p>
          <div className="mt-4 flex flex-wrap gap-4 text-sm font-bold text-amber-200">
            <Link href="/setup#ai">AI検索 {ai ? "キー登録済み" : "要設定"} ›</Link>
            <Link href="/setup#smtp">メール {mail.mode === "dry" ? "送信停止" : mail.mode === "test" ? "テスト" : ready ? "実送信モード" : "設定不足"} ›</Link>
            <Link href="/autopilot/settings">定期実行 {process.env.AUTOPILOT_DISABLED === "1" || !settings.autopilot ? "停止中" : "有効"} ›</Link>
          </div>
        </div>
        <img src={rosterOf(b)[0].portrait} alt="" className="hidden w-48 object-cover object-top sm:block"/>
      </div>
      <nav className="flex flex-wrap gap-2 bg-white/10 p-3">{worlds.map(w => <Link key={w.id} href={"/prospects?biz="+w.id} className={"rounded-full px-3 py-2 text-xs font-bold " + (w.id===b.id?"bg-amber-200 text-slate-950":"hover:bg-white/10")}>{w.theme.title}</Link>)}</nav>
    </section>
    {query.message && <p role="status" className="rounded-xl bg-amber-50 p-4">{query.message}</p>}
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {([["新規候補", rows.length + " / 100"],["メール登録",rows.filter(r=>r.valid).length],["原稿作成可能",available],["初回メール下書き",drafts]] as const).map(([name,value])=><div key={name} className={panel}><p className="text-xs text-slate-500">{name}</p><strong className="text-2xl">{value}</strong></div>)}
    </div>
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold">営業先を追加</h2>
        <div className="flex gap-4 text-sm font-bold text-brand-700"><Link href="/leads/import">Excel・CSV取込</Link><Link href={"/leads?biz="+b.id+"#new"}>1社ずつ登録</Link></div>
      </div>
      <form action={prospectAction} key={b.id} className="mt-4 grid items-end gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        {inputs("search")}
        <label>地域<input name="region" className={field} required defaultValue={b.id === "oa" ? "山梨県" : settings.targets[b.id]?.region}/></label>
        <label>業種・条件<input name="audience" className={field} required defaultValue={b.id==="oa"?"飲食店":b.audience}/></label>
        {b.id==="oa" && <label>提案商材<select name="product" className={field}>{products.map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>}
        <label>追加上限<input name="count" type="number" min={1} max={left || 1} defaultValue={Math.min(left,10) || 1} disabled={!left} className={field}/></label>
        <Submit disabled={!ai || !left}>Webで候補を検索</Submit>
        <p className="text-slate-600 sm:col-span-2">{!left?"100社に到達しました。全件はリード一覧で確認できます。":!ai?"自動検索には初期設定でAnthropic APIキーの登録が必要です。":"検索は1回につき最大4ラウンド。足りない場合は追加検索できます。"}</p>
      </form>
    </section>
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold">候補と連絡先</h2>
        <form action={prospectAction}>{inputs("verify")}<Submit disabled={!ai}>事業内の未確認URLを調査（最大30件）</Submit></form>
      </div>
      <p className="my-3 text-xs leading-6 text-slate-600">店名から詳細を開けます。「編集」で公式サイトと窓口を登録してください。メール未登録でも原稿案を確認できます。下書き作成では送信しません。</p>
      <form action={prospectAction}>{inputs("draft")}
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 p-3">
          <Submit disabled={!available}>選択した宛先の初回メールを下書き保存</Submit>
          <Link className="text-sm font-bold text-brand-700" href={"/outbox?s=draft&ch=email&biz="+b.id}>配信キューで確認 →</Link>
        </div>
        {rows.map(({lead:l,item,valid,duplicate},i)=>{
          const product = directOffer(b,l.meta.product);
          const preview = buildDraft({ business: product, company:l.company, contactName:l.contactName, step:stepsFor("A")[0], channel:"email" });
          const site=String(l.meta.website || l.meta.emailSource || "");
          return <article key={l.id} className="grid gap-2 border-b border-slate-200 py-4 text-sm md:grid-cols-[2rem_2fr_1.4fr_1fr]">
            <div>{valid && !duplicate && !item ? <input type="checkbox" name="lead" value={l.id} aria-label={l.company} className="h-5 w-5"/> : i+1}</div>
            <div><Link className="font-bold hover:underline" href={"/leads/"+l.id}>{l.company}</Link>
              <p className="text-xs text-slate-500">{l.meta.operator} {l.meta.address || l.meta.area}</p>
              <p className="text-xs text-emerald-800">{product.hook}</p>
            </div>
            <div className="break-all">{l.email || "メール未登録"}<p className="text-xs text-slate-500">{l.phone}　{l.meta.verified==="yes"?"調査済":"要確認"}</p>
              {/^https?:\/\//i.test(site) && <a className="text-xs text-brand-700" href={site} target="_blank" rel="noreferrer">窓口の出典 ↗</a>}
            </div>
            <div className="flex flex-wrap items-start gap-3 text-xs font-bold"><Link href={"/prospects/"+l.id} className="text-brand-700">編集</Link>
              {item ? ({draft:"下書き",approved:"承認済",sent:"送信済",skipped:"対象外"})[item.status] : duplicate ? "同一アドレス" : valid ? "選択可" : "窓口調査"}
            </div>
            <details className="md:col-span-3 md:col-start-2"><summary className="cursor-pointer text-xs text-slate-600">{item?"登録原稿":"原稿案"}を表示</summary><p className="mt-2 whitespace-pre-line rounded-lg bg-slate-50 p-4">{item?.subject || preview.subject}{"\n\n"}{item?.body || preview.body}</p></details>
          </article>;
        })}
      </form>
    </section>
    <nav className="flex flex-wrap gap-5 text-sm font-bold text-brand-700"><Link href={"/deals?biz="+b.id}>商談ボード</Link><Link href="/setup#company">署名設定</Link><Link href="/setup#smtp">SMTP接続テスト</Link><Link href="/autopilot/settings">承認・自動配信設定</Link><Link href="/autopilot">実行状況</Link><Link href="/inbox">返信管理</Link></nav>
  </main>;
}
