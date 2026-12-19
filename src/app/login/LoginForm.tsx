"use client";

import { useActionState } from "react";
import { createFirstAdminAction, loginAction, type LoginState } from "@/app/auto-actions/auth-actions";

const input = "mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-200";

export function LoginForm({ mode, next }: { mode: "login" | "first"; next: string }) {
  const [state, action, pending] = useActionState<LoginState | null, FormData>(mode === "first" ? createFirstAdminAction : loginAction, null);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      {mode === "first" && (
        <p className="rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-slate-700">
          ユーザーがまだいません。このPCからだけ、最初の管理者を作成できます。2人目以降は「ユーザー管理」から追加します。
        </p>
      )}
      <label className="block text-sm font-semibold text-slate-700">
        ユーザー名
        <input name="username" autoComplete="username" required autoFocus className={input} />
      </label>
      <label className="block text-sm font-semibold text-slate-700">
        パスワード
        <input name="password" type="password" autoComplete={mode === "first" ? "new-password" : "current-password"} required className={input} />
      </label>
      {mode === "first" && (
        <label className="block text-sm font-semibold text-slate-700">
          パスワード（確認）
          <input name="password2" type="password" autoComplete="new-password" required className={input} />
          <span className="mt-1 block text-xs font-normal text-slate-500">10文字以上。</span>
        </label>
      )}
      {state?.error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">{state.error}</p>}
      <button type="submit" disabled={pending} className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-700 disabled:opacity-50">
        {pending ? "確認中…" : mode === "first" ? "管理者を作成してログイン" : "ログイン"}
      </button>
    </form>
  );
}
