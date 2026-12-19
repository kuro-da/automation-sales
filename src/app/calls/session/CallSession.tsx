"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CachedScript, SessionLead } from "@/lib/auto/calls";
import { callScriptAction, sessionLogCallAction, sessionQueueAction } from "../../auto-actions/inbox-actions";

type Outcome = "appointment" | "callback" | "materials" | "absent" | "rejected" | "invalid";

const OUTCOMES: { key: string; value: Outcome; label: string; tone: string; needsDate?: boolean }[] = [
  { key: "1", value: "appointment", label: "アポ獲得", tone: "bg-emerald-600 text-white", needsDate: true },
  { key: "2", value: "callback", label: "再架電", tone: "bg-amber-500 text-white", needsDate: true },
  { key: "3", value: "materials", label: "資料送付", tone: "bg-sky-600 text-white" },
  { key: "4", value: "absent", label: "不在", tone: "bg-slate-500 text-white" },
  { key: "5", value: "rejected", label: "不要", tone: "bg-rose-600 text-white" },
  { key: "6", value: "invalid", label: "番号違い", tone: "bg-zinc-800 text-white" },
];

const CONNECTED: Outcome[] = ["appointment", "callback", "materials", "rejected"];

interface Counters {
  calls: number;
  connects: number;
  appointments: number;
  materials: number;
  elapsedMs: number; // 一時停止までに積み上げた時間
}

const ZERO: Counters = { calls: 0, connects: 0, appointments: 0, materials: 0, elapsedMs: 0 };
const STORE_KEY = () => `call-session:${new Date().toLocaleDateString("ja-JP")}`;

