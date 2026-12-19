"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { commitImportAction, previewImportAction, type PreviewResult } from "@/app/auto-actions/import-actions";

interface Props {
  stageId: string;
  filename: string;
  headers: string[];
  samples: string[];
  initialMapping: string[];
  initialBusinessId: string;
  initial: PreviewResult;
  fields: { key: string; label: string }[];
  businesses: { id: string; name: string }[];
}

const input =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100";

const STATUS_STYLE: Record<string, string> = {
  new: "bg-emerald-50 text-emerald-700",
  dup_existing: "bg-sky-50 text-sky-700",
  dup_file: "bg-indigo-50 text-indigo-700",
  invalid: "bg-rose-50 text-rose-700",
  no_contact: "bg-slate-100 text-slate-600",
};

export function MappingForm(p: Props) {
  const [mapping, setMapping] = useState<string[]>(p.initialMapping);
  const [businessId, setBusinessId] = useState(p.initialBusinessId);
  const [skipNoContact, setSkip] = useState(true);
  const [verified, setVerified] = useState<"yes" | "no">("no");
  const [autoStart, setAutoStart] = useState(true);
  const [source, setSource] = useState(p.filename.replace(/\.[^.]+$/, ""));
  const [preview, setPreview] = useState<PreviewResult>(p.initial);
  const [loading, startPreview] = useTransition();
  const [saving, startSave] = useTransition();
  const [error, setError] = useState("");
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      startPreview(async () => {
        const r = await previewImportAction({ stageId: p.stageId, businessId, mapping, skipNoContact });
        setPreview(r);
      });
    }, 200);
    return () => clearTimeout(t);
  }, [mapping, businessId, skipNoContact, p.stageId]);

  const c = preview.counts;
  const hasCompany = mapping.includes("company") || mapping.includes("contactName");
  const seen = new Map<string, number>();
  mapping.forEach((m) => {
    if (m && m !== "notes") seen.set(m, (seen.get(m) ?? 0) + 1);
  });
  const dupField = [...seen].filter(([, n]) => n > 1).map(([k]) => p.fields.find((f) => f.key === k)?.label ?? k);
  const rejectedHref = `/leads/import/s/${p.stageId}/rejected?biz=${encodeURIComponent(businessId)}&skip=${skipNoContact ? 1 : 0}&m=${encodeURIComponent(JSON.stringify(mapping))}`;
  const problemCount = c ? c.invalid + c.dup_existing + c.dup_file + c.no_contact + c.warnings : 0;

  function submit() {
    setError("");
    startSave(async () => {
      const r = await commitImportAction({ stageId: p.stageId, businessId, mapping, source, verified, skipNoContact, autoStart });
      if (r && !r.ok) setError(r.error);
    });
  }

  const tiles: [string, number, string][] = c
    ? [
        ["新規（取り込む）", c.new, "text-emerald-700"],
        ["重複（既存リード）", c.dup_existing, "text-sky-700"],
        ["重複（ファイル内）", c.dup_file, "text-indigo-700"],
        ["不備", c.invalid, "text-rose-700"],
        ["連絡先なし（除外）", c.no_contact, "text-slate-600"],
      ]
    : [];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-4 text-sm font-bold text-slate-800">2. 取り込み先とオプション</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-bold text-slate-600">
            取り込み先の事業
            <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} className={`${input} mt-1`}>
              {p.businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-slate-600">
            流入元のラベル
            <input value={source} onChange={(e) => setSource(e.target.value)} maxLength={100} placeholder="例: 購入リスト_飲食_大阪" className={`${input} mt-1`} />
          </label>
        </div>
        <div className="mt-4 space-y-3 text-sm text-slate-700">
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={skipNoContact} onChange={(e) => setSkip(e.target.checked)} className="mt-1" />
            <span>連絡先（電話・メール・URL・フォーム）が1つも無い行は取り込まない</span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={verified === "yes"} onChange={(e) => setVerified(e.target.checked ? "yes" : "no")} className="mt-1" />
            <span>
              信頼できるリスト（裏取り済みとして扱う）
              <span className="block text-xs text-slate-500">
                {verified === "yes"
                  ? "調査AIの確認を省いて、そのまま配信の対象にします。古い・誤った連絡先が混ざる購入リストでは使わないでください。"
                  : "オフ（推奨）: 調査AIが公式サイトで実在・連絡先を確認してから送信します。存在しない会社は自動で除外されます。"}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} className="mt-1" />
            <span>
              取り込み後すぐにシーケンスを開始（初回の下書きを作成）
              <span className="block text-xs text-slate-500">送信は従来どおり、検査・承認・送信設定（自動送信・MAIL_MODE）に従います。</span>
            </span>
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-1 text-sm font-bold text-slate-800">3. 列の割り当て</h2>
        <p className="mb-4 text-xs text-slate-500">
          見出しから自動で割り当てました。違っていれば選び直してください（「取り込まない」にした列は使いません。備考は複数列を結合します）。
        </p>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {p.headers.map((h, i) => (
            <label key={i} className="block min-w-0">
              <span className="flex items-baseline justify-between gap-2 text-xs font-bold text-slate-700">
                <span className="truncate">{h}</span>
                {mapping[i] && (
                  <span className="shrink-0 text-[10px] font-semibold text-brand-700">→ {p.fields.find((f) => f.key === mapping[i])?.label}</span>
                )}
              </span>
              <select
                value={mapping[i] ?? ""}
                onChange={(e) => {
                  const v = e.target.value;
                  setMapping((m) => m.map((x, j) => (j === i ? v : x)));
                }}
                className={`${input} mt-1 ${mapping[i] ? "" : "text-slate-400"}`}
              >
                <option value="">取り込まない</option>
                {p.fields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
              {p.samples[i] && <span className="mt-0.5 block truncate text-[11px] text-slate-400">例: {p.samples[i]}</span>}
            </label>
          ))}
        </div>
        {!hasCompany && <p className="mt-4 text-sm font-bold text-rose-700">「会社名」の列を割り当ててください。</p>}
        {dupField.length > 0 && (
          <p className="mt-2 text-xs text-amber-700">同じ項目が複数の列に割り当てられています（{dupField.join("・")}）。左の列の値を優先します。</p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <h2 className="text-sm font-bold text-slate-800">
            4. プレビュー {loading && <span className="ml-2 text-xs font-normal text-slate-400">更新中…</span>}
          </h2>
          {problemCount > 0 && (
            <a href={rejectedHref} className="text-xs font-bold text-brand-700 hover:underline">
              取り込まない行と理由をCSVで保存
            </a>
          )}
        </div>
        {preview.error && <p className="px-5 py-3 text-sm text-rose-700">{preview.error}</p>}
        {c && (
          <div className="grid grid-cols-2 gap-px bg-slate-100 sm:grid-cols-5">
            {tiles.map(([label, n, cls]) => (
              <div key={label} className="bg-white px-4 py-3">
                <div className="text-[11px] font-bold text-slate-500">{label}</div>
                <div className={`text-2xl font-black tabular-nums ${cls}`}>{n.toLocaleString()}</div>
              </div>
            ))}
          </div>
        )}
        {c && c.warnings > 0 && (
          <p className="border-t border-slate-100 px-5 py-2 text-xs text-amber-700">
            {c.warnings.toLocaleString()}行で一部の値（不正なメール・電話・URL）を外して取り込みます。内容は上のCSVで確認できます。
          </p>
        )}
        {preview.rows && (
          <div className="overflow-x-auto border-t border-slate-100">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-left font-bold text-slate-500">
                <tr>
                  <th className="px-3 py-2">行</th>
                  <th className="px-3 py-2">判定</th>
                  <th className="px-3 py-2">会社名</th>
                  <th className="px-3 py-2">担当</th>
                  <th className="px-3 py-2">電話</th>
                  <th className="px-3 py-2">メール</th>
                  <th className="px-3 py-2">サイト／フォーム</th>
                  <th className="px-3 py-2">地域</th>
                  <th className="px-3 py-2">業種</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {preview.rows.map((r) => (
                  <tr key={r.line} className="align-top">
                    <td className="px-3 py-2 tabular-nums text-slate-400">{r.line}</td>
                    <td className="px-3 py-2">
                      <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-bold ${STATUS_STYLE[r.status]}`}>{r.statusLabel}</span>
                      {[...r.reasons, ...r.warnings].map((x, i) => (
                        <div key={i} className="mt-1 max-w-[14rem] text-[10px] leading-snug text-slate-500">
                          {x}
                        </div>
                      ))}
                    </td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{r.company}</td>
                    <td className="px-3 py-2 text-slate-600">{r.contactName}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{r.phone}</td>
                    <td className="px-3 py-2 text-slate-600">{r.email}</td>
                    <td className="max-w-[14rem] truncate px-3 py-2 text-slate-600">{r.website || r.contactForm}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                      {r.area}
                      {r.city}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{r.type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {c && c.total > 20 && <p className="px-5 py-2 text-[11px] text-slate-400">先頭20行と、それ以降の問題のある行（最大10行）を表示しています。</p>}
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={submit}
          disabled={saving || loading || !hasCompany || !c || c.new === 0}
          className="rounded-lg bg-brand-600 px-8 py-3 text-sm font-bold text-white shadow hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? "取り込み中…" : c ? `${c.new.toLocaleString()}件を取り込む` : "取り込む"}
        </button>
        {error && <span className="text-sm font-bold text-rose-700">{error}</span>}
      </div>
    </div>
  );
}
