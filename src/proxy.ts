/**
 * ログインの入口チェック（Next.js 16 の Proxy。旧 middleware）。
 *
 * Next.js のガイドどおり、ここは Cookie だけを見る「楽観チェック」:
 *   署名（HMAC-SHA256・AUTH_SECRET）と期限が正しいセッションCookieが無ければ
 *   - ページの GET → /login?next=元のURL へリダイレクト
 *   - API・POST（Server Action を含む）→ 401
 * DB のセッション確認（ログアウト・失効・ユーザー削除）は requireUser()（src/lib/auth.ts）で行う。
 * 公開パス（予約ページ・配信停止・LINE Webhook・静的ファイル・ログイン画面）は src/lib/auth-edge.ts の isPublicPath()。
 * 変更系リクエスト（POST 等）は Origin がこのサイトのときだけ通す（CSRF 対策。Server Action は Next.js 側でも確認）。
 */
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, isPublicPath, safeNextPath, sameOrigin, verifySessionCookie } from "@/lib/auth-edge";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (process.env.STAFF_CLOUD === "1") {
    const origin = request.headers.get("origin");
    const configured = process.env.APP_URL;
    if (!configured || !/^https:\/\/[a-z0-9.-]+$/.test(configured)
        || request.headers.get("host") !== configured.slice(8)
        || request.headers.get("x-forwarded-proto") !== "https"
        || (!SAFE_METHODS.has(request.method) && origin !== configured)) {
      return new NextResponse(null, { status: 403 });
    }
  }
  if (isPublicPath(pathname)) return NextResponse.next();

  const unsafe = !SAFE_METHODS.has(request.method);
  if (unsafe && !sameOrigin(request.headers.get("origin"), request.headers.get("host"), request.headers.get("x-forwarded-host"))) {
    return NextResponse.json({ error: "不正なリクエストです（Origin が一致しません）。" }, { status: 403 });
  }

  const session = await verifySessionCookie(request.cookies.get(SESSION_COOKIE)?.value);
  if (session) return NextResponse.next();

  const isApi = pathname === "/api" || pathname.startsWith("/api/");
  if (isApi || unsafe) {
    return NextResponse.json({ error: "ログインが必要です。" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  const next = safeNextPath(pathname + search, "");
  if (next && next !== "/") url.searchParams.set("next", next);
  return NextResponse.redirect(url);
}

export const config = {
  // 静的ファイル（_next/static・_next/image・favicon）以外のすべてで動かし、公開/非公開は isPublicPath() で判定する
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
