"use client";

import { useActionState } from "react";
import { inspectFormAction, type InspectState } from "@/app/auto-actions/form-actions";

const STATUS: Record<string, [string, string]> = {
  ready: ["送信できます", "bg-emerald-100 text-emerald-800"],
  refused: ["営業お断り", "bg-rose-100 text-rose-800"],
  captcha: ["CAPTCHA あり", "bg-amber-100 text-amber-800"],
  unsupported: ["対応不可", "bg-slate-200 text-slate-700"],
  noform: ["フォームなし", "bg-slate-200 text-slate-700"],
  error: ["エラー", "bg-rose-100 text-rose-800"],
};

const ROLE_LABEL: Record<string, string> = {
  company: "会社名",
  companyKana: "会社名カナ",
  department: "部署",
  position: "役職",
  fullName: "氏名",
  lastName: "姓",
  firstName: "名",
  fullKana: "フリガナ",
  lastKana: "セイ",
  firstKana: "メイ",
  email: "メール",
  emailConfirm: "メール（確認）",
  phone: "電話",
  phone1: "電話1",
  phone2: "電話2",
  phone3: "電話3",
  fax: "FAX",
  zip: "郵便番号",
  zip1: "郵便番号1",
  zip2: "郵便番号2",
  pref: "都道府県",
  country: "国",
  city: "市区町村",
  address: "住所",
  building: "建物",
  fullAddress: "住所",
  url: "URL",
  subject: "件名",
  message: "本文",
  inquiryType: "問い合わせ種別",
  consent: "同意",
  howKnow: "知ったきっかけ",
  optout: "メルマガ等",
  unknown: "不明",
};

export function InspectPanel({ businesses }: { businesses: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<InspectState, FormData>(inspectFormAction, { url: "", businessId: "" });
  const r = state.result;
  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
      <div>
        <h2 className="text-base font-black text-slate-900">フォームを試す</h2>
        <p className="mt-1 text-xs text-slate-500">URL を入れると、フォームの検出・入力欄の割り当て・CAPTCHA・営業お断りの記載を確認します。入力も送信もしません。</p>
      </div>
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input name="url" defaultValue={state.url} placeholder="https://example.co.jp/contact/" className="min-w-[260px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" required />
        <select name="businessId" defaultValue={state.businessId} className="rounded-lg border border-slate-300 px-2 py-2 text-sm">
          <option value="">共通の送信者情報</option>
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <button disabled={pending} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          {pending ? "調べています…（最大1分半）" : "調べる"}
        </button>
      </form>
      {state.error && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{state.error}</p>}
      {r && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS[r.status]?.[1] ?? ""}`}>{STATUS[r.status]?.[0] ?? r.status}</span>
            <span className="text-slate-700">{r.detail}</span>
          </div>
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-slate-500">フォームのページ</dt>
            <dd className="break-all">
              <a href={r.formUrl} target="_blank" rel="noreferrer" className="text-sky-700 underline">
                {r.formUrl}
              </a>
              {r.hops.length > 1 && <span className="ml-1 text-slate-500">（{r.hops.length - 1}回リンクをたどりました）</span>}
            </dd>
            {r.formKind && (
              <>
                <dt className="text-slate-500">種類</dt>
                <dd>{r.formKind === "cf7" ? "Contact Form 7" : r.formKind === "mwwp" ? "MW WP Form" : "一般"}{r.frameUrl && r.frameUrl !== r.formUrl ? `（iframe: ${r.frameUrl}）` : ""}</dd>
              </>
            )}
            {r.submitButton && (
              <>
                <dt className="text-slate-500">送信ボタン</dt>
                <dd>「{r.submitButton}」</dd>
              </>
            )}
            {!!r.captcha?.length && (
              <>
                <dt className="text-slate-500">CAPTCHA</dt>
                <dd>{[...new Set(r.captcha.map((c) => c.detail))].join("・")}</dd>
              </>
            )}
            {r.refusal && (
              <>
                <dt className="text-slate-500">お断り文言</dt>
                <dd className="text-rose-700">「{r.refusal}」</dd>
              </>
            )}
          </dl>
          {r.fields.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-slate-500">
                    <th className="py-1 pr-2">欄（ページ上の表示）</th>
                    <th className="py-1 pr-2">必須</th>
                    <th className="py-1 pr-2">判定</th>
                    <th className="py-1 pr-2">入れる値</th>
                  </tr>
                </thead>
                <tbody>
                  {r.fields.map((f) => (
                    <tr key={f.key} className="border-b border-slate-100 align-top">
                      <td className="max-w-[16rem] py-1 pr-2">
                        {f.label || "（ラベルなし）"} <span className="text-slate-400">[{f.type}]</span>
                      </td>
                      <td className="py-1 pr-2">{f.required ? <span className="font-bold text-rose-600">必須</span> : "—"}</td>
                      <td className="py-1 pr-2">{ROLE_LABEL[f.role] ?? f.role}</td>
                      <td className="max-w-[20rem] whitespace-pre-wrap break-all py-1 pr-2">
                        {f.display || (f.required ? <span className="font-bold text-rose-600">入力できません</span> : <span className="text-slate-400">空欄のまま</span>)}
                        {f.source === "ai" && <span className="ml-1 rounded bg-violet-100 px-1 text-[10px] text-violet-700">AI</span>}
                        {f.note && <span className="ml-1 text-slate-500">（{f.note}）</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
