import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/badges";
import { BUSINESSES } from "@/lib/businesses";
import { getMailConfig } from "@/lib/mailer";
import { formConfig } from "@/lib/auto/formsender";
import { lineConfig } from "@/lib/auto/line";
import { readiness, type CheckLevel } from "@/lib/auto/readiness";
import { getSettings, GOAL_LABEL, goalHasOrders, type GoalType } from "@/lib/auto/store";
import { Callout, Checklist, Flow, H3, L, ScreenCard, Section, Steps, Table, WhoChip } from "./parts";
import { NAV_SCREENS, SUB_SCREENS } from "./screens";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "使い方ガイド | 営業ポータル",
  robots: { index: false, follow: false },
};

/** 目次（id は各章のアンカー） */
const TOC: [string, string][] = [
  ["about", "このアプリでできること"],
  ["goal", "ゴール（何を成果とするか）"],
  ["start", "はじめにやること（1回だけ）"],
  ["daily", "毎日やること（10分）"],
  ["weekly", "毎週やること"],
  ["screens", "画面ごとの説明"],
  ["other-apps", "アポを他のアプリで管理する"],
  ["safety", "勝手に送られないための安全装置"],
  ["faq", "困ったとき（よくある質問）"],
  ["words", "用語集"],
];

/** 各ゴールで「成果」に数えるもの */
const GOAL_COUNTS: Record<GoalType, string> = {
  appointment: "アポ（予約ページ・返信・架電・手動で登録したもの。キャンセルは除く）",
  reservation: "予約（予約ページなどで入った予約。数え方はアポと同じ）",
  order: "注文（「注文」画面に記録されたもの。手入力・注文サイトからの自動取り込み）",
  both: "注文とアポの両方（注文が主、ヒアリングのアポが従）",
};

const MARK: Record<CheckLevel, { mark: string; cls: string; text: string }> = {
  ok: { mark: "✓", cls: "bg-emerald-100 text-emerald-700", text: "OK" },
  warn: { mark: "!", cls: "bg-amber-100 text-amber-700", text: "注意" },
  todo: { mark: "×", cls: "bg-rose-100 text-rose-700", text: "未設定" },
};

const FLOW = [
  { title: "候補を集める", sub: "AI発掘（Webで探す）・リスト取り込み", who: "both" as const },
  { title: "調べる", sub: "AIが公式サイトで実在・連絡先を確認し A/B/C を付ける", who: "auto" as const },
  { title: "文面を作る", sub: "相手ごとにAIが下書き", who: "auto" as const },
  { title: "検査", sub: "法令・禁止事項・数字の根拠をチェック。自動承認OFFなら人が承認", who: "both" as const },
  { title: "送る", sub: "メール・問い合わせフォーム・LINE（架電は人）", who: "both" as const },
  { title: "返信・予約・注文", sub: "AIが返信を仕分け。相手が予約ページで日時を選ぶ", who: "auto" as const },
  { title: "アポ/注文を記録", sub: "自動登録＋電話・手入力の分は人が記録", who: "both" as const },
  { title: "リマインド", sub: "前日18時・1時間前にお知らせ", who: "auto" as const },
  { title: "分析して改善", sub: "A/Bテスト・学習で次の候補と文面を良くする", who: "both" as const },
];

