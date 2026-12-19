import type { Metadata } from "next";
import { PageHeader } from "@/components/badges";
import { Flash } from "@/components/Flash";
import { listUsers, PASSWORD_MIN, requireUser } from "@/lib/auth";
import { addUserAction, deleteUserAction, resetPasswordAction } from "@/app/auto-actions/auth-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ユーザー管理 | 営業ポータル",
  robots: { index: false, follow: false },
};

const input = "rounded-lg border border-slate-300 px-3 py-1.5 text-sm";
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "—");

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const me = await requireUser();
  const sp = await searchParams;

  if (me.role !== "admin") {
    return (
      <div className="space-y-6">
        <PageHeader title="ユーザー管理" />
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">この画面は管理者だけが使えます。</p>
      </div>
    );
  }

  const users = listUsers();
  return (
    <div className="space-y-6">
      <PageHeader title="ユーザー管理" desc="ログインできる人の追加・パスワード再設定・削除。パスワードを変えるとその人は全端末でログアウトします。" />
      <Flash msg={sp.ok} />
      <Flash msg={sp.err} ok={false} />

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-4 py-2">ユーザー名</th>
              <th className="px-4 py-2">権限</th>
              <th className="px-4 py-2">最終ログイン</th>
              <th className="px-4 py-2">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-semibold text-slate-900">
                  {u.username}
                  {u.id === me.id && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">あなた</span>}
                </td>
                <td className="px-4 py-3">{u.role === "admin" ? "管理者" : "メンバー"}</td>
                <td className="px-4 py-3 text-slate-500">{u.fromEnv ? "—" : fmt(u.lastLoginAt)}</td>
                <td className="px-4 py-3">
                  {u.fromEnv ? (
                    <span className="text-xs text-slate-500">環境変数（ADMIN_USER）の管理者。変更は .env.local で。</span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <form action={resetPasswordAction} className="flex items-center gap-1">
                        <input type="hidden" name="id" value={u.id} />
                        <input name="password" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} placeholder="新しいパスワード" className={`${input} w-40`} />
                        <button className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">再設定</button>
                      </form>
                      {u.id !== me.id && (
                        <form action={deleteUserAction}>
                          <input type="hidden" name="id" value={u.id} />
                          <button className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">削除</button>
                        </form>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-base font-black text-slate-900">ユーザーを追加</h2>
        <form action={addUserAction} className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold text-slate-600">
            ユーザー名
            <input name="username" required autoComplete="off" pattern="[A-Za-z0-9._@\-]{3,64}" className={`${input} mt-1 block w-48`} />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            パスワード（{PASSWORD_MIN}文字以上）
            <input name="password" type="password" required minLength={PASSWORD_MIN} autoComplete="new-password" className={`${input} mt-1 block w-48`} />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            権限
            <select name="role" className={`${input} mt-1 block`}>
              <option value="member">メンバー</option>
              <option value="admin">管理者</option>
            </select>
          </label>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">追加</button>
        </form>
      </section>
    </div>
  );
}
