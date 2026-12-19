"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

const MAX = 10 * 1024 * 1024;

/** ファイルを /leads/import/upload に送り、サーバー側に保存された表のプレビューへ進む */
export function UploadForm() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [drag, setDrag] = useState(false);

  async function send(file: File) {
    setError("");
    setName(file.name);
    if (file.size > MAX) return setError("ファイルが大きすぎます（上限 10MB）。分けて取り込んでください");
    if (!/\.(csv|tsv|txt|xlsx)$/i.test(file.name)) return setError("CSV / TSV / Excel(.xlsx) ファイルを選んでください");
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/leads/import/upload", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { stageId?: string; error?: string };
      if (!res.ok || !data.stageId) throw new Error(data.error || "アップロードに失敗しました");
      router.push(`/leads/import/s/${data.stageId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div>
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f && !busy) void send(f);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition ${
          drag ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-slate-50 hover:border-brand-400 hover:bg-brand-50/40"
        } ${busy ? "pointer-events-none opacity-60" : ""}`}
      >
        <span className="text-3xl" aria-hidden>📄</span>
        <span className="text-sm font-bold text-slate-800">{busy ? `「${name}」を読み取り中…` : "ここにファイルをドロップ、またはクリックして選択"}</span>
        <span className="text-xs text-slate-500">CSV（Excel の Shift_JIS / UTF-8 どちらも可）・TSV・Excel(.xlsx)／最大 10MB・20,000行</span>
        <input
          ref={input}
          type="file"
          accept=".csv,.tsv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void send(f);
            e.target.value = "";
          }}
        />
      </label>
      {error && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{error}</p>}
    </div>
  );
}
