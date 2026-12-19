"use client";

import { useActionState, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { goLiveAction, saveMailboxesAction, saveSetupSectionAction, testSetupSectionAction } from "../auto-actions/setup-actions";
import type { ActionState, FieldView, MailboxRow, SectionId } from "./fields";

/* ------------------------------ 共通の部品 ------------------------------ */

export type Level = "ok" | "warn" | "todo";

const CHIP: Record<Level, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-700",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  todo: "border-rose-200 bg-rose-50 text-rose-700",
};

export function Chip({ level, children }: { level: Level; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold ${CHIP[level]}`}>{children}</span>;
}

const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100";
const btnPrimary = "rounded-lg bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50";
const btnSecondary = "rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

function Result({ state }: { state: ActionState | null }) {
  if (!state) return null;
  return (
    <div className="space-y-2" aria-live="polite">
      <div className={`rounded-lg border px-3 py-2 text-sm font-medium ${state.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
        {state.message}
        {state.restart && state.restart.length > 0 && (
          <span className="mt-1 block text-xs font-bold text-rose-700">再起動が必要: {state.restart.join(", ")}（サーバーを止めて起動し直すと反映されます）</span>
        )}
      </div>
      {state.test && (
        <div className={`rounded-lg border px-3 py-2 text-sm ${state.test.ok ? "border-emerald-200 bg-white" : "border-rose-200 bg-rose-50"}`}>
          <p className={`font-bold ${state.test.ok ? "text-emerald-700" : "text-rose-700"}`}>
            {state.test.ok ? "テスト成功" : "テスト失敗"}: {state.test.message}
          </p>
          {state.test.lines && state.test.lines.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-slate-700">
              {state.test.lines.map((l, i) => (
                <li key={i} className="break-all">
                  {l}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** submit ボタン（intent）を含めて action を呼ぶ。React の自動フォームリセットで入力が消えないよう onSubmit で送る */
function useSubmit(action: (fd: FormData) => void) {
  const [, start] = useTransition();
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const sub = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (sub?.name) fd.set(sub.name, sub.value);
    start(() => action(fd));
  };
}

/* ------------------------------ 1項目 ------------------------------ */

function SecretInput({ f }: { f: FieldView }) {
  const [editing, setEditing] = useState(!f.secretSet);
  const [clear, setClear] = useState(false);
  if (!editing)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-700">{f.masked || "設定済み"}</span>
        <button type="button" className={btnSecondary} onClick={() => setEditing(true)}>
          変更する
        </button>
      </div>
    );
  return (
    <div className="space-y-1">
      <input
        type="password"
        name={f.key}
        autoComplete="new-password"
        placeholder={f.secretSet ? "新しい値（空欄なら今のまま）" : f.placeholder}
        className={inputCls}
        disabled={clear}
        spellCheck={false}
      />
      {f.secretSet && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <span>現在: {f.masked}</span>
          <label className="inline-flex items-center gap-1">
            <input type="checkbox" name={`${f.key}__clear`} value="1" checked={clear} onChange={(e) => setClear(e.target.checked)} />
            この値を消す
          </label>
          <button type="button" className="underline" onClick={() => setEditing(false)}>
            やめる
          </button>
        </div>
      )}
    </div>
  );
}

function SelectInput({ f, onValue }: { f: FieldView; onValue?: (v: string) => void }) {
  const known = (f.options ?? []).some((o) => o.value === f.value);
  const [v, setV] = useState(known || !f.allowCustom ? f.value : "__custom");
  return (
    <div className="space-y-1">
      <select
        name={f.key}
        value={v}
        onChange={(e) => {
          setV(e.target.value);
          onValue?.(e.target.value);
        }}
        className={inputCls}
      >
        {!known && !f.allowCustom && f.value && <option value={f.value}>{f.value}</option>}
        {(f.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {f.allowCustom && <option value="__custom">その他（直接入力）</option>}
      </select>
      {v === "__custom" && <input name={`${f.key}__custom`} defaultValue={known ? "" : f.value} placeholder="値を入力" className={inputCls} spellCheck={false} />}
    </div>
  );
}

function FieldInput({ f, onValue }: { f: FieldView; onValue?: (v: string) => void }) {
  let control: ReactNode;
  if (f.kind === "secret") control = <SecretInput f={f} />;
  else if (f.kind === "select") control = <SelectInput f={f} onValue={onValue} />;
  else if (f.kind === "bool")
    control = (
      <label className="inline-flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" name={f.key} defaultChecked={f.value === "true"} className="h-4 w-4 accent-brand-600" />
        ON
      </label>
    );
  else
    control = (
      <input
        name={f.key}
        type={f.kind === "number" ? "text" : f.kind}
        inputMode={f.kind === "number" ? "numeric" : undefined}
        defaultValue={f.value}
        placeholder={f.placeholder}
        className={inputCls}
        spellCheck={false}
      />
    );
  return (
    <div className={f.wide ? "sm:col-span-2" : ""}>
      <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-bold text-slate-700">
        {f.label}
        {f.required && <span className="text-rose-600">必須</span>}
        {f.restart && <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">再起動が必要</span>}
        <span className="font-mono text-[10px] font-normal text-slate-400">{f.key}</span>
      </label>
      {control}
      {f.help && <p className="mt-1 text-xs leading-relaxed text-slate-500">{f.help}</p>}
    </div>
  );
}

/* ------------------------------ セクション ------------------------------ */

const LIVE_CONFIRM: Record<string, { name: string; text: string; warn: string }> = {
  MAIL_MODE: {
    name: "confirm_live",
    text: "リード宛に実際に送信されることを理解しました",
    warn: "live にすると、承認済みのメールが見込み客へ実際に送られます（自動送信ONのとき自動で）。dry → test で数件確認してから切り替えてください。",
  },
  FORM_MODE: {
    name: "confirm_form_live",
    text: "相手サイトのフォームから実際に送信されることを理解しました",
    warn: "live にすると、相手企業の問い合わせフォームの送信ボタンを実際に押します。dry のスクリーンショットで入力内容を確認してからにしてください。",
  },
};

export function SectionForm({
  section,
  fields,
  footer,
  intro,
}: {
  section: SectionId;
  fields: FieldView[];
  footer?: { company: string; address: string; phone: string; extra: string };
  intro?: ReactNode;
}) {
  const [state, action, pending] = useActionState<ActionState | null, FormData>(saveSetupSectionAction, null);
  const onSubmit = useSubmit(action);
  const [modes, setModes] = useState<Record<string, string>>(() => Object.fromEntries(fields.filter((f) => /_MODE$/.test(f.key)).map((f) => [f.key, f.value])));
  const confirms = fields
    .filter((f) => /_MODE$/.test(f.key) && modes[f.key] === "live" && f.value !== "live")
    .map((f) => LIVE_CONFIRM[f.key] ?? { name: "confirm_line_live", text: `${f.key}=live で実際に送信されることを理解しました`, warn: `${f.key} を live にすると実際に送信されます。` });
  const mailMode = modes.MAIL_MODE;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="section" value={section} />
      {intro}
      {/* 保存に成功したら作り直して、保存後の値（秘密は伏せ字）を表示し直す */}
      <div key={state?.ok ? state.at : "init"} className="grid gap-4 sm:grid-cols-2">
        {footer && <FooterBuilder initial={footer} />}
        {fields.map((f) => (
          <FieldInput key={f.key} f={f} onValue={/_MODE$/.test(f.key) ? (v) => setModes((m) => ({ ...m, [f.key]: v })) : undefined} />
        ))}
      </div>
      {mailMode === "test" && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">test モード: すべてのメールがテスト宛先にだけ届きます（件名に本来の宛先が付きます）。見込み客には届きません。</p>}
      {mailMode === "dry" && section === "smtp" && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">dry モード: メールは送られず、記録だけ残ります（接続テストは可能）。</p>}
      {confirms.map((c) => (
        <div key={c.name} className="rounded-xl border-2 border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">
          <p className="font-bold">⚠ 本番送信の確認</p>
          <p className="mt-1 text-xs leading-relaxed">{c.warn}</p>
          <label className="mt-2 inline-flex items-center gap-2 text-sm font-bold">
            <input type="checkbox" name={c.name} value="1" className="h-4 w-4 accent-rose-600" />
            {c.text}
          </label>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" name="intent" value="save" disabled={pending} className={btnPrimary}>
          {pending ? "処理中…" : "保存"}
        </button>
        <button type="submit" name="intent" value="test" disabled={pending} className={btnSecondary}>
          保存してテスト
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}

/** 特定電子メール法の表示（会社名・住所・連絡先）→ MAIL_FOOTER（| 区切り） */
function FooterBuilder({ initial }: { initial: { company: string; address: string; phone: string; extra: string } }) {
  const [p, setP] = useState(initial);
  const set = (k: keyof typeof p) => (e: { target: { value: string } }) => setP((x) => ({ ...x, [k]: e.target.value }));
  const placeholder = /000-0000|住所をここに/.test(`${p.address}${p.phone}`);
  const preview = [p.company, p.address, p.phone, ...p.extra.split(/\r?\n/)].map((s) => s.trim()).filter(Boolean);
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
      <p className="text-xs font-bold text-slate-700">
        メール末尾の法定表示 <span className="text-rose-600">必須</span> <span className="font-mono text-[10px] font-normal text-slate-400">MAIL_FOOTER</span>
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <input name="footer_company" value={p.company} onChange={set("company")} placeholder="会社名（例: 株式会社メディアブレイン）" className={inputCls} />
        <input name="footer_address" value={p.address} onChange={set("address")} placeholder="住所（例: 〒409-3851 山梨県…）" className={inputCls} />
        <input name="footer_phone" value={p.phone} onChange={set("phone")} placeholder="電話（例: TEL 055-000-0000）" className={inputCls} />
      </div>
      <textarea name="footer_extra" value={p.extra} onChange={set("extra")} rows={2} placeholder="追加の行（任意・1行ずつ。例: 担当 山田 / https://…）" className={inputCls} />
      {placeholder && <p className="text-xs font-bold text-rose-700">見本の値のままです。実際の住所・電話番号に書き換えてください（未記載の営業メールは法令違反）。</p>}
      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3 text-xs text-slate-600">
        <p className="mb-1 font-bold text-slate-500">メール末尾のプレビュー</p>
        <p>――――――――――――――――――</p>
        <p>今後このようなご案内が不要な場合は、このメールに「配信停止」とご返信ください。以後お送りしません。</p>
        {preview.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------ テストだけ ------------------------------ */

export function TestButton({ section, id, label = "テスト" }: { section: string; id?: string; label?: string }) {
  const [state, action, pending] = useActionState<ActionState | null, FormData>(testSetupSectionAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="section" value={section} />
      {id && <input type="hidden" name="id" value={id} />}
      <button type="submit" disabled={pending} className={btnSecondary}>
        {pending ? "テスト中…" : label}
      </button>
      {state?.test && <Result state={{ ...state, message: state.test.ok ? "OK" : "失敗", ok: state.test.ok }} />}
    </form>
  );
}

/* ------------------------------ 送信ボックス（MAIL_ACCOUNTS） ------------------------------ */

const emptyRow = (): MailboxRow => ({
  origId: "",
  id: "",
  host: "",
  port: "587",
  secure: false,
  user: "",
  from: "",
  fromName: "",
  dailyMax: "50",
  warmupStart: "",
  passEnv: "",
  passSet: false,
  passMasked: "",
  newPass: "",
});

export function MailboxesEditor({ initial, error }: { initial: MailboxRow[]; error: string }) {
  const [rows, setRows] = useState<MailboxRow[]>(initial.map((r) => ({ ...r, newPass: "" })));
  const [state, action, pending] = useActionState<ActionState | null, FormData>(saveMailboxesAction, null);
  const onSubmit = useSubmit(action);
  // 保存できたら、サーバーから返った保存後の行（パスワードは伏せ字）に置き換える
  const [syncedAt, setSyncedAt] = useState(0);
  if (state?.ok && state.at !== syncedAt) {
    setSyncedAt(state.at);
    setRows(initial.map((r) => ({ ...r, newPass: "" })));
  }
  const upd =(i: number, patch: Partial<MailboxRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const small = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm";

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="rows" value={JSON.stringify(rows)} />
      {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
      {rows.length === 0 && <p className="text-sm text-slate-500">追加の送信ボックスはありません（#1 = 上の SMTP 設定だけで送ります）。</p>}
      {rows.map((r, i) => (
        <div key={i} className="rounded-xl border border-slate-200 p-3">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-bold text-slate-800">ボックス #{i + 2}</p>
            <button type="button" className="text-xs font-bold text-rose-600 hover:underline" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
              削除
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-4">
            <label className="text-xs text-slate-600">
              ID（英数字）
              <input className={small} value={r.id} onChange={(e) => upd(i, { id: e.target.value })} placeholder="b2" />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              SMTPサーバー
              <input className={small} value={r.host} onChange={(e) => upd(i, { host: e.target.value })} placeholder="smtp.example-sales.jp" />
            </label>
            <label className="text-xs text-slate-600">
              ポート / SSL
              <span className="flex items-center gap-2">
                <input className={small} value={r.port} onChange={(e) => upd(i, { port: e.target.value })} />
                <input type="checkbox" checked={r.secure} onChange={(e) => upd(i, { secure: e.target.checked })} title="SSL/TLS（465）" />
              </span>
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              ユーザー名
              <input className={small} value={r.user} onChange={(e) => upd(i, { user: e.target.value })} />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              パスワード {r.passSet && <span className="text-slate-400">（現在 {r.passMasked}・空欄なら今のまま）</span>}
              <input type="password" autoComplete="new-password" className={small} value={r.newPass ?? ""} onChange={(e) => upd(i, { newPass: e.target.value })} />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              送信元アドレス
              <input className={small} value={r.from} onChange={(e) => upd(i, { from: e.target.value })} placeholder="sales2@example-sales.jp" />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              送信者名（任意）
              <input className={small} value={r.fromName} onChange={(e) => upd(i, { fromName: e.target.value })} />
            </label>
            <label className="text-xs text-slate-600">
              1日の最大
              <input className={small} value={r.dailyMax} onChange={(e) => upd(i, { dailyMax: e.target.value })} />
            </label>
            <label className="text-xs text-slate-600">
              慣らし開始日
              <input className={small} value={r.warmupStart} onChange={(e) => upd(i, { warmupStart: e.target.value })} placeholder="空=自動 / off / 2026-12-21" />
            </label>
          </div>
          {r.origId && (
            <div className="mt-2">
              <TestButton section="mailboxes" id={r.origId} label="このボックスを接続テスト（保存済みの設定）" />
            </div>
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnSecondary} onClick={() => setRows((rs) => [...rs, emptyRow()])}>
          ＋ ボックスを追加
        </button>
        <button type="submit" name="intent" value="save" disabled={pending} className={btnPrimary}>
          {pending ? "処理中…" : "保存"}
        </button>
        <button type="submit" name="intent" value="test" disabled={pending} className={btnSecondary}>
          保存して全ボックスをテスト
        </button>
      </div>
      <p className="text-xs text-slate-500">パスワードは MAIL_ACCOUNTS（JSON）には書かず、ボックスごとの項目（MAIL_BOX_&lt;ID&gt;_PASS）に保存して passEnv で参照します。</p>
      <Result state={state} />
    </form>
  );
}

/* ------------------------------ 本番開始 ------------------------------ */

export function GoLiveForm({
  settings,
  mailMode,
  formMode,
  ready,
}: {
  settings: { autopilot: boolean; autoApprove: boolean; autoSend: boolean; runHour: number };
  mailMode: string;
  formMode: string;
  ready: boolean;
}) {
  const [state, action, pending] = useActionState<ActionState | null, FormData>(goLiveAction, null);
  const onSubmit = useSubmit(action);
  const [v, setV] = useState(settings);
  const live = mailMode === "live" || formMode === "live";
  const needsConfirm = live && v.autoSend && (!settings.autoSend || (v.autoApprove && !settings.autoApprove));
  const toggle = (k: "autopilot" | "autoApprove" | "autoSend", label: string, desc: string) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 hover:bg-slate-50">
      <input type="checkbox" name={k} checked={v[k]} onChange={(e) => setV((x) => ({ ...x, [k]: e.target.checked }))} className="mt-1 h-4 w-4 accent-brand-600" />
      <span>
        <span className="block text-sm font-bold text-slate-800">{label}</span>
        <span className="block text-xs leading-relaxed text-slate-500">{desc}</span>
      </span>
    </label>
  );
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        {toggle("autopilot", "毎日の自動実行", `毎日 ${settings.runHour}時（JST）以降に1回、発掘→文面→送信→受信を回します`)}
        {toggle("autoApprove", "自動承認", "検査に合格した文面を人の確認なしで承認します")}
        {toggle("autoSend", "自動送信", `承認済みの文面を送ります（メール: MAIL_MODE=${mailMode}・フォーム: FORM_MODE=${formMode}）`)}
      </div>
      {!ready && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">上のチェックに未設定（赤）が残っています。足りないまま始めると、一部の工程が止まったり送信されなかったりします。</p>}
      {live && v.autoSend ? (
        <div className="rounded-xl border-2 border-rose-400 bg-rose-50 p-4 text-sm text-rose-900">
          <p className="font-black">⚠ 本番送信になります</p>
          <p className="mt-1 text-xs leading-relaxed">
            {mailMode === "live" && "MAIL_MODE=live: 承認済みのメールが見込み客へ実際に送信されます（1日の上限まで）。"}
            {formMode === "live" && " FORM_MODE=live: 相手サイトの問い合わせフォームから実際に送信されます。"}
            {v.autoApprove && " 自動承認もONのため、人の確認を通らずに送られます。"}
            送信は取り消せません。
          </p>
          {needsConfirm && (
            <label className="mt-3 block text-xs font-bold">
              確認のため「本番開始」と入力してください
              <input name="confirm_text" autoComplete="off" className="mt-1 w-full rounded-lg border-2 border-rose-300 bg-white px-3 py-2 text-sm" placeholder="本番開始" />
            </label>
          )}
        </div>
      ) : (
        v.autoSend && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">今は MAIL_MODE={mailMode}・FORM_MODE={formMode} のため、見込み客へは実際には送られません（試運転）。</p>
      )}
      <button type="submit" disabled={pending} className={live && v.autoSend ? "rounded-lg bg-rose-600 px-5 py-2.5 text-sm font-black text-white hover:bg-rose-700 disabled:opacity-50" : btnPrimary}>
        {pending ? "保存中…" : live && v.autoSend ? "本番開始" : "この設定で保存"}
      </button>
      <Result state={state} />
    </form>
  );
}
