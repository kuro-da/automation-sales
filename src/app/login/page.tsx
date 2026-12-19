import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/auth-edge";
import { currentUser, isLocalRequest, needsFirstUser } from "@/lib/auth";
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
  const local = firstRun ? isLocalRequest(await headers()) : false;

  return (
    // サイドバー付きのレイアウトの上に全画面で重ねる
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-900 px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl bg-white p-7 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-violet-500 text-sm font-black text-white">MB</span>
          <div className="leading-tight">
            <p className="text-base font-black text-slate-900">営業ポータル</p>
            <p className="text-xs text-slate-500">{firstRun ? "最初の管理者を作成" : "ログインしてください"}</p>
          </div>
        </div>

        {firstRun && !local ? (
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