function pad(n: number) {
  return String(n).padStart(2, "0");
}
function fmtTimer(ms: number) {
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  return h ? `${h}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}` : `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}
function localInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function addBusinessDays(n: number, hour: number) {
  const d = new Date();
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  d.setHours(hour, 0, 0, 0);
  return d;
}
function fmtDate(iso: string) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CallSession({
  initialQueue,
  businessId,
  hasAi,
  today,
}: {
  initialQueue: SessionLead[];
  businessId: string;
  hasAi: boolean;
  today: { calls: number; connects: number; appointments: number };
}) {
  const [queue, setQueue] = useState<SessionLead[]>(initialQueue);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState("");
  const [when, setWhen] = useState("");
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [log, setLog] = useState<{ company: string; text: string; ok: boolean }[]>([]);
  const [counters, setCounters] = useState<Counters>(ZERO);
  const [sinceLoad, setSinceLoad] = useState({ calls: 0, appointments: 0 });
  const [runningSince, setRunningSince] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [scripts, setScripts] = useState<Record<string, CachedScript | null>>({});
  const [scriptErr, setScriptErr] = useState<Record<string, string>>({});
  const [view, setView] = useState<"ai" | "template">(hasAi ? "ai" : "template");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const whenRef = useRef<HTMLInputElement>(null);
  const telRef = useRef<HTMLAnchorElement>(null);
  const savingRef = useRef(false);
  const requested = useRef<Set<string>>(new Set());

  // セッション数値は同じ日のうちはタブを閉じても残す（読めない環境では無視）
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(STORE_KEY());
      if (raw) setCounters({ ...ZERO, ...JSON.parse(raw) });
    } catch {}
    setRunningSince(Date.now());
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY(), JSON.stringify(counters));
    } catch {}
  }, [counters]);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const elapsed = counters.elapsedMs + (runningSince ? Date.now() - runningSince : 0);
  void tick;
  const perHour = elapsed > 60_000 ? (counters.calls / (elapsed / 3_600_000)).toFixed(1) : "—";

  const pending = useMemo(() => queue.filter((q) => !done.has(q.outboxId)), [queue, done]);
  const current = useMemo(() => {
    const fresh = pending.filter((q) => !skipped.includes(q.outboxId));
    if (fresh.length) return fresh[0];
    for (const id of skipped) {
      const hit = pending.find((q) => q.outboxId === id);
      if (hit) return hit;
    }
    return null;
  }, [pending, skipped]);
  const upNext = useMemo(() => pending.filter((q) => q.outboxId !== current?.outboxId).slice(0, 5), [pending, current]);

  // AIスクリプト: 今のリードと次のリードを先読み（生成はリードごとに1回、サーバ側でキャッシュ）
  useEffect(() => {
    if (!hasAi) return;
    const targets = [current, upNext[0]].filter(Boolean) as SessionLead[];
    for (const t of targets) {
      const id = t.brief.leadId;
      if (t.aiScript || requested.current.has(id)) continue;
      requested.current.add(id);
      callScriptAction(id)
        .then((r) => {
          setScripts((m) => ({ ...m, [id]: r.script }));
          if (r.error) setScriptErr((m) => ({ ...m, [id]: r.error! }));
        })
        .catch((e) => setScriptErr((m) => ({ ...m, [id]: String(e?.message ?? e) })));
    }
  }, [current, upNext, hasAi]);

  const resetForm = () => {
    setOutcome(null);
    setNote("");
    setWhen("");
  };

  const choose = useCallback((o: Outcome) => {
    setOutcome(o);
    if (OUTCOMES.find((x) => x.value === o)?.needsDate) setTimeout(() => whenRef.current?.focus(), 0);
  }, []);

  const save = useCallback(async () => {
    if (!current || !outcome || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const target = current;
    try {
      const r = await sessionLogCallAction({ outboxId: target.outboxId, outcome, note, scheduledAt: when || null });
      if (r.ok || r.duplicate) {
        setDone((s) => new Set(s).add(target.outboxId));
        setSkipped((s) => s.filter((x) => x !== target.outboxId));
      }
      if (r.ok) {
        setCounters((c) => ({
          ...c,
          calls: c.calls + 1,
          connects: c.connects + (CONNECTED.includes(outcome) ? 1 : 0),
          appointments: c.appointments + (outcome === "appointment" ? 1 : 0),
          materials: c.materials + (outcome === "materials" ? 1 : 0),
        }));
        setSinceLoad((x) => ({ calls: x.calls + 1, appointments: x.appointments + (outcome === "appointment" ? 1 : 0) }));
        resetForm();
      }
      setFlash({ ok: r.ok, text: r.message });
      setLog((l) => [{ company: target.brief.company, text: r.message, ok: r.ok }, ...l].slice(0, 30));
      // 約束の時刻が来た再架電などを拾うため、毎回キューを取り直す
      sessionQueueAction(businessId || undefined)
        .then((q) => setQueue(q))
        .catch(() => {});
    } catch (e) {
      setFlash({ ok: false, text: `保存できませんでした: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [current, outcome, note, when, businessId]);

  const skip = useCallback(() => {
    if (!current) return;
    setSkipped((s) => [...s.filter((x) => x !== current.outboxId), current.outboxId]);
    resetForm();
  }, [current]);

  const togglePause = () => {
    if (runningSince) {
      setCounters((c) => ({ ...c, elapsedMs: c.elapsedMs + (Date.now() - runningSince) }));
      setRunningSince(null);
    } else setRunningSince(Date.now());
  };

  const resetSession = () => {
    if (!confirm("このセッションの数値（件数・タイマー）をリセットしますか？記録済みの架電は消えません。")) return;
    setCounters(ZERO);
    setRunningSince(Date.now());
    setLog([]);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void save();
        return;
      }
      if (typing) {
        if (e.key === "Escape") el?.blur();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const o = OUTCOMES.find((x) => x.key === e.key);
      if (o) {
        e.preventDefault();
        choose(o.value);
      } else if (e.key === "Enter") {
        e.preventDefault();
        void save();
      } else if (e.key === "c" || e.key === "C") {
        telRef.current?.click();
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        noteRef.current?.focus();
      } else if (e.key === "s" || e.key === "S") {
        skip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, skip, choose]);

  const quick = useMemo(() => {
    const t = new Date();
    const out: { label: string; v: string }[] = [];
    if (t.getHours() < 15 && t.getDay() !== 0 && t.getDay() !== 6) {
      const d = new Date(t);
      d.setHours(16, 0, 0, 0);
      out.push({ label: "今日16:00", v: localInput(d) });
    }
    out.push({ label: "翌営業日10:00", v: localInput(addBusinessDays(1, 10)) });
    out.push({ label: "翌営業日14:00", v: localInput(addBusinessDays(1, 14)) });
    out.push({ label: "2営業日後10:00", v: localInput(addBusinessDays(2, 10)) });
    out.push({ label: "1週間後10:00", v: localInput(addBusinessDays(5, 10)) });
    return out;
  }, []);

  const b = current?.brief;
  const ai = current ? (current.aiScript ?? scripts[current.brief.leadId] ?? null) : null;
  const aiLoading = hasAi && current && !ai && !scriptErr[current.brief.leadId];
  const tel = b?.phone.replace(/[^\d+]/g, "") ?? "";
  const sel = OUTCOMES.find((o) => o.value === outcome);
  const connectRate = counters.calls ? Math.round((counters.connects / counters.calls) * 100) : 0;

  return (
    <div className="space-y-4">
      {/* 数値バー */}
      <section className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <Num label="タイマー" value={fmtTimer(elapsed)} accent={runningSince ? "text-slate-900" : "text-slate-400"} />
        <Num label="架電" value={counters.calls} />
        <Num label="接続" value={`${counters.connects}（${connectRate}%）`} />
        <Num label="アポ" value={counters.appointments} accent="text-emerald-600" />
        <Num label="件/時" value={perHour} />
        <Num label="残り" value={pending.length} accent={pending.length ? "text-amber-600" : undefined} />
      </section>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <button onClick={togglePause} className="rounded-lg bg-white px-3 py-1 font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
          {runningSince ? "⏸ 一時停止" : "▶ 再開"}
        </button>
        <button onClick={resetSession} className="rounded-lg bg-white px-3 py-1 font-semibold text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50">
          数値リセット
        </button>
        <span>今日の全体: 架電 {today.calls + sinceLoad.calls}・アポ {today.appointments + sinceLoad.appointments}</span>
        <span className="ml-auto">キー: 1〜6 結果／Enter 保存して次へ／C 発信／N メモ／S 後回し／Esc 入力欄を抜ける</span>
      </div>

      {flash && (
        <p className={`rounded-xl px-4 py-2 text-sm font-semibold ${flash.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{flash.text}</p>
      )}

      {!current || !b ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-lg font-black text-slate-800">今掛ける架電はすべて終わりました 🎉</p>
          <p className="mt-1 text-sm text-slate-500">
            このセッション: 架電 {counters.calls}・接続 {counters.connects}・アポ {counters.appointments}・資料送付 {counters.materials}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              onClick={() => sessionQueueAction(businessId || undefined).then(setQueue)}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700"
            >
              キューを再読み込み
            </button>
            <Link href="/calls" className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-slate-700 ring-1 ring-slate-300">
              架電リストへ
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1.05fr_1fr]">
          {/* 左: ブリーフと発信 */}
          <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {b.rank && <span className="rounded bg-slate-900 px-2 py-0.5 font-black text-white">RANK {b.rank}</span>}
              <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{b.businessName}</span>
              {current.reasons.map((r) => (
                <span key={r} className="rounded bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                  {r}
                </span>
              ))}
              {b.verified === "no" && <span className="rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-700">公式確認前</span>}
              <span className="ml-auto font-mono text-slate-400">{current.stepKey}</span>
            </div>
            <div>
              <Link href={`/leads/${b.leadId}`} target="_blank" className="text-2xl font-black text-slate-900 hover:underline">
                {b.company}
              </Link>
              <div className="mt-1 flex flex-wrap gap-x-3 text-sm text-slate-600">
                {b.contactName && <span>担当: {b.contactName}</span>}
                {b.department && <span>部署: {b.department}</span>}
                {b.type && <span>{b.type}</span>}
                {b.area && <span>{b.area}</span>}
                {b.website && (
                  <a href={b.website} target="_blank" rel="noreferrer" className="text-sky-700 hover:underline">
                    サイト ↗
                  </a>
                )}
              </div>
            </div>
            <a
              ref={telRef}
              href={`tel:${tel}`}
              className="flex items-center justify-center gap-3 rounded-2xl bg-emerald-600 px-6 py-5 text-2xl font-black text-white shadow-lg hover:bg-emerald-700"
            >
              ☎ {b.phone} <span className="text-sm font-semibold opacity-80">（C）</span>
            </a>
            <div
              className={`rounded-xl px-3 py-2 text-sm ${
                b.window.fitNow === 2 ? "bg-emerald-50 text-emerald-800" : b.window.fitNow === 1 ? "bg-slate-50 text-slate-700" : "bg-rose-50 text-rose-700"
              }`}
            >
              つながりやすい時間: <b>{b.window.label}</b>
              {b.window.fitNow === 2 ? "（今がちょうど良い）" : b.window.fitNow === 0 ? "（今は時間外）" : ""}
            </div>
            {b.fit.length > 0 && (
              <div>
                <h3 className="text-xs font-bold text-slate-500">なぜこの会社か</h3>
                <ul className="mt-1 space-y-1 text-sm text-slate-700">
                  {b.fit.map((f) => (
                    <li key={f}>・{f}</li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h3 className="text-xs font-bold text-slate-500">
                これまでの接触（架電 {b.attempts.calls}回{b.attempts.absentStreak ? `・連続不在 ${b.attempts.absentStreak}回` : ""}）
              </h3>
              {b.touches.length ? (
                <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
                  {b.touches.map((t, i) => (
                    <li key={i}>
                      <span className="font-mono text-slate-400">{fmtDate(t.at)}</span> {t.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-xs text-slate-400">接触履歴なし（初めての電話）</p>
              )}
            </div>
            {b.guardrails.length > 0 && <p className="text-[11px] text-slate-500">守ること: {b.guardrails.join("／")}</p>}
          </section>

          {/* 右: 台本と結果 */}
          <section className="space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <button onClick={() => setView("ai")} className={`rounded-full px-3 py-1 ${view === "ai" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}>
                  AIスクリプト
                </button>
                <button onClick={() => setView("template")} className={`rounded-full px-3 py-1 ${view === "template" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}>
                  標準の台本
                </button>
              </div>
              {view === "ai" ? (
                ai ? (
                  <ScriptView s={ai} />
                ) : (
                  <p className="mt-3 text-sm text-slate-500">
                    {!hasAi
                      ? "APIキー未設定のためAIスクリプトは使えません。標準の台本をご利用ください。"
                      : aiLoading
                        ? "この会社向けのスクリプトを作成中…（1社1回だけ作成し、以後は保存されたものを表示）"
                        : `作成できませんでした: ${scriptErr[b.leadId] ?? ""}`}
                  </p>
                )
              ) : (
                <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-700">{current.templateScript}</pre>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="grid grid-cols-3 gap-2">
                {OUTCOMES.map((o) => (
                  <button
                    key={o.value}
                    onClick={() => choose(o.value)}
                    className={`rounded-xl px-2 py-3 text-sm font-black transition ${
                      outcome === o.value ? `${o.tone} ring-4 ring-offset-1 ring-slate-300` : "bg-slate-50 text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    <span className="mr-1 rounded bg-black/10 px-1.5 font-mono">{o.key}</span>
                    {o.label}
                  </button>
                ))}
              </div>
              {(sel?.needsDate || outcome === "materials") && (
                <div className="mt-3">
                  <label className="text-[11px] font-semibold text-slate-500">
                    {outcome === "appointment" ? "アポの日時" : outcome === "callback" ? "再架電の日時（空なら翌営業日のつながりやすい時間）" : "フォロー架電の日時（空なら3営業日後）"}
                    <input
                      ref={whenRef}
                      type="datetime-local"
                      value={when}
                      onChange={(e) => setWhen(e.target.value)}
                      className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    />
                  </label>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {quick.map((q) => (
                      <button key={q.v} type="button" onClick={() => setWhen(q.v)} className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-200">
                        {q.label}
                      </button>
                    ))}
                  </div>
                  {outcome === "appointment" && !when && <p className="mt-1 text-[11px] text-amber-700">日時が未定でも登録できます（確認メールは「あらためて調整」の文面になります）。</p>}
                </div>
              )}
              <textarea
                ref={noteRef}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="メモ（N）例: 総務の佐藤様、来週なら可／他社と比較中"
                className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => void save()}
                  disabled={!outcome || saving}
                  className="flex-1 rounded-xl bg-slate-900 px-4 py-3 text-base font-black text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {saving ? "保存中…" : `保存して次へ（Enter）${sel ? `：${sel.label}` : ""}`}
                </button>
                <button onClick={skip} className="rounded-xl bg-white px-4 py-3 text-sm font-bold text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50">
                  後回し（S）
                </button>
              </div>
              {outcome === "materials" && <p className="mt-2 text-[11px] text-slate-500">お礼＋予約リンクのメールを下書きします（レビュー合格後に送信）。メールが無い会社はフォームで送ります。</p>}
              {outcome === "appointment" && <p className="mt-2 text-[11px] text-slate-500">アポ管理に計上し、日時の確認メールを下書きします。</p>}
              {outcome === "invalid" && <p className="mt-2 text-[11px] text-slate-500">電話番号を無効にし、この会社の架電タスクを取り下げます（メール・フォームは継続）。</p>}
            </div>
          </section>
        </div>
      )}

      {(upNext.length > 0 || log.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {upNext.length > 0 && (
            <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
              <h3 className="text-xs font-bold text-slate-500">この後の予定</h3>
              <ol className="mt-1 space-y-1">
                {upNext.map((q) => (
                  <li key={q.outboxId} className="flex gap-2 text-slate-700">
                    <span className="w-8 shrink-0 font-mono text-xs text-slate-400">{q.brief.rank || "-"}</span>
                    <span className="truncate">{q.brief.company}</span>
                    <span className="ml-auto shrink-0 text-xs text-slate-400">{q.reasons.slice(0, 2).join("・")}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {log.length > 0 && (
            <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
              <h3 className="text-xs font-bold text-slate-500">このセッションの記録</h3>
              <ul className="mt-1 max-h-48 space-y-1 overflow-auto text-xs">
                {log.map((l, i) => (
                  <li key={i} className={l.ok ? "text-slate-700" : "text-rose-600"}>
                    {l.text}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function Num({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm">
      <div className="text-[11px] font-semibold text-slate-500">{label}</div>
      <div className={`text-xl font-black tabular-nums ${accent ?? "text-slate-900"}`}>{value}</div>
    </div>
  );
}

function ScriptView({ s }: { s: CachedScript }) {
  const sc = s.script;
  return (
    <div className="mt-3 space-y-3 text-sm leading-relaxed text-slate-800">
      {s.warnings.length > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">要確認（そのまま読まない）: {s.warnings.join("／")}</p>
      )}
      <Block title="第一声（30秒）">{sc.opener}</Block>
      <div>
        <h4 className="text-xs font-bold text-slate-500">ヒアリング</h4>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5">
          {sc.questions.map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ol>
      </div>
      <div>
        <h4 className="text-xs font-bold text-slate-500">切り返し</h4>
        <ul className="mt-1 space-y-1.5">
          {sc.objections.map((o, i) => (
            <li key={i}>
              <span className="font-semibold text-rose-700">「{o.objection}」</span>
              <br />→ {o.rebuttal}
            </li>
          ))}
        </ul>
      </div>
      <Block title={`クロージング（${sc.dates.join(" / ")}）`}>{sc.closing}</Block>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="text-xs font-bold text-slate-500">{title}</h4>
      <p className="mt-1 whitespace-pre-wrap">{children}</p>
    </div>
  );
}
