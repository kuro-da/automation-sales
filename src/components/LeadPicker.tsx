"use client";

import { useEffect, useRef, useState } from "react";

type Option = { id: string; label: string; businessId: string };

/**
 * リード選択（会社名などで検索して選ぶ）。全リードを <option> で埋め込まず、/api/leads/search に問い合わせる。
 * 選んだリードの ID を hidden の name（既定 leadId）でフォームに送る。
 */
export function LeadPicker({
  name = "leadId",
  required,
  placeholder = "会社名・担当・メールで検索",
  className = "",
  initial = null,
  query = {},
}: {
  name?: string;
  required?: boolean;
  placeholder?: string;
  className?: string;
  /** 最初から選んでおくリード */
  initial?: Option | null;
  /** 検索 API への追加条件（例: { line: "unlinked" }） */
  query?: Record<string, string>;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Option | null>(initial);
  const extra = new URLSearchParams(query).toString();
  const [opts, setOpts] = useState<Option[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await fetch(`/api/leads/search?q=${encodeURIComponent(q)}${extra ? "&" + extra : ""}`, { cache: "no-store" });
        const j = (await r.json()) as { leads?: Option[] };
        if (my === seq.current) setOpts(j.leads ?? []);
      } catch {
        if (my === seq.current) setOpts([]);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [q, open, extra]);

  return (
    <div className={`relative min-w-0 ${className}`}>
      <input type="hidden" name={name} value={picked?.id ?? ""} />
      <input
        ref={box}
        value={picked ? picked.label : q}
        required={required}
        placeholder={placeholder}
        onChange={(e) => {
          setPicked(null);
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800"
        aria-autocomplete="list"
        // 候補から選ばずに送信できないように（required のときは hidden 側が空なら入力欄をエラーにする）
        onInvalid={(e) => (e.currentTarget as HTMLInputElement).setCustomValidity("候補からリードを選んでください")}
        onInput={(e) => (e.currentTarget as HTMLInputElement).setCustomValidity("")}
        pattern={required && !picked ? "^$a" : undefined}
      />
      {open && !picked && (
        <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white text-sm shadow-lg">
          {loading && opts.length === 0 && <li className="px-3 py-2 text-xs text-slate-400">検索中…</li>}
          {!loading && opts.length === 0 && <li className="px-3 py-2 text-xs text-slate-400">該当するリードがありません</li>}
          {opts.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  box.current?.setCustomValidity("");
                  setPicked(o);
                  setOpen(false);
                }}
                className="block w-full px-3 py-1.5 text-left hover:bg-slate-50"
              >
                {o.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
