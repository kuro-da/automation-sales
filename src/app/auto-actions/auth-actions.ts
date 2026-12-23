"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, safeNextPath } from "@/lib/auth-edge";
import {
  clearLoginFailures,
  clientIp,
  cookieOptions,
  createSession,
  createUser,
  currentUser,
  deleteUser,
  destroySession,
  isHttps,
  isLocalRequest,
  loginBlocked,
  quickStartUser,
  localAdminUser,
  needsFirstUser,
  recordLoginFailure,
  requireAdmin,
  setUserPassword,
  verifyCredentials,
  type AuthUser,
  type Role,
} from "@/lib/auth";

export interface LoginState {
  error?: string;
}

const GENERIC_ERROR = "ユーザー名またはパスワードが違います。";

async function startSession(user: AuthUser): Promise<void> {
  const h = await headers();
  const s = await createSession(user, { ip: clientIp(h), userAgent: h.get("user-agent") ?? undefined });
  (await cookies()).set(SESSION_COOKIE, s.cookie, cookieOptions(isHttps(h), s.exp));
}

export async function quickStartAction(form: FormData): Promise<void> {
  const h = await headers();
  const user = quickStartUser(h);
  if (!user || h.get("origin") !== "http://" + h.get("host")) redirect("/login");
  await startSession(user);
  redirect(safeNextPath(form.get("next"), "/dashboard"));
}

/** このPC（localhost）から開いたときだけ、パスワードなしで既存の管理者として入る。社員用クラウドでは使えない */
export async function localAdminLoginAction(form: FormData): Promise<void> {
  const h = await headers();
  const ok = process.env.STAFF_CLOUD !== "1" && isLocalRequest(h) && h.get("origin") === "http://" + h.get("host");
  const user = ok ? localAdminUser() : null;
  if (!user) redirect("/login");
  await startSession(user);
  redirect(safeNextPath(form.get("next")));
}

export async function loginAction(_prev: LoginState | null, form: FormData): Promise<LoginState> {
  const username = String(form.get("username") ?? "").trim().slice(0, 100);
  const password = String(form.get("password") ?? "");
  const next = safeNextPath(form.get("next"));
  if (!username || !password) return { error: "ユーザー名とパスワードを入力してください。" };

  const ip = clientIp(await headers());
  if (loginBlocked(ip, username)) return { error: "ログインの試行が多すぎます。15分ほど待ってからやり直してください。" };

  const user = await verifyCredentials(username, password);
  if (!user) {
    recordLoginFailure(ip, username);
    return { error: GENERIC_ERROR };
  }
  clearLoginFailures(ip, username);
  await startSession(user);
  redirect(next);
}

/** 最初の管理者を作る（ユーザーが1人もいない＆このPCから開いているときだけ） */
export async function createFirstAdminAction(_prev: LoginState | null, form: FormData): Promise<LoginState> {
  if (!needsFirstUser()) return { error: "すでにユーザーがいます。ログインしてください。" };
  if (!isLocalRequest(await headers())) return { error: "最初の管理者は、サーバーのPC上で http://localhost から開いたときだけ作れます。" };
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("password2") ?? "")) return { error: "確認用パスワードが一致しません。" };
  let user: AuthUser;
  try {
    user = await createUser(String(form.get("username") ?? ""), password, "admin");
  } catch (e) {
    return { error: (e as Error).message };
  }
  await startSession(user);
  redirect(safeNextPath(form.get("next")));
}

export async function logoutAction(): Promise<void> {
  const jar = await cookies();
  await destroySession(jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}

/** サイドバーから定期的に呼ぶ: セッションの延長と、失効していたらログイン画面へ戻すための確認 */
export async function sessionPingAction(): Promise<{ username: string; role: Role } | null> {
  const u = await currentUser();
  return u ? { username: u.username, role: u.role } : null;
}

/* ------------------------------ ユーザー管理 ------------------------------ */

const back = (msg: string, ok = true): never => redirect(`/settings/users?${ok ? "ok" : "err"}=${encodeURIComponent(msg)}`);

export async function addUserAction(form: FormData): Promise<void> {
  await requireAdmin();
  const role: Role = form.get("role") === "admin" ? "admin" : "member";
  const username = String(form.get("username") ?? "");
  try {
    await createUser(username, String(form.get("password") ?? ""), role);
  } catch (e) {
    back((e as Error).message, false);
  }
  revalidatePath("/settings/users");
  back(`ユーザー「${username.trim()}」を追加しました。`);
}

export async function resetPasswordAction(form: FormData): Promise<void> {
  const me = await requireAdmin();
  const id = String(form.get("id") ?? "");
  try {
    await setUserPassword(id, String(form.get("password") ?? ""));
  } catch (e) {
    back((e as Error).message, false);
  }
  revalidatePath("/settings/users");
  // 自分のパスワードを変えた場合はセッションも消えるので、ログインし直し
  if (id === me.id) redirect("/login");
  back("パスワードを変更しました（そのユーザーはログインし直しになります）。");
}

export async function deleteUserAction(form: FormData): Promise<void> {
  const me = await requireAdmin();
  const id = String(form.get("id") ?? "");
  if (id === me.id) back("自分自身は削除できません。", false);
  try {
    deleteUser(id);
  } catch (e) {
    back((e as Error).message, false);
  }
  revalidatePath("/settings/users");
  back("ユーザーを削除しました。");
}
