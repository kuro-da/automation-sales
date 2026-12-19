"use client";

import { useActionState, useState } from "react";
import { bookAction, cancelBookingAction, type BookState } from "../auto-actions/booking-actions";

type Week = { label: string; days: { date: string; label: string; slots: { at: string; time: string }[] }[] };

export function BookingForm(props: {
  token: string;
  weeks: Week[];
  methods: { value: string; label: string }[];
  defaultContactName: string;
  defaultPhone: string;
  hasCurrent: boolean;
  accent: string;
}) {
  const { token, weeks, methods, accent } = props;
  const [week, setWeek] = useState(0);
  const [at, setAt] = useState("");
  const [state, action, pending] = useActionState<BookState | null, FormData>(bookAction, null);
  const [cState, cancel, cPending] = useActionState<BookState | null, FormData>(cancelBookingAction, null);

  if (state?.ok) {
    return (
      <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center shadow-sm">
        <p className="text-3xl">✓</p>
        <h2 className="mt-2 text-xl font-black text-slate-900">ありがとうございます</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">{state.message}</p>
        <p className="mt-2 text-xs text-slate-500">確認メールをお送りしました（届かない場合は迷惑メールフォルダもご確認ください）。変更はこのページからいつでもできます。</p>
        <button type="button" onClick={() => location.reload()} className="mt-5 text-xs font-bold text-slate-500 underline">
          日程を変更する
        </button>
      </div>
    );
  }
  if (cState?.ok) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-lg font-black text-slate-900">{cState.message}</h2>
        <p className="mt-2 text-sm text-slate-600">改めてご予約いただく場合は、このページを再読み込みしてください。</p>
      </div>
    );
  }

  const w = weeks[week];
  return (
    <div className="space-y-6">
      <form action={action} className="space-y-6">
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="at" value={at} />

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={week === 0}
              onClick={() => setWeek((x) => x - 1)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold text-slate-700 disabled:opacity-30"
            >
              ← 前の週
            </button>
            <h2 className="text-sm font-bold text-slate-800">{w ? w.label : "日時を選ぶ"}</h2>
            <button
              type="button"
              disabled={week >= weeks.length - 1}
              onClick={() => setWeek((x) => x + 1)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold text-slate-700 disabled:opacity-30"
            >
              次の週 →
            </button>
          </div>
          {!w ? (
            <p className="py-6 text-center text-sm text-slate-500">現在ご予約いただける枠がありません。お手数ですが、メールにご返信ください。</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {w.days.map((d) => (
                <div key={d.date}>
                  <p className="mb-2 text-xs font-bold text-slate-600">{d.label}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {d.slots.map((s) => {
                      const on = at === s.at;
                      return (
                        <button
                          key={s.at}
                          type="button"
                          onClick={() => setAt(s.at)}
                          aria-pressed={on}
                          className={`rounded-lg border px-2.5 py-1.5 text-sm font-semibold tabular-nums ${on ? "text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}
                          style={on ? { backgroundColor: accent, borderColor: accent } : undefined}
                        >
                          {s.time}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          {methods.length > 1 ? (
            <fieldset>
              <legend className="mb-2 text-sm font-bold text-slate-800">ご希望の方法</legend>
              <div className="flex flex-wrap gap-4">
                {methods.map((m, i) => (
                  <label key={m.value} className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="radio" name="method" value={m.value} defaultChecked={i === 0} className="h-4 w-4" />
                    {m.label}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="text-sm text-slate-700">
              方法：<span className="font-bold">{methods[0]?.label}</span>
              <input type="hidden" name="method" value={methods[0]?.value ?? ""} />
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-slate-700">
              ご担当者名（任意）
              <input name="contactName" defaultValue={props.defaultContactName} maxLength={60} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-sm text-slate-700">
              お電話番号（任意）
              <input name="phone" type="tel" defaultValue={props.defaultPhone} maxLength={30} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
            </label>
          </div>
          <label className="block text-sm text-slate-700">
            ご質問・ご要望（任意）
            <textarea name="note" rows={3} maxLength={500} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />
          </label>
          <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
            <input type="checkbox" name="consent" className="mt-0.5 h-4 w-4" required />
            ご入力いただいた情報は、日程の調整とご連絡のためにのみ利用し、ご本人の同意なく第三者に提供しません。上記に同意します。
          </label>
        </section>

        {state && !state.ok && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{state.message}</div>}

        <button
          disabled={!at || pending}
          className="w-full rounded-xl px-6 py-3 text-base font-black text-white shadow disabled:opacity-40"
          style={{ backgroundColor: accent }}
        >
          {pending ? "送信中…" : at ? `この日時で${props.hasCurrent ? "変更する" : "予約する"}` : "日時を選んでください"}
        </button>
      </form>

      {props.hasCurrent && (
        <form action={cancel} className="text-center">
          <input type="hidden" name="token" value={token} />
          {cState && !cState.ok && <p className="mb-2 text-xs text-amber-800">{cState.message}</p>}
          <button
            disabled={cPending}
            onClick={(e) => {
              if (!confirm("現在のご予約を取り消しますか？")) e.preventDefault();
            }}
            className="text-xs font-bold text-slate-500 underline"
          >
            {cPending ? "処理中…" : "予約を取り消す"}
          </button>
        </form>
      )}
    </div>
  );
}