export default function GuidePage() {
  const r = readiness();
  const s = getSettings();
  const mail = getMailConfig();
  const form = formConfig();
  const line = lineConfig();
  const biz = BUSINESSES.filter((b) => !b.draft);

  return (
    <div className="space-y-6">
      <PageHeader
        title="使い方ガイド"
        desc="営業オートパイロットの使い方を、専門用語なしで説明します。印刷・共有用の同じ内容は docs/使い方ガイド.md にあります。"
      />

      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-6">
        {/* 目次 */}
        <nav aria-label="目次" className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:sticky lg:top-6 lg:mb-0 lg:self-start">
          <p className="mb-2 text-xs font-black tracking-wider text-slate-400">目次</p>
          <ol className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-1">
            {TOC.map(([id, label], i) => (
              <li key={id}>
                <a href={`#${id}`} className="block rounded-md px-2 py-1 text-slate-700 hover:bg-slate-100 hover:text-brand-700">
                  {i + 1}. {label}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0 space-y-6">
          {/* 1 */}
          <Section id="about" n={1} title="このアプリでできること">
            <p>
              このアプリは、営業の「候補探し → 連絡 → 返事の仕分け → アポや注文の記録」を、AIが毎日まとめて進める道具です。
              AIは、候補の会社を探し、公式サイトで確かめ、相手ごとの文面を作り、検査してから、メール・問い合わせフォーム・LINEで送ります。
              返事が来たら内容を読み取り、アポ・注文・配信停止などに振り分けます。電話をかけることと、最後の判断は人が行います。
            </p>
            <Flow steps={FLOW} />
            <div className="flex flex-wrap gap-3 text-xs text-slate-500">
              <span className="flex items-center gap-1"><WhoChip who="auto" /> AIが自動で行う</span>
              <span className="flex items-center gap-1"><WhoChip who="human" /> 人が行う</span>
              <span className="flex items-center gap-1"><WhoChip who="both" /> 自動＋人（設定や場面による）</span>
            </div>
            <H3>人の手が必要なところ</H3>
            <ul className="list-disc space-y-1 pl-5">
              <li><b>電話（架電）</b>は人がかけます。AIは電話する相手の順番と、話す内容のメモ（台本）を用意します。</li>
              <li><b>LINEの最初のつながり</b>は、相手に友だち追加と連携コードの送信をしてもらう必要があります。つながった相手にだけ自動で送れます。</li>
              <li><b>承認</b>：「自動承認」をOFFにしている間は、人が<L href="/outbox">配信キュー</L>で承認した文面だけが送られます。</li>
              <li><b>アポの結果</b>（実施済み・不在など）と、電話で受けた注文の記録は人が入力します。</li>
            </ul>
          </Section>

          {/* 2 */}
          <Section id="goal" n={2} title="ゴール（何を成果とするか）" lead="事業ごとに「何が取れたら成功か」を決めます。AIはこのゴールに合わせて、文面に入れるリンクや1日に必要な件数を変えます。">
            <Table
              head={["ゴールの種類", "成果として数えるもの"]}
              rows={(Object.keys(GOAL_LABEL) as GoalType[]).map((g) => [<b key={g}>{GOAL_LABEL[g]}</b>, GOAL_COUNTS[g]])}
            />
            <H3>今の設定（各事業のゴール）</H3>
            <Table
              head={["事業", "対象", "ゴール", "お客様へのお願い（CTA）", "成果の呼び名", "月間目標", "注文URL・価格表URL"]}
              rows={biz.map((b) => {
                const t = s.targets[b.id];
                const orders = goalHasOrders(t?.goal);
                const urls = !orders ? "—" : t?.orderUrl.trim() || t?.priceListUrl.trim() ? "入力済み" : <span className="font-bold text-rose-700">未入力（リンクは出ません）</span>;
                const target =
                  t?.goal === "order"
                    ? `注文 ${t.monthlyOrders}件`
                    : t?.goal === "both"
                      ? `アポ ${t.monthlyAppointments}件・注文 ${t.monthlyOrders}件`
                      : `${t?.goal === "reservation" ? "予約" : "アポ"} ${t?.monthlyAppointments ?? 0}件`;
                return [
                  <span key="n" className="whitespace-nowrap font-semibold">
                    <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: b.hex }} />
                    {b.name}
                  </span>,
                  t?.enabled ? "ON" : <span className="text-slate-400">OFF</span>,
                  <b key="g">{GOAL_LABEL[t?.goal ?? "appointment"]}</b>,
                  b.cta,
                  t?.conversionLabel || "—",
                  target,
                  urls,
                ];
              })}
            />
            <ul className="list-disc space-y-1 pl-5">
              <li>月間目標の初期値は、<b>各事業 50件</b>、<b>グループ全体 200件</b>です（今の全体目標：<b>{s.groupMonthlyTarget}件</b>）。</li>
              <li>全体の目標は<b>アポ（予約）の合計</b>で数えます。注文は別に数えて、司令室に「今月の注文」として出ます。</li>
              <li>ゴールが「注文」「注文＋アポ」の事業は、<b>注文URLか価格表URLを入れたときだけ</b>、文面に注文・価格表のリンクが入ります。入れていない間は、代わりに予約ページのリンクが入ります。</li>
              <li>変更は <L href="/autopilot/settings">目標・自動化の設定</L> の「事業ごとの目標」で行い、最後に「保存」を押します。</li>
            </ul>
            <Callout kind="ヒント">注文・価格表のリンクは、開かれた回数も数えます。司令室の各事業カードに「価格表を開いた ○回・注文サイトを開いた ○回」と出ます。</Callout>
          </Section>

          {/* 3 */}
          <Section id="start" n={3} title="はじめにやること（1回だけ）" lead="上から順に進めてください。下の「今の設定の状態」が全部 ✓ になれば準備完了です。">
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="mb-3 text-sm font-black text-slate-800">
                今の設定の状態
                <span className={`ml-2 rounded-full px-2.5 py-0.5 text-xs ${r.ready ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                  {r.ready ? "必須の設定は完了" : `必須の未設定 ${r.todo}件`}
                </span>
              </p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {r.checks.map((c) => (
                  <li key={c.key} className="flex gap-2 text-sm">
                    <span title={MARK[c.level].text} className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-black ${MARK[c.level].cls}`}>
                      {MARK[c.level].mark}
                    </span>
                    <span className="min-w-0">
                      {c.href ? (
                        <Link href={c.href} className="font-semibold text-slate-800 hover:underline">
                          {c.label}
                        </Link>
                      ) : (
                        <span className="font-semibold text-slate-800">{c.label}</span>
                      )}
                      <span className="block break-words text-xs text-slate-500">{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-slate-400">✓ = OK　! = 注意（なくても動くが、あると良い）　× = 必須の未設定</p>
            </div>

            <Steps
              items={[
                { title: "管理者を作る", href: "/login", linkLabel: "ログイン画面", body: <>まだ誰も登録されていないときは、サーバーのパソコンで開くと「最初の管理者を作成」が出ます。パスワードは10文字以上です。スタッフは後で <L href="/settings/users">ユーザー管理</L> から追加します。</> },
                { title: "本番設定を入力する", href: "/setup", linkLabel: "本番設定", body: <>上から順に、AI（APIキー）・会社情報と法定表示・メール送信（SMTP）・返信の受信（IMAP）・フォーム送信者情報・公開URL・LINE を入れます。各項目の「保存してテスト」で確かめます。「再起動が必要」と出た項目は、アプリを起動し直すと反映されます。</> },
                { title: "ゴールと注文URLを決める", href: "/autopilot/settings", linkLabel: "目標・自動化の設定", body: <>対象にする事業にチェックを入れ、月間目標・発掘エリア・ゴールを決めます。注文がゴールの事業は、注文URLか価格表URLを入れます。</> },
                { title: "予約の受付時間を決める", href: "/autopilot/booking", linkLabel: "予約ページの受付枠", body: <>事業ごとに受付曜日・時間・1枠の長さ・休業日を入れて「保存」します。「テスト用リンクを作る」で相手から見える画面を確かめられます。</> },
                { title: "候補を入れる", href: "/leads/import", linkLabel: "リスト一括取り込み", body: <>手持ちのリスト（CSV・Excel）があれば取り込みます。無くても、AIが設定したエリアから毎日候補を探します（AI発掘）。</> },
                { title: "まずは dry で1サイクル動かす", href: "/autopilot", linkLabel: "司令室", body: <>「今すぐ1サイクル実行」を押します。dry のままなら<b>だれにも送られません</b>。AIが候補を探し、調べ、文面を作り、検査するところまで確かめられます。</> },
                { title: "結果を見る", href: "/outbox", linkLabel: "配信キュー", body: <>司令室の「実行ログ」と、配信キューの下書きを読みます。文面が変なら直して保存します（人が直した文面はAIが上書きしません）。</> },
                { title: "本番を始める", href: "/setup", linkLabel: "本番設定の「本番開始」", body: <>送信モードを live にし、「本番開始」で「毎日の自動実行」「自動送信」をONにします（必要なら「自動承認」も）。確認のため「本番開始」と文字で入力します。</> },
                { title: "設定画面に鍵をかける", body: <>設定が終わったら、.env.local に <code className="rounded bg-slate-100 px-1">SETUP_LOCKED=1</code> と書いてアプリを再起動します。設定を変えるときだけ一時的に外します。</> },
              ]}
            />
            <Callout kind="大事">
              live にして「自動送信」をONにすると、<b>見込み客へ本当に送られます。送ったものは取り消せません。</b>
              必ず dry で文面を確かめ、次に test（自分宛てだけに届く）で見え方を確かめてから live にしてください。
            </Callout>
            <H3>送信モード（dry / test / live）</H3>
            <Table
              head={["モード", "どうなるか", "今の設定"]}
              rows={[
                [<b key="d">dry（ドライ）</b>, "送らずに記録だけ。最初はこれです（初期値）。", ""],
                [<b key="t">test（テスト）</b>, "メールは MAIL_TEST_TO に書いた自分のアドレスにだけ届きます（メールのみ）。", ""],
                [<b key="l">live（本番）</b>, "見込み客へ実際に送ります。「自動送信」ON のときだけ動きます。", ""],
              ].map((row, i) =>
                i === 0
                  ? [row[0], row[1], <span key="now" className="text-xs">メール {mail.mode}・フォーム {form.mode}・LINE {line.mode}</span>]
                  : row,
              )}
            />
            <p className="text-sm text-slate-500">
              メールは MAIL_MODE、問い合わせフォームは FORM_MODE、LINE は LINE_MODE で別々に決まります（フォームと LINE は dry と live のみ）。どれも <L href="/setup">本番設定</L> から変えられます。
            </p>
          </Section>

          {/* 4 */}
          <Section id="daily" n={4} title="毎日やること（10分）" lead="朝いちばんに、上から順に見てください。">
            <Checklist
              items={[
                { href: "/autopilot", label: "司令室で進み具合を見る", body: "今月の実績と月末見込み、「順調・要注意・遅れ」、本番稼働チェックに赤（×）が無いかを見ます。" },
                { href: "/outbox", label: "承認待ちを片付ける（自動承認OFFのとき）", body: "下書きを読んで「承認」します。おかしな文面は直すか取り下げます。" },
                { href: "/calls/session", label: "電話をかける（架電セッション）", body: "キー 1 アポ獲得／2 再架電／3 資料送付／4 不在／5 不要／6 番号違い。Enter で保存して次の相手へ。アポ獲得はそのままアポに数えられます。" },
                { href: "/inbox", label: "受信箱の未処理を見る", body: "「未処理」「リード未特定」を確認します。電話やLINEで受けた返事は「返信を貼り付けて登録」に貼り付けます。" },
                { href: "/appointments", label: "終わったアポの結果を記録する", body: "赤い「結果を記録」の印が付いたアポに、「実施済み」「不在・すっぽかし」「キャンセル」のどれかを押します。「不在・すっぽかし」にすると日程を取り直す下書きが自動で作られます。" },
                { href: "/orders", label: "注文を記録する", body: "電話やメールで受けた注文は「注文を記録」で入れます。「注文希望の返信」が出ていたら、注文を確かめて記録します。" },
              ]}
            />
            <Callout kind="ヒント">司令室の「架電/日」は人が担当する件数です。ここが多いときは、電話の時間を多めに取ってください。</Callout>
          </Section>

          {/* 5 */}
          <Section id="weekly" n={5} title="毎週やること">
            <Checklist
              items={[
                { href: "/reports/weekly", label: "週次レポートを読む", body: "先週のアポ、今月の累計と目標、月末見込み、要対応を見ます。REPORT_TO を設定すると毎週月曜8時にメールで届きます。" },
                { href: "/analytics", label: "営業分析を見る", body: "どの段階で止まっているか（ファネル）、どの業種・地域がアポにつながっているかを見ます。" },
                { href: "/autopilot/experiments", label: "A/Bテストの結果を見る", body: "勝っている書き方を確かめます。自動で確定されますが、人が「この案で確定」を押すこともできます。" },
                { href: "/autopilot/mailboxes", label: "送信元メールの状態を見る", body: "「本日自動停止」「失敗」が無いか、SPF・DKIM・DMARC がそろっているかを見ます。" },
              ]}
            />
            <Callout kind="注意">バックアップは毎日自動で data\backups に作られますが、パソコンが壊れると一緒に消えます。週に1回は最新のファイルを USBメモリや社内NAS などにコピーしてください。</Callout>
          </Section>

          {/* 6 */}
          <Section id="screens" n={6} title="画面ごとの説明" lead="左のメニューにある画面と、その中の大事な画面です。">
            <H3>左のメニュー</H3>
            <div className="grid gap-3 md:grid-cols-2">
              {NAV_SCREENS.map((x) => (
                <ScreenCard key={x.href} {...x} />
              ))}
            </div>
            <H3>司令室から開く画面</H3>
            <div className="grid gap-3 md:grid-cols-2">
              {SUB_SCREENS.map((x) => (
                <ScreenCard key={x.href} {...x} />
              ))}
            </div>
          </Section>

          {/* 7 */}
          <Section id="other-apps" n={7} title="アポを他のアプリで管理する" lead="アポはこのアプリの外でも見られます。設定はすべて「外部連携（カレンダー・通知）」の画面にあります。">
            <Table
              head={["やりたいこと", "方法", "どこで"]}
              rows={[
                ["Google・Outlook・iPhone のカレンダーに表示", "画面の購読URLを各カレンダーに登録します。手順も画面に書いてあります。", <L key="a" href="/autopilot/integrations-out">外部連携</L>],
                ["Excel で一覧にする", "期間と事業を選んで Excel / CSV を書き出します。", <L key="b" href="/autopilot/integrations-out">外部連携</L>],
                ["チャットに通知", "Slack・Chatwork・Google Chat・Teams に、アポの獲得・日程変更・キャンセルなどを知らせます。毎朝「今日のアポ一覧」も送れます。", <L key="c" href="/autopilot/integrations-out">外部連携</L>],
                ["自社の別アプリへ送る", "Webhook でアポのできごとを自動で送ります（Zapier・Make・kintone・Salesforce など）。JSONの例と署名の確かめ方は画面にあります。", <L key="d" href="/autopilot/integrations-out">外部連携</L>],
                ["注文サイトの注文を取り込む", "注文サイトから /api/orders/webhook へ送ると、自動で注文に記録されます。注文リンクの ref で相手を特定します。", <L key="e" href="/orders">注文</L>],
              ]}
            />
            <Callout kind="注意">
              Google カレンダーなどは、購読したカレンダーを<b>数時間〜1日おき</b>にしか読み直しません。すぐ知りたいときはチャット通知か Excel 書き出しを使ってください。
              また、購読URLを知っている人は誰でもアポを見られます。漏れたら「URLを再発行」を押してください。
            </Callout>
            <Callout kind="ヒント">
              カレンダーを社外のサービス（Google など）から読ませるには、公開URL（APP_URL）の設定が必要です。通知は NOTIFY_MODE=live にするまで送られません（記録だけ）。「テスト送信」は設定に関係なく1通送ります。
            </Callout>
            <p>お手持ちの別アプリと直接つなぐ設定は、アプリが決まり次第追加できます。</p>
          </Section>

          {/* 8 */}
          <Section id="safety" n={8} title="勝手に送られないための安全装置" lead="次の仕組みは、アプリの中で必ず守られます。">
            <ul className="space-y-2">
              {[
                ["最初は送らない設定", `送信モードの初期値は dry（記録だけ）、「自動送信」「自動承認」「毎日の自動実行」の初期値は OFF です。今は 自動送信 ${s.autoSend ? "ON" : "OFF"}・自動承認 ${s.autoApprove ? "ON" : "OFF"}・メール ${mail.mode}。`],
                ["二重のスイッチ", "メールが実際に届くのは、MAIL_MODE=live と「自動送信」ON の両方がそろったときだけ。フォームは FORM_MODE=live、LINE は LINE_MODE=live も必要です。"],
                ["本番開始の確認", "本番設定で live のまま自動送信をONにするときは、「本番開始」と文字で入力しないと保存できません。"],
                ["検査に合格したものだけ", "送る前に、宛先・配信停止・未確認の情報・根拠のない数字・言い切り表現・文の長さなどを検査します。今の文面で合格していないものは送りません。"],
                ["調べる前の候補には送らない", "AIが公式サイトで確かめる前の候補は、検査に合格しないので自動では送られません。実在しないと分かった候補にも送りません。"],
                ["配信停止・お断りを守る", "配信停止を希望した相手には送りません。フォームは「営業お断り」の記載や CAPTCHA（ロボット確認）があるサイトには送らず、電話に回します。同じ事業から同じサイトへフォームを2回送ることもしません。"],
                ["1日の上限と慣らし運転", `メールは1日の上限まで（今は ${mail.dailyLimit} 通）。新しい送信元は少ない通数から少しずつ増やします。フォームは1日30件・LINEは1日200件が初期値です。失敗が続いた送信元はその日自動で止まります。`],
                ["人が直した文面は上書きしない", "AIが清書している間に人が直したり承認したりした文面は、AIが書き換えません。"],
                ["重複アポは数えない", "同じ相手に予定中のアポがある、または30日以内に登録済みのときは、新しいアポとして数えません。同じ注文番号の注文も二重には数えません。"],
                ["LINE はつながった相手だけ", "友だち追加と連携が済んだ相手にだけ送ります。ブロックされた相手には送りません。"],
                ["ログインが必要", "画面はすべてログインが必要です。外から開けるのは予約ページ・配信停止・注文リンクなど、お客様に必要な部分だけです。設定画面はサーバーのパソコンからしか開けません。"],
              ].map(([t, d]) => (
                <li key={t} className="flex gap-3 rounded-xl border border-slate-200 px-4 py-3 text-sm">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-emerald-600 text-[11px] font-black text-white">✓</span>
                  <span>
                    <b className="text-slate-900">{t}</b>
                    <span className="block text-slate-600">{d}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Section>

          {/* 9 */}
          <Section id="faq" n={9} title="困ったとき（よくある質問）">
            <div className="space-y-3">
              {[
                ["画面が開かない", <>アプリ（サーバー）が止まっている可能性があります。docs/運用ガイド.md の「起動と停止」「困ったとき」の手順で、状態の確認と起動をしてください。</>],
                ["メールが送られない", <>次を順に確かめます。① MAIL_MODE が live か（<L href="/setup">本番設定</L>）② 「自動送信」が ON か（<L href="/autopilot/settings">設定</L>）③ 自動承認OFFのとき、<L href="/outbox">配信キュー</L>で承認したか ④ 今日の上限に達していないか ⑤ 送信元が「停止中」「本日自動停止」になっていないか（<L href="/autopilot/mailboxes">送信元メールボックス</L>）。</>],
                ["AIが動かない（文面がテンプレのまま）", <>APIキーが入っているか <L href="/setup">本番設定</L> で「AIをテスト」を押して確かめます。入れた直後はアプリの再起動が必要なことがあります。</>],
                ["予約ページが社外から開けない", <>公開URL（APP_URL）が社外から届くURLになっているか、トンネルが動いているかを確かめます。手順は docs/運用ガイド.md の「外部に公開する」にあります。</>],
                ["データのバックアップと戻し方", <>毎日自動で data\backups に保存されます（14日分＋8週分）。手動は <code className="rounded bg-slate-100 px-1">npm run backup</code>。戻し方は docs/運用ガイド.md の「バックアップと復元」の手順どおりに行ってください。</>],
                ["GitHub とパソコンの役割は？", <>プログラム（コード）は GitHub にあります。<b>お客様のデータと設定はこのパソコンの data フォルダと .env.local にだけ</b>あります。この2つは GitHub には載りません。<b>消さない・人に渡さない</b>でください。</>],
              ].map(([q, a]) => (
                <details key={q as string} className="rounded-xl border border-slate-200 px-4 py-3">
                  <summary className="cursor-pointer font-bold text-slate-900">Q. {q}</summary>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">{a}</p>
                </details>
              ))}
            </div>
          </Section>

          {/* 10 */}
          <Section id="words" n={10} title="用語集">
            <dl className="grid gap-3 md:grid-cols-2">
              {[
                ["リード", "見込み客（営業先の候補の会社やお店）のことです。"],
                ["ステージA／B／C", "A＝アポや注文を取るための最初の連絡とフォロー。B＝アポが取れた後の定期フォロー。C＝断られた相手に、別の事業の商品を提案する段階。"],
                ["ランクA／B／C", "AIが調べた「相手との合い具合」。A がいちばん有望です。"],
                ["下書き・承認", "AIが作った文面が下書き。人（または自動承認）が「送ってよい」と決めることが承認です。"],
                ["dry／test／live", "送信モード。dry＝送らず記録だけ、test＝自分宛てにだけ届く、live＝本当に送る。"],
                ["Webhook（ウェブフック）", "できごとが起きたときに、別のアプリへ自動で知らせる仕組みです。"],
                ["ICS（カレンダー購読）", "カレンダーアプリが読める予定の形式です。購読URLを登録すると、アポが自動で表示されます。"],
                ["A/Bテスト", "2〜3通りの書き方を実際に送り比べて、成果の良い方を選ぶ方法です。"],
                ["ファネル", "候補 → 連絡 → 返信 → アポ → 実施、と段階ごとに何件残ったかを表した図です。"],
                ["SMTP／IMAP", "SMTP はメールを送るための設定、IMAP は届いたメールを読むための設定です。メール会社から教わる値を入れます。"],
                ["APIキー", "AI（Claude）を使うための合言葉です。人に見せないでください。"],
                ["トンネル／公開URL", "このパソコンのアプリに、社外のお客様がインターネットから届くようにする入口と、そのアドレスです。"],
              ].map(([w, d]) => (
                <div key={w} className="rounded-xl border border-slate-200 px-4 py-3">
                  <dt className="font-black text-slate-900">{w}</dt>
                  <dd className="mt-1 text-sm text-slate-600">{d}</dd>
                </div>
              ))}
            </dl>
          </Section>
        </div>
      </div>
    </div>
  );
}
