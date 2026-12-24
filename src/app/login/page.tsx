import { localAdminLoginAction, quickStartAction } from "../auto-actions/auth-actions";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/auth-edge";
import { currentUser, isLocalRequest, localAdminUser, needsFirstUser, quickStartUser } from "@/lib/auth";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ログイン | 営業ポータル",
  robots: { index: false, follow: false },
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const sp = await searchParams;
  const next = safeNextPath(Array.isArray(sp.next) ? sp.next[0] : sp.next);
  if (await currentUser()) redirect(next);

  const firstRun = needsFirstUser();
  const h = await headers();
  const local = firstRun && isLocalRequest(h);
  const quick = local && quickStartUser(h);
  const adminQuick = !firstRun && process.env.STAFF_CLOUD !== "1" && isLocalRequest(h) ? localAdminUser() : null;

  return (
    // サイドバー付きのレイアウトの上に全画面で重ねる
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-900 px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl bg-white p-7 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-violet-500 text-sm font-black text-white">MB</span>
          <div className="leading-tight">
            <p className="text-base font-black text-slate-900">営業ポータル</p>
            <p className="text-xs text-slate-500">{quick ? "このPC専用のかんたんログイン" : firstRun ? "最初の管理者を作成" : "ログインしてください"}</p>
          </div>
        </div>

        <a href="/login/voyage/index.html" className="mb-5 block rounded-xl bg-slate-950 p-3 text-center font-bold text-amber-200">七福神の宝船　出航を見る →</a>

        {adminQuick && (
          <form action={localAdminLoginAction} className="mb-5">
            <input type="hidden" name="next" value={next} />
            <button type="submit" className="w-full rounded-xl bg-slate-900 px-5 py-4 text-base font-bold text-amber-200 shadow hover:bg-slate-800">
              ログインなしで入る →
            </button>
            <p className="mt-1.5 text-center text-xs text-slate-500">このPCから開いたときだけ表示（{adminQuick.username} として入ります）</p>
          </form>
        )}
        {quick ? (
          <>
            <form action={quickStartAction}>
              <input type="hidden" name="next" value={sp.next ? next : "/dashboard"} />
              <button className="w-full rounded-xl bg-slate-900 px-5 py-4 text-base font-bold text-amber-200 shadow hover:bg-slate-800">
                このPCですぐ始める →
              </button>
            </form>
            <p className="mt-3 text-xs leading-5 text-slate-600">このPCを使う人はパスワードなしで管理者として入れます。管理者を登録すると、このボタンは無効になります。</p>
            <details className="mt-5 border-t pt-4">
              <summary className="mb-3 cursor-pointer text-sm font-bold text-slate-700">管理者を登録してパスワードで保護する</summary>
              <LoginForm mode="first" next={next} />
            </details>
          </>
        ) : firstRun && !local ? (
          <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900">
            <p className="font-bold">まだユーザーが登録されていません。</p>
            <p className="mt-1">
              最初の管理者は、サーバーのPC上のブラウザで <code className="rounded bg-white px-1">http://localhost:{process.env.PORT || 4322}/login</code> を開いて作成してください。
              または <code className="rounded bg-white px-1">.env.local</code> に ADMIN_USER と ADMIN_PASSWORD_HASH を設定してください。
            </p>
          </div>
        ) : (
          <LoginForm mode={firstRun ? "first" : "login"} next={next} />
        )}
      </div>
    </div>
  );
}
