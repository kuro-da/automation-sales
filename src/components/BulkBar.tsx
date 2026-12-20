"use client";

import { useEffect, useState } from "react";

/**
 * 配信キューの一括操作バー。チェックボックス（form={formId} の name="ids"）の数を数え、
 * 「表示中をすべて選ぶ」「選択を外す」と、承認／取り下げのボタンを出す。送信はサーバー側のフォーム。
 */
export function BulkBar({ formId }: { formId: string }) {
  const [n, setN] = useState(0);
  const [total, setTotal] = useState(0);

  const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="ids"][form="${formId}"]`));
  const recount = () => {
    const b = boxes();
    setTotal(b.length);
    setN(b.filter((x) => x.checked).length);
  };
  const setAll = (v: boolean) => {
    for (const b of boxes()) b.checked = v;
    recount();
  };

  useEffect(() => {
    recount();
    const on = (e: Event) => {
      const t = e.target as HTMLInputElement;
      if (t?.name === "ids" && t.getAttribute("form") === formId) recount();
    };
    document.addEventListener("change", on);
    return () => document.removeEventListener("change", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId]);

  if (total === 0) return null;
  const btn = "rounded-md px-3 py-1.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 shadow-md backdrop-blur">
      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
        <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={n > 0 && n === total} onChange={(e) => setAll(e.target.checked)} aria-label="表示中をすべて選ぶ" />
        表示中をすべて選ぶ
      </label>
      <span className="text-xs text-slate-500">{n} / {total}件 選択中</span>
      <div className="ml-auto flex gap-2">
        <button form={formId} name="status" value="approved" disabled={n === 0} className={`${btn} bg-brand-600 text-white hover:bg-brand-700`}>
          選択を承認（{n}）
        </button>
        <button
          form={formId}
          name="status"
          value="skipped"
          disabled={n === 0}
          onClick={(e) => {
            if (!confirm(`${n}件を取り下げます。よろしいですか？`)) e.preventDefault();
          }}
          className={`${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`}
        >
          選択を取り下げ
        </button>
      </div>
    </div>
  );
}
