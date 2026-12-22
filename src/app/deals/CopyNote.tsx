"use client";
import { useState } from "react";

export function CopyNote({text}:{text:string}) {
  const [status, setStatus]=useState("文面をコピー");
  return <button type="button" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold" onClick={async()=>{
    try { await navigator.clipboard.writeText(text); setStatus("コピーしました"); }
    catch { setStatus("本文を選択してコピーしてください"); }
  }}>{status}</button>;
}
