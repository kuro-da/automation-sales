import Link from "next/link";

/** 一覧のページ送り（?page=）。params は現在の絞り込み（空の値は URL に含めない）。 */
export function Pager({
  basePath,
  params = {},
  page,
  perPage,
  total,
}: {
  basePath: string;
  params?: Record<string, string | undefined>;
  page: number;
  perPage: number;
  total: number;
}) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages <= 1) return null;
  const href = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return `${basePath}${s ? "?" + s : ""}`;
  };
  const from = (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  const near = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const cls = (on: boolean) => `rounded-md px-2.5 py-1 ${on ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`;
  return (
    <nav className="flex flex-wrap items-center gap-1.5 text-xs font-semibold" aria-label="ページ送り">
      <span className="mr-2 text-slate-500">
        {total.toLocaleString()} 件中 {from.toLocaleString()}〜{to.toLocaleString()} 件
      </span>
      {page > 1 && (
        <Link href={href(page - 1)} className={cls(false)}>
          ← 前へ
        </Link>
      )}
      {near.map((p, i) => (
        <span key={p} className="flex items-center gap-1.5">
          {i > 0 && p - near[i - 1] > 1 && <span className="text-slate-400">…</span>}
          <Link href={href(p)} className={cls(p === page)} aria-current={p === page ? "page" : undefined}>
            {p}
          </Link>
        </span>
      ))}
      {page < pages && (
        <Link href={href(page + 1)} className={cls(false)}>
          次へ →
        </Link>
      )}
    </nav>
  );
}

/** ?page= を 1 以上の整数に（ページ数を超えたら最後のページ）。 */
export function pageParam(raw: string | undefined, total: number, perPage: number): { page: number; offset: number } {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const n = Math.floor(Number(raw));
  const page = Number.isFinite(n) && n >= 1 ? Math.min(n, pages) : 1;
  return { page, offset: (page - 1) * perPage };
}
