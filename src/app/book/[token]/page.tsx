import type { Metadata } from "next";
import { availableSlots, groupByWeek, labelJst, loadContext, METHOD_LABEL } from "@/lib/auto/booking";
import { BookingForm } from "../BookingForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "日程のご予約",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** 社内ナビを覆い隠して、見込み客向けの単独ページとして見せる */
function Standalone({ children }: { children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-[1000] overflow-y-auto bg-slate-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">{children}</div>
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <Standalone>
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-black text-slate-900">{title}</h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">{body}</p>
      </div>
    </Standalone>
  );
}

export default async function BookPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const c = loadContext(token);
  if (!c.ok) {
    if (c.reason === "expired")
      return <Notice title="リンクの有効期限が切れています" body="お手数ですが、お送りしたメールにそのままご返信ください。担当者より日程をご案内します。" />;
    return <Notice title="ページを表示できません" body="リンクが正しくないか、ご予約情報が見つかりませんでした。お送りしたメールにご返信いただければ、担当者よりご連絡します。" />;
  }
  const { lead, business, rules, current } = c.ctx;
  if (!rules.enabled && !current)
    return <Notice title="現在オンライン予約を受け付けていません" body="お手数ですが、お送りしたメールにご返信ください。担当者より日程をご案内します。" />;

  const weeks = groupByWeek(availableSlots(business.id, { excludeLeadId: lead.id, rules })).map((w) => ({
    label: `${labelJst(w.weekStart)} の週`,
    days: w.days.map((d) => ({ date: d.date, label: labelJst(d.date), slots: d.slots.map((s) => ({ at: s.at, time: s.time })) })),
  }));

  return (
    <Standalone>
      <header className="mb-6">
        <p className="text-xs font-bold tracking-wide" style={{ color: business.hex }}>
          {business.sender}
        </p>
        <h1 className="mt-1 text-2xl font-black text-slate-900">{business.cta}</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          {lead.company}
          {lead.contactName ? ` ${lead.contactName} 様` : " ご担当者 様"}
          <br />
          ご都合のよい日時をお選びください（所要 約{rules.slotMinutes}分・日本時間）。送信するとその場で予約が確定し、確認メールをお送りします。
        </p>
      </header>

      {current && (
        <div className="mb-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
          <p className="text-sm font-bold text-emerald-900">
            ご予約済み：{current.scheduledAt ? labelJst(current.scheduledAt.slice(0, 16), true) : "日時は担当者より調整中です"}
          </p>
          <p className="mt-1 text-xs text-emerald-800">日程を変更する場合は、下から新しい日時を選んで送信してください（元のご予約は自動で取り消されます）。</p>
        </div>
      )}

      <BookingForm
        token={token}
        weeks={weeks}
        methods={rules.methods.map((m) => ({ value: m, label: METHOD_LABEL[m] }))}
        defaultContactName={lead.contactName}
        defaultPhone={lead.phone}
        hasCurrent={!!current}
        accent={business.hex}
      />

      <footer className="mt-10 border-t border-slate-200 pt-4 text-[11px] leading-relaxed text-slate-400">
        {business.sender}
        <br />
        このページはご案内メールの宛先の方専用です。心当たりがない場合はお手数ですが破棄してください。
      </footer>
    </Standalone>
  );
}
