import Link from "next/link";
import { sessionQueue, todaySessionStats } from "@/lib/auto/calls";
import { businessName } from "@/lib/auto/store";
import { getBusiness } from "@/lib/businesses";
import { hasApiKey } from "@/lib/anthropic";
import { CallSession } from "./CallSession";

export const dynamic = "force-dynamic";

export default async function CallSessionPage({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const { biz } = await searchParams;
  const businessId = biz && getBusiness(biz) ? biz : undefined;
  const queue = sessionQueue({ businessId, limit: 40 });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/calls" className="text-xs font-semibold text-slate-500 hover:underline">
          ← 架電リストへ
        </Link>
        <h1 className="text-xl font-black text-slate-900">架電セッション{businessId ? `（${businessName(businessId)}）` : ""}</h1>
      </div>
      <CallSession initialQueue={queue} businessId={businessId ?? ""} hasAi={hasApiKey()} today={todaySessionStats()} />
    </div>
  );
}
