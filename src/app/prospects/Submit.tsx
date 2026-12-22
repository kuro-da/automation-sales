"use client";
import { useFormStatus } from "react-dom";

export function Submit({ children, disabled }: { children: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return <button disabled={pending || disabled} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-700 disabled:opacity-40">{pending ? "処理中…" : children}</button>;
}
