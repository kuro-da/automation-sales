/**
 * デモ環境のシーダー（架空データ・外部送信なし）。
 *
 *   npm run demo:seed            … data/demo/demo.db を作り直す
 *   tsx scripts/demo/seed.ts --db <絶対パス> [--seed 7]
 *
 * 本番DB（data/portal.db）には一切触れない。DATABASE_PATH を demo 用の絶対パスに固定し、
 * MAIL_MODE / FORM_MODE / LINE_MODE=dry・APIキー無しで、アプリ自身の lib 関数
 * （createLead・runTick・personalizeDrafts・reviewDrafts・recordCallOutcome・addManualInbound＋processOne・
 *  bookSlot・sendDueReminders・sendWeeklyReport・experiments …）を「今日までの約30日」分、時計を巻き戻して実行する。
 * 時計は Date を差し替えたシミュレーション時計（lib 側の new Date()/Date.now() がそのまま過去の時刻になる）。
 * 乱数は seed 付き PRNG なので、同じ seed・同じ「今日」なら同じ内容になる（IDのUUIDだけは毎回変わる）。
 *
 * 会社名・人名は部品を組み合わせた架空の名前。ドメインはすべて *.example.jp、電話は 0XX-0000-XXXX 形式。
 */
import * as nodeCrypto from "node:crypto";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/* ------------------------------------------------------------------ */
/* シミュレーション時計                                                  */
/* ------------------------------------------------------------------ */

const RealDate = Date;
let simNow: number | null = null;

class SimDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(simNow ?? RealDate.now());
    else if (args.length === 1) super(args[0] as string | number | Date);
    else {
      const n = args as number[];
      super(n[0], n[1], n[2] ?? 1, n[3] ?? 0, n[4] ?? 0, n[5] ?? 0, n[6] ?? 0);
    }
  }
  static now(): number {
    return simNow ?? RealDate.now();
  }
}

function installClock() {
  (globalThis as { Date: DateConstructor }).Date = SimDate as unknown as DateConstructor;
}
function uninstallClock() {
  (globalThis as { Date: DateConstructor }).Date = RealDate;
  simNow = null;
}
const setClock = (t: number) => (simNow = t);
const clock = () => simNow ?? RealDate.now();

/* ------------------------------------------------------------------ */
/* UUID も seed から作る（同じ seed・同じ終点なら同じDBになるように）          */
/* ------------------------------------------------------------------ */

const cjsCrypto = createRequire(import.meta.url)("node:crypto") as { randomUUID: () => string };
const realRandomUUID = cjsCrypto.randomUUID;
function installUuid(seed: number) {
  const r = makeRng(seed ^ 0x5eed);
  cjsCrypto.randomUUID = () => {
    const h = r.hex(32);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${"89ab"[r.int(0, 3)]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  syncBuiltinESMExports();
}
function uninstallUuid() {
  cjsCrypto.randomUUID = realRandomUUID;
  syncBuiltinESMExports();
}

/* ------------------------------------------------------------------ */
/* 乱数（mulberry32）                                                    */
/* ------------------------------------------------------------------ */

function makeRng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)],
    weighted: <T extends string>(w: Record<T, number>): T => {
      const entries = Object.entries(w) as [T, number][];
      const total = entries.reduce((a, [, v]) => a + v, 0);
      let x = next() * total;
      for (const [k, v] of entries) {
        if ((x -= v) < 0) return k;
      }
      return entries[entries.length - 1][0];
    },
    hex: (n: number) => Array.from({ length: n }, () => Math.floor(next() * 16).toString(16)).join(""),
  };
}
type Rng = ReturnType<typeof makeRng>;

/* ------------------------------------------------------------------ */
/* 時刻ユーティリティ（JST）                                             */
/* ------------------------------------------------------------------ */

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const JST = 9 * HOUR;
const pad = (n: number) => String(n).padStart(2, "0");

/** その時刻を含む JST の日の 0:00（epoch ms） */
const jstDayStart = (t: number) => Math.floor((t + JST) / DAY) * DAY - JST;
/** JST の曜日（0=日） */
const jstWeekday = (t: number) => new RealDate(t + JST).getUTCDay();
const isWeekend = (t: number) => [0, 6].includes(jstWeekday(t));
/** epoch → "YYYY-MM-DDTHH:mm"（JST） */
function jstLocal(t: number): string {
  const j = new RealDate(t + JST);
  return `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())}T${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}
const CLOSED_MD = new Set(["12-29", "12-30", "12-31", "01-01", "01-02", "01-03"]);
/** from 以降の n 営業日後の、指定時刻（JST）。土日・年末年始は飛ばす */
function businessDaysAhead(from: number, n: number, hour: number, minute: number): number {
  let day = jstDayStart(from);
  let left = n;
  while (left > 0) {
    day += DAY;
    const md = jstLocal(day).slice(5, 10);
    if (!isWeekend(day) && !CLOSED_MD.has(md)) left--;
  }
  return day + hour * HOUR + minute * MIN;
}

/* ------------------------------------------------------------------ */
/* 架空の会社・人名                                                      */
/* ------------------------------------------------------------------ */

/** 地名風・自然語の部品（実在の会社名にならないよう、業種語と組み合わせて使う） */
const PREFIX: [string, string][] = [
  ["青葉台", "aobadai"], ["若葉野", "wakabano"], ["白樺", "shirakaba"], ["朝霧", "asagiri"], ["桜ヶ丘", "sakuragaoka"],
  ["緑川", "midorikawa"], ["東雲", "shinonome"], ["清流", "seiryu"], ["光が丘", "hikarigaoka"], ["春日野", "kasugano"],
  ["日向坂", "hinatazaka"], ["風見", "kazami"], ["翠嶺", "suirei"], ["白峰", "shiramine"], ["水穂", "mizuho"],
  ["千草", "chigusa"], ["和泉野", "izumino"], ["葵", "aoi"], ["銀河", "ginga"], ["瑞光", "zuiko"],
  ["明星", "myojo"], ["蒼空", "soku"], ["紅葉台", "momijidai"], ["星野原", "hoshinohara"], ["朝日丘", "asahigaoka"],
  ["梢", "kozue"], ["鈴蘭", "suzuran"], ["若竹", "wakatake"], ["雲雀", "hibari"], ["琴音", "kotone"],
  ["花水木", "hanamizuki"], ["暁", "akatsuki"], ["凪", "nagi"], ["柊", "hiiragi"], ["楓台", "kaedadai"],
  ["澄川", "sumikawa"], ["岳南", "gakunan"], ["峡東", "kyoto2"], ["富岳", "fugaku"], ["さくら野", "sakurano"],
];
const SURNAMES: [string, string][] = [
  ["佐藤", "sato"], ["鈴木", "suzuki"], ["高橋", "takahashi"], ["田中", "tanaka"], ["伊藤", "ito"], ["渡辺", "watanabe"],
  ["山本", "yamamoto"], ["中村", "nakamura"], ["小林", "kobayashi"], ["加藤", "kato"], ["吉田", "yoshida"], ["山田", "yamada"],
  ["佐々木", "sasaki"], ["松本", "matsumoto"], ["井上", "inoue"], ["木村", "kimura"], ["望月", "mochizuki"], ["清水", "shimizu"],
  ["小野", "ono"], ["雨宮", "amemiya"], ["深沢", "fukasawa"], ["功刀", "kunugi"], ["保坂", "hosaka"], ["市川", "ichikawa"],
];
const GIVEN = ["健一", "美咲", "大輔", "由美", "翔太", "愛", "誠", "恵", "拓也", "香織", "直樹", "彩", "浩二", "真由美", "亮"];

interface TypeDef {
  type: string;
  slug: string;
  weight: number;
  names: string[]; // {P} を部品で置換
  role: string[]; // 担当者の部署・役職
  hooks: string[];
  person?: boolean; // 個人（会社名の代わりに氏名）
}

interface BizCfg {
  id: string;
  leads: number; // 30日間の新規リード数
  email: number; // メールが分かる割合
  form: number; // メールなし・フォームありの割合（残りは電話のみ）
  lineLinked: number; // LINE 連携済みの割合
  reply: number; // 1通あたりの返信率（初回）
  book: number; // 予約リンクから直接予約する率（1通あたり）
  callAppt: number; // 架電がアポになる率
  apptShare: number; // 返信のうち「アポOK」の重み
  callsPerDay: number;
  region: "yamanashi" | "mixed";
  sources: Record<string, number>;
  types: TypeDef[];
}

const YAMANASHI = ["甲府市", "甲斐市", "笛吹市", "南アルプス市", "富士吉田市", "山梨市", "中央市", "都留市", "韮崎市", "昭和町"];
const TOKYO = ["千代田区", "中央区", "港区", "新宿区", "渋谷区", "品川区", "大田区", "世田谷区", "八王子市", "立川市", "町田市", "江東区"];

const SRC_AI = "AI発掘（Web検索）";

const CFG: BizCfg[] = [
  {
    id: "oa", leads: 290, email: 0.7, form: 0.22, lineLinked: 0, reply: 0.1, book: 0.05, callAppt: 0.042, apptShare: 0.42, callsPerDay: 26, region: "mixed",
    sources: { [SRC_AI]: 0.7, "リスト取り込み（商工会名簿）": 0.2, "展示会名刺": 0.06, "紹介": 0.04 },
    types: [
      { type: "建設業", slug: "kensetsu", weight: 3, names: ["株式会社{P}建設", "{P}建設工業株式会社", "{P}土木有限会社"], role: ["総務部", "工務部", "代表"], hooks: ["現場事務所の増設が続いており、複合機の台数見直しの余地", "図面の大判印刷が多く、カウンター料金の比較が効きやすい"] },
      { type: "税理士事務所", slug: "kaikei", weight: 2, names: ["{P}会計事務所", "{P}税理士事務所"], role: ["所長", "事務長"], hooks: ["確定申告前の繁忙期に向けて、印刷とスキャンの量が増える時期", "書類の電子保存対応でスキャナー需要"] },
      { type: "医療クリニック", slug: "clinic", weight: 2, names: ["{P}内科クリニック", "{P}ファミリークリニック"], role: ["事務長", "院長"], hooks: ["受付の問診票・領収書印刷でトナー消費が多い", "電子カルテ更新に合わせた機器見直しの時期"] },
      { type: "製造業", slug: "seiko", weight: 3, names: ["{P}精工株式会社", "株式会社{P}製作所", "{P}工業株式会社"], role: ["総務課", "管理部", "工場長"], hooks: ["工場と事務所の2拠点で、リース契約がばらばら", "品質書類の印刷量が多く、トナー単価の比較で効果が出やすい"] },
      { type: "不動産業", slug: "fudosan", weight: 2, names: ["{P}不動産株式会社", "株式会社{P}エステート"], role: ["店長", "総務"], hooks: ["物件チラシのカラー印刷が多い", "店舗の増設予定がサイトに掲載"] },
      { type: "学習塾", slug: "seminar", weight: 1, names: ["{P}ゼミナール", "{P}進学教室"], role: ["教室長", "代表"], hooks: ["教材プリントの印刷が繁忙期に集中", "冬期講習前の準備時期"] },
    ],
  },
  {
    id: "agency", leads: 250, email: 0.78, form: 0.17, lineLinked: 0, reply: 0.12, book: 0.06, callAppt: 0.06, apptShare: 0.45, callsPerDay: 20, region: "mixed",
    sources: { [SRC_AI]: 0.65, "紹介": 0.15, "Web問い合わせ": 0.1, "リスト取り込み（商工会名簿）": 0.1 },
    types: [
      { type: "OA機器販売", slug: "oa-hanbai", weight: 3, names: ["株式会社{P}オフィスサプライ", "{P}事務機株式会社"], role: ["代表取締役", "営業部長"], hooks: ["既存顧客への追加商材を探している様子（採用ページに新規事業の記載）", "トナー以外の継続商材でストック収益を増やせる"] },
      { type: "保険代理店", slug: "hoken", weight: 2, names: ["{P}保険サービス株式会社", "有限会社{P}保険事務所"], role: ["代表", "営業責任者"], hooks: ["法人顧客の訪問網を活かした追加提案", "既存の法人契約先にそのまま案内できる"] },
      { type: "リフォーム業", slug: "reform", weight: 2, names: ["{P}リフォーム株式会社", "株式会社{P}住設"], role: ["代表", "店長"], hooks: ["施工後の顧客フォローで提案機会がある", "閑散期の売上づくりを探している"] },
      { type: "個人事業主（営業代行）", slug: "eigyo", weight: 2, names: ["{P}セールスパートナーズ", "{P}営業企画"], role: ["代表"], hooks: ["法人向けテレアポの実績を掲載", "成果報酬型の商材を募集中"] },
      { type: "印刷会社", slug: "insatsu", weight: 1, names: ["{P}印刷株式会社", "株式会社{P}プリント"], role: ["営業部", "代表"], hooks: ["既存の法人顧客に消耗品を一括提案できる", "印刷物と事務用品のセット提案が可能"] },
    ],
  },
  {
    id: "web", leads: 230, email: 0.68, form: 0.27, lineLinked: 0, reply: 0.11, book: 0.055, callAppt: 0.065, apptShare: 0.4, callsPerDay: 18, region: "mixed",
    sources: { [SRC_AI]: 0.75, "Web問い合わせ": 0.12, "紹介": 0.08, "セミナー参加者": 0.05 },
    types: [
      { type: "美容室", slug: "salon", weight: 3, names: ["ヘアサロン {P}", "{P} hair studio"], role: ["オーナー", "店長"], hooks: ["予約サイト頼みで自社サイトの更新が2年止まっている", "スマホ表示が崩れている"] },
      { type: "工務店", slug: "komuten", weight: 2, names: ["{P}工務店", "株式会社{P}ホーム"], role: ["代表", "広報"], hooks: ["施工事例ページの更新が少ない", "問い合わせフォームが見つけにくい"] },
      { type: "整骨院", slug: "seikotsu", weight: 2, names: ["{P}整骨院", "{P}鍼灸整骨院"], role: ["院長"], hooks: ["地図検索の口コミ返信が止まっている", "予約導線がわかりにくい"] },
      { type: "士業事務所", slug: "shigyo", weight: 1, names: ["{P}行政書士事務所", "{P}社会保険労務士事務所"], role: ["代表"], hooks: ["専門分野がサイトで伝わりにくい", "問い合わせ導線が電話のみ"] },
      { type: "小売店", slug: "shop", weight: 2, names: ["{P}商店", "セレクトショップ {P}"], role: ["店主", "マネージャー"], hooks: ["SNSは活発だがサイトが古い", "ネット販売の準備中と記載"] },
    ],
  },
  {
    id: "meat", leads: 200, email: 0.45, form: 0.3, lineLinked: 0, reply: 0.09, book: 0.04, callAppt: 0.045, apptShare: 0.4, callsPerDay: 16, region: "yamanashi",
    sources: { "とことん871 AI営業オフィス": 0.35, [SRC_AI]: 0.55, "紹介": 0.1 },
    types: [
      { type: "焼肉店", slug: "yakiniku", weight: 3, names: ["焼肉 {P}亭", "炭火焼肉 {P}"], role: ["店主", "料理長"], hooks: ["国産豚の部位メニューが多い", "ランチ営業を拡大中"] },
      { type: "ホテルレストラン", slug: "hotel", weight: 2, names: ["ホテル{P} レストラン", "{P}リゾート ダイニング"], role: ["料理長", "購買担当"], hooks: ["地産食材のフェアを毎季実施", "宴会プランのリニューアル時期"] },
      { type: "とんかつ店", slug: "tonkatsu", weight: 2, names: ["とんかつ {P}", "かつ処 {P}"], role: ["店主"], hooks: ["銘柄豚の食べ比べに関心がありそう", "仕入れ先の見直しを検討中と口コミに記載"] },
      { type: "郷土料理店", slug: "kyodo", weight: 1, names: ["郷土料理 {P}", "{P}ほうとう本舗"], role: ["女将", "店主"], hooks: ["観光客向けの限定メニューを展開", "冬季の新メニュー準備時期"] },
      { type: "居酒屋", slug: "izakaya", weight: 2, names: ["居酒屋 {P}", "{P}酒場"], role: ["店長"], hooks: ["忘年会シーズンのコース強化", "豚料理の看板メニューあり"] },
    ],
  },
  {
    id: "sports", leads: 170, email: 0.55, form: 0.2, lineLinked: 0.3, reply: 0.11, book: 0.035, callAppt: 0.04, apptShare: 0.38, callsPerDay: 12, region: "mixed",
    sources: { [SRC_AI]: 0.5, "健康経営セミナー": 0.2, "店頭・紹介": 0.15, "LINE友だち追加": 0.15 },
    types: [
      { type: "IT企業（健康経営）", slug: "systems", weight: 2, names: ["株式会社{P}システムズ", "{P}テクノロジー株式会社"], role: ["人事部", "総務部"], hooks: ["健康経営優良法人の取得を目指している", "在宅勤務で運動不足の社員が多い"] },
      { type: "製造業（健康経営）", slug: "kogyo", weight: 2, names: ["{P}工業株式会社", "株式会社{P}化成"], role: ["人事総務課", "安全衛生担当"], hooks: ["夜勤のある工場で体調管理に関心", "腰痛対策の取り組みを掲載"] },
      { type: "介護施設", slug: "kaigo", weight: 1, names: ["{P}ケアセンター", "介護付きホーム {P}"], role: ["施設長"], hooks: ["職員の腰痛予防の研修を探している", "福利厚生の拡充を求人に記載"] },
      { type: "個人（会員候補）", slug: "member", weight: 3, names: [], role: [""], hooks: ["体験レッスンのページを閲覧", "体組成測定に関心"], person: true },
    ],
  },
  {
    id: "food", leads: 160, email: 0.5, form: 0.18, lineLinked: 0.35, reply: 0.1, book: 0.025, callAppt: 0.015, apptShare: 0.36, callsPerDay: 10, region: "yamanashi",
    sources: { "近隣": 0.4, [SRC_AI]: 0.35, "LINE友だち追加": 0.15, "紹介": 0.1 },
    types: [
      { type: "近隣の法人", slug: "office", weight: 3, names: ["株式会社{P}商事", "{P}電設株式会社", "{P}運輸株式会社"], role: ["総務", "幹事"], hooks: ["忘年会・歓送迎会の幹事が毎年同じ店を探している", "社員数30〜60名で平日ランチ需要"] },
      { type: "町内会・団体", slug: "dantai", weight: 2, names: ["{P}町内会", "{P}商店会"], role: ["会長", "幹事"], hooks: ["新年会の会場を検討する時期", "年数回の会合あり"] },
      { type: "スポーツ少年団", slug: "club", weight: 1, names: ["{P}少年野球クラブ", "{P}サッカースポーツ少年団"], role: ["代表", "保護者会"], hooks: ["大会後の打ち上げ需要", "保護者会の会合"] },
      { type: "個人顧客", slug: "guest", weight: 2, names: [], role: [""], hooks: ["来店履歴あり（ランチ）", "誕生日月の特典案内対象"], person: true },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* イベントキュー                                                       */
/* ------------------------------------------------------------------ */

interface Ev {
  t: number;
  seq: number;
  fn: () => void | Promise<void>;
}
class Queue {
  private evs: Ev[] = [];
  private seq = 0;
  push(t: number, fn: Ev["fn"]) {
    const e = { t, seq: this.seq++, fn };
    let lo = 0,
      hi = this.evs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const m = this.evs[mid];
      if (m.t < t || (m.t === t && m.seq < e.seq)) lo = mid + 1;
      else hi = mid;
    }
    this.evs.splice(lo, 0, e);
  }
  shift(): Ev | undefined {
    return this.evs.shift();
  }
  get size() {
    return this.evs.length;
  }
}

/* ------------------------------------------------------------------ */
/* 本体                                                                */
/* ------------------------------------------------------------------ */

export interface SeedOptions {
  dbPath: string; // 絶対パス。既存ファイルは消して作り直す
  seed?: number;
  now?: Date; // シミュレーションの終点（既定: 現在）
  days?: number; // 何日分（既定30）
  quiet?: boolean;
}

export interface SeedSummary {
  dbPath: string;
  from: string;
  to: string;
  businesses: { id: string; leads: number; sent: number; replies: number; calls: number; appointmentsMtd: number; appointments30d: number }[];
  totals: Record<string, number>;
  login: { username: string; password: string } | null;
  ms: number;
}

/** デモDBだけに作るログイン（本番DBには作られない） */
export const DEMO_LOGIN = { username: "demo", password: "demo-password-4323" };

const DEMO_MARK = "（デモ用の架空データ）";

export function defaultDemoDbPath(): string {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  return join(root, "data", "demo", "demo.db");
}

function assertSafePath(p: string) {
  if (!isAbsolute(p)) throw new Error(`DB のパスは絶対パスにしてください: ${p}`);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const real = resolve(root, "data", "portal.db").toLowerCase();
  if (resolve(p).toLowerCase() === real) throw new Error("本番DB（data/portal.db）にはシードできません");
  if (!/demo|tmp|temp/i.test(p)) throw new Error(`デモ用DBのパスには demo / tmp / temp を含めてください（誤爆防止）: ${p}`);
}

export async function seedDemo(opts: SeedOptions): Promise<SeedSummary> {
  const started = RealDate.now();
  assertSafePath(opts.dbPath);
  const dbPath = resolve(opts.dbPath);
  const log = (...a: unknown[]) => {
    if (!opts.quiet) console.log(...a);
  };

  // --- 環境: デモDB・送信はすべて dry・APIキー無し ---
  for (const k of [
    "ANTHROPIC_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "MAIL_ACCOUNTS", "IMAP_HOST", "IMAP_USER", "IMAP_PASS",
    "LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET", "BOOKING_NOTIFY_TO", "MAIL_TEST_TO",
  ])
    process.env[k] = "";
  process.env.DATABASE_PATH = dbPath;
  process.env.MAIL_MODE = "dry";
  process.env.FORM_MODE = "dry";
  process.env.LINE_MODE = "dry";
  process.env.AUTOPILOT_DISABLED = "1";
  process.env.REPORT_TO = "owner@demo.example.jp";
  process.env.DEMO_MODE = "1";
  process.env.APP_URL = "http://localhost:4323";
  process.env.MAIL_FROM = "sales@demo.example.jp";

  mkdirSync(dirname(dbPath), { recursive: true });
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix, { force: true });
  }

  const { getDb } = await import("../../src/lib/db");
  const crm = await import("../../src/lib/crm");
  const store = await import("../../src/lib/auto/store");
  const { getBusiness } = await import("../../src/lib/businesses");
  const exps = await import("../../src/lib/auto/experiments");
  const { personalizeDrafts } = await import("../../src/lib/auto/writer");
  const { reviewDrafts } = await import("../../src/lib/auto/reviewer");
  const inbox = await import("../../src/lib/auto/inbox");
  const calls = await import("../../src/lib/auto/calls");
  const booking = await import("../../src/lib/auto/booking");
  const reminders = await import("../../src/lib/auto/reminders");
  const reports = await import("../../src/lib/auto/reports");
  const formsender = await import("../../src/lib/auto/formsender");
  const { planFor } = await import("../../src/lib/auto/pacing");

  if (process.env.DATABASE_PATH !== dbPath) throw new Error("DATABASE_PATH が想定外です");
  const db = getDb();
  db.exec("PRAGMA synchronous = OFF;");
  store.autoDb();
  formsender.listFormSubmissions(1); // form_submissions テーブルを用意
  reports.listWeeklySends(1);
  reminders.listReminders({ limit: 1 });

  const rng = makeRng(opts.seed ?? 20261219);
  const END = (opts.now ?? new RealDate()).getTime();
  const DAYS = opts.days ?? 30;
  const START = jstDayStart(END) - DAYS * DAY;

  installClock();
  installUuid(opts.seed ?? 20261219);
  try {
    setClock(START);

    /* ------------------------- 設定・受付枠 ------------------------- */
    const base = store.defaultSettings();
    store.saveSettings({ ...base, autopilot: true, autoApprove: true, autoSend: true, runHour: 9 });
    for (const c of CFG) booking.saveRules(booking.defaultRules(c.id));
    // 予約ページの文面などで使う、送信者側のマーク
    store.autoDb().prepare("INSERT OR REPLACE INTO auto_settings (key, value) VALUES ('demo_seed', ?)").run(
      JSON.stringify({ at: new RealDate(END).toISOString(), seed: opts.seed ?? 20261219, note: "デモ環境（架空データ）" }),
    );

    /* ------------------------- 状態 ------------------------- */
    const q = new Queue();
    const usedNames = new Set<string>();
    const usedSlugs = new Set<string>();
    const cfgOf = new Map(CFG.map((c) => [c.id, c]));
    const effect = new Map<string, Record<string, number>>(); // experimentId → variant → 倍率
    const sentRegistered = new Set<string>(); // 返信・予約の抽選済みアイテム
    let secondOaExperiment = false;
    const unrecorded = new Set<string>();

    /* ------------------------- 実験 ------------------------- */
    const preset = (id: string) => exps.EXPERIMENT_PRESETS.find((p) => p.id === id)!;
    const addExp = (businessId: string, stepKey: string, presetId: string, minSample: number, mult: number[]) => {
      const p = preset(presetId);
      const e = exps.createExperiment({ businessId, stepKey, name: p.name, variants: p.variants, minSample });
      effect.set(e.id, Object.fromEntries(e.variants.map((v, i) => [v.key, mult[i] ?? 1])));
      return e;
    };
    addExp("oa", "A1", "subject_template", 60, [2.2, 0.55]);
    addExp("agency", "A1", "subject_style", 200, [1.5, 0.8]);
    addExp("web", "A2", "body_length", 150, [1.3, 0.9]);
    addExp("meat", "A1", "cta_position", 45, [2.0, 0.6]);
    addExp("sports", "A1", "subject_template", 120, [1.0, 1.1]);

    const variantMult = (outboxId: string): number => {
      const a = exps.getAssignment(outboxId);
      if (!a) return 1;
      return effect.get(a.experimentId)?.[a.variant] ?? 1;
    };

    /* ------------------------- リード生成 ------------------------- */
    const areaFor = (c: BizCfg): { area: string; city: string } => {
      if (c.region === "yamanashi" || rng.chance(0.55)) return { area: "山梨県", city: rng.pick(YAMANASHI) };
      return { area: "東京都", city: rng.pick(TOKYO) };
    };
    const phoneFor = (area: string, person: boolean) => {
      const tail = `${rng.int(0, 9)}${rng.int(0, 9)}${rng.int(0, 9)}${rng.int(0, 9)}`;
      if (person) return `090-0000-${tail}`;
      return area === "東京都" ? `03-0000-${tail}` : `055-0000-${tail}`;
    };

    function makeLead(c: BizCfg, at: number, recent: boolean) {
      const totalW = c.types.reduce((a, t) => a + t.weight, 0);
      let x = rng.next() * totalW;
      let td = c.types[0];
      for (const t of c.types) {
        if ((x -= t.weight) < 0) {
          td = t;
          break;
        }
      }
      const { area, city } = areaFor(c);
      const [sur, surR] = rng.pick(SURNAMES);
      let company = "";
      let slug = "";
      let contactName = "";
      for (let tries = 0; tries < 50; tries++) {
        const [p, pr] = rng.pick(PREFIX);
        if (td.person) {
          company = `${sur} ${rng.pick(GIVEN)}（個人）`;
          slug = `${surR}-${rng.int(10, 99)}`;
        } else {
          company = rng.pick(td.names).replace("{P}", p);
          slug = `${pr}-${td.slug}`;
        }
        if (!usedNames.has(`${c.id}:${company}`)) break;
      }
      usedNames.add(`${c.id}:${company}`);
      while (usedSlugs.has(slug)) slug = `${slug.replace(/-\d+$/, "")}-${rng.int(2, 99)}`;
      usedSlugs.add(slug);
      const domain = `${slug}.example.jp`;
      if (!td.person) contactName = `${rng.pick(td.role)} ${sur}`.trim();
      else contactName = company.replace("（個人）", "");

      const roll = rng.next();
      const hasEmail = roll < c.email;
      const hasForm = !hasEmail && !td.person && roll < c.email + c.form;
      const email = hasEmail ? (td.person ? `${surR}.${rng.int(100, 999)}@mail.example.jp` : `${rng.chance(0.6) ? "info" : surR}@${domain}`) : "";
      const lineId = c.lineLinked > 0 && rng.chance(c.lineLinked) ? `U${rng.hex(32)}` : "";

      const verified = recent && rng.chance(0.35) ? "no" : rng.chance(0.04) ? "invalid" : "yes";
      const score = rng.int(42, 96);
      const rank = score >= 80 ? "A" : score >= 62 ? "B" : "C";
      const source = rng.weighted(c.sources);
      const meta: Record<string, string | number> = {
        area,
        city,
        type: td.type,
        evidence: `${td.person ? "体験・来店の記録" : "公式サイトの会社概要・事業内容"}を確認${DEMO_MARK}`,
        website: td.person ? "" : `https://${domain}/`,
        sourceUrl: td.person ? "" : `https://${domain}/company/`,
        scoutedAt: new RealDate(at).toISOString(),
        verified,
        demo: 1,
      };
      if (verified !== "no") {
        meta.verifiedAt = new RealDate(at + rng.int(5, 50) * MIN).toISOString();
        meta.checkedUrl = meta.website;
      }
      if (verified === "yes") {
        meta.score = score;
        meta.rank = rank;
        meta.hook = rng.pick(td.hooks);
        meta.fitReason = `${td.type}で${getBusiness(c.id)?.hook ?? "ご案内"}と相性が良い${DEMO_MARK}`;
      }
      if (verified === "invalid") meta.invalidReason = "サイトに到達できない（デモ）";
      if (hasForm) meta.contactForm = `https://${domain}/contact/`;
      const lead = crm.createLead({
        businessId: c.id,
        company,
        contactName,
        email,
        phone: phoneFor(area, !!td.person),
        lineId,
        source,
        notes: `${meta.hook ?? ""}${DEMO_MARK}`,
        meta,
        at: new RealDate(at).toISOString(),
      });
      if (lineId) crm.logActivity(lead.id, "LINE友だち追加を確認（連携済み）", new RealDate(at).toISOString());
      return lead;
    }

    /* ------------------------- 送信（人の承認＋自動送信の代わり） ------------------------- */
    const isSeq = (k: string) => /^[ABC]\d$/.test(k);
    type OutRow = { id: string; lead_id: string; step_key: string; channel: string; status: string; created_at: string; stage: string };

    function sendableLead(leadId: string) {
      const l = crm.getLead(leadId);
      if (!l || l.unsubscribed || l.meta.verified === "no" || l.meta.verified === "invalid") return null;
      return l;
    }

    function doSends(now: number): { email: number; line: number; form: Record<string, number> } {
      const todayStart = jstDayStart(now);
      const rows = db
        .prepare(
          "SELECT id, lead_id, step_key, channel, status, created_at, stage FROM outbox WHERE status IN ('draft','approved') AND channel IN ('email','line','form') AND due_at<=? ORDER BY due_at",
        )
        .all(new RealDate(now).toISOString()) as unknown as OutRow[];
      const res = { email: 0, line: 0, form: { submitted: 0, captcha: 0, refused: 0, unsupported: 0, failed: 0 } as Record<string, number> };
      let t = now + 2 * MIN;
      for (const r of rows) {
        // 返信・資料送付・再調整などの下書きは、翌朝に人が確認して送る想定
        if (!isSeq(r.step_key) && Date.parse(r.created_at) >= todayStart) continue;
        const lead = sendableLead(r.lead_id);
        if (!lead) continue;
        if (r.channel === "email" && !lead.email) continue;
        if (r.channel === "line" && !lead.lineId) continue;
        t += rng.int(5, 40) * 1000 + (r.channel === "form" ? rng.int(40, 140) * 1000 : 0);
        setClock(t);
        if (r.channel === "form") {
          const st = rng.weighted({ submitted: 0.72, captcha: 0.11, refused: 0.07, unsupported: 0.04, failed: 0.06 });
          res.form[st]++;
          const url = String(lead.meta.contactForm ?? "");
          const domainOf = url.replace(/^https?:\/\//, "").split("/")[0];
          const detail: Record<string, string> = {
            submitted: "送信完了ページを確認（デモ）",
            captcha: "reCAPTCHA v2 を検出したため送信していません",
            refused: "「営業目的のお問い合わせはご遠慮ください」の記載あり",
            unsupported: "フォームの項目を特定できませんでした",
            failed: "送信ボタン押下前にタイムアウト",
          };
          db.prepare(
            `INSERT INTO form_submissions (id, outbox_id, lead_id, business_id, url, domain, status, detail, screenshot, clicked, mode, created_at)
             VALUES (?,?,?,?,?,?,?,?, '', ?, ?, ?)`,
          ).run(nodeCrypto.randomUUID(), r.id, lead.id, lead.businessId, url, domainOf, st, detail[st], st === "submitted" ? 1 : 0, "live", new RealDate(t).toISOString());
          if (st === "submitted") {
            crm.setOutboxStatus(r.id, "sent");
            afterSent(r.id, lead.id, r.channel, r.step_key, t);
          } else {
            db.prepare("UPDATE outbox SET status='skipped' WHERE id=?").run(r.id);
            if (st !== "failed") {
              const label = st === "captcha" ? "CAPTCHA" : st === "refused" ? "営業お断り" : "フォーム対応不可";
              db.prepare("UPDATE leads SET meta=? WHERE id=?").run(JSON.stringify({ ...lead.meta, formBlocked: label }), lead.id);
              crm.logActivity(lead.id, `フォーム送信できず（${label}）→ 架電で継続`, new RealDate(t).toISOString());
            }
          }
          continue;
        }
        crm.setOutboxStatus(r.id, "sent");
        if (r.channel === "email") res.email++;
        else res.line++;
        afterSent(r.id, lead.id, r.channel, r.step_key, t);
      }
      return res;
    }

    /** 送信後の反応（返信・予約・不達）を抽選してキューに積む */
    function afterSent(outboxId: string, leadId: string, channel: string, stepKey: string, t: number) {
      if (sentRegistered.has(outboxId)) return;
      sentRegistered.add(outboxId);
      const lead = crm.getLead(leadId);
      if (!lead) return;
      const c = cfgOf.get(lead.businessId);
      if (!c) return;
      if (!isSeq(stepKey)) return; // 返信ドラフト等には反応を作らない（会話は1往復で十分）
      const stage = stepKey[0];
      const stepW = stepKey === "A1" ? 1 : stepKey === "A2" ? 0.6 : stepKey === "A4" ? 0.45 : stage === "C" ? 0.35 : 0.25;
      const rankW = lead.meta.rank === "A" ? 1.35 : lead.meta.rank === "C" ? 0.7 : 1;
      const mult = variantMult(outboxId) * stepW * rankW * (channel === "line" ? 1.6 : channel === "form" ? 0.8 : 1);

      if (channel === "email" && rng.chance(0.005)) {
        q.push(t + rng.int(2, 30) * MIN, () => bounce(leadId));
        return;
      }
      if (stage !== "B" && rng.chance(c.reply * mult)) {
        q.push(t + replyDelay(), () => reply(leadId, channel, outboxId));
        return;
      }
      if (stage === "A" && rng.chance(c.book * mult)) {
        q.push(t + rng.int(1, 72) * HOUR + rng.int(0, 59) * MIN, () => book(leadId, t, true));
      }
    }
    const replyDelay = () => (rng.chance(0.55) ? rng.int(20, 300) * MIN : rng.int(6, 60) * HOUR);

    /* ------------------------- 返信 ------------------------- */
    const WD = "日月火水木金土";
    function proposeText(now: number) {
      const at = businessDaysAhead(now, rng.int(2, 7), rng.pick([10, 11, 13, 14, 15, 16]), rng.pick([0, 0, 30]));
      const j = new RealDate(at + JST);
      return `${j.getUTCMonth() + 1}月${j.getUTCDate()}日（${WD[j.getUTCDay()]}） ${j.getUTCHours()}時${j.getUTCMinutes() ? "30分" : ""}`;
    }

    async function reply(leadId: string, channel: string, outboxId: string) {
      const lead = crm.getLead(leadId);
      if (!lead || lead.unsubscribed || lead.status === "won") return;
      const c = cfgOf.get(lead.businessId)!;
      const intent = rng.weighted({
        appointment_yes: c.apptShare,
        interested_question: 0.24,
        not_now: 0.12,
        negative: 0.09,
        unsubscribe: 0.05,
        auto_reply: 0.08,
      });
      const item = crm.getOutboxItem(outboxId);
      const subject = channel === "line" ? "" : `Re: ${item?.subject ?? "ご案内"}`;
      const who = lead.contactName ? `${lead.contactName.split(" ").pop()}です。` : "";
      const body: Record<string, string> = {
        appointment_yes: rng.pick([
          `ご連絡ありがとうございます。${who}${proposeText(clock())}からでしたら大丈夫です。よろしくお願いします。`,
          `ご案内ありがとうございます。一度お話を伺いたいです。${proposeText(clock())}でお願いします。`,
          `${proposeText(clock())}でお願いします。当日は担当の${lead.contactName.split(" ").pop() || "者"}が対応します。`,
        ]),
        interested_question: rng.pick([
          "資料を拝見しました。料金はどのくらいでしょうか？詳しく教えてください。",
          "興味があります。導入までの流れと費用感を教えていただけますか？",
          "具体的な事例があれば資料を送っていただけますか？",
        ]),
        not_now: rng.pick([
          "ご案内ありがとうございます。今は他社と契約中のため、来年また改めてご連絡いただけますか。",
          "繁忙期のため、落ち着いたらこちらからご連絡します。",
        ]),
        negative: rng.pick(["せっかくですが、今回は見送りとさせていただきます。", "現状で満足しておりますので結構です。"]),
        unsubscribe: "今後のご案内は不要ですので、配信停止をお願いします。",
        auto_reply: `【自動返信】ただいま不在のため、${proposeText(clock()).split("（")[0]}以降に順次ご返信いたします。`,
      };
      const from = channel === "line" ? lead.lineId : lead.email || `info@${String(lead.meta.website ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "") || "mail.example.jp"}`;
      const ch = channel === "line" ? "line" : channel === "form" && rng.chance(0.5) ? "form" : "email";
      const id = inbox.addManualInbound({ leadId, fromAddr: from, subject, body: body[intent], channel: ch });
      if (!id) return;
      setClock(clock() + rng.int(1, 25) * MIN);
      const r = await inbox.processOne(id);
      // 興味・質問 → 予約リンクから予約（後日）／ 自動返信 → 改めて返信が来ることも
      if (intent === "interested_question" && rng.chance(0.5)) q.push(clock() + rng.int(3, 50) * HOUR, () => book(leadId, clock(), false));
      if (intent === "auto_reply" && rng.chance(0.35)) q.push(clock() + rng.int(2, 5) * DAY, () => reply(leadId, channel, outboxId));
      void r;
    }

    function bounce(leadId: string) {
      const lead = crm.getLead(leadId);
      if (!lead?.email) return;
      const id = inbox.addManualInbound({
        fromAddr: "MAILER-DAEMON@mx.demo.example.jp",
        subject: "Undelivered Mail Returned to Sender",
        body: `This is the mail system.\n\n<${lead.email}>: host not found (デモ)`,
        channel: "email",
      });
      if (id) return inbox.processOne(id).then(() => undefined);
    }

    /* ------------------------- 予約ページ ------------------------- */
    async function book(leadId: string, linkIssuedAt: number, fromLink: boolean) {
      const lead = crm.getLead(leadId);
      if (!lead || lead.unsubscribed || lead.status !== "new") return;
      const now = clock();
      if (isWeekend(now) && rng.chance(0.6)) return;
      const slots = booking.availableSlots(lead.businessId, { now: new Date(now) });
      if (!slots.length) return;
      const slot = slots[Math.min(slots.length - 1, rng.int(0, 14))];
      const rules = booking.getRules(lead.businessId);
      const res = await booking.bookSlot({
        token: booking.makeToken(lead.id, new Date(linkIssuedAt)),
        at: slot.at,
        method: rng.pick(rules.methods),
        contactName: lead.contactName,
        phone: lead.phone,
        note: rng.chance(0.3) ? "駐車場の有無を教えてください" : "",
        now: new Date(now),
      });
      // 予約後に「予約しました」と一言返してくれる人も多い（返信として数える）
      if (res.ok && (fromLink ? rng.chance(0.92) : rng.chance(0.5))) {
        q.push(now + rng.int(5, 90) * MIN, async () => {
          const l = crm.getLead(leadId);
          if (!l) return;
          const id = inbox.addManualInbound({
            leadId,
            fromAddr: l.lineId && !l.email ? l.lineId : l.email || `info@${String(l.meta.website ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "")}`,
            subject: "Re: ご予約ありがとうございます",
            body: "予約ページから日程を選びました。当日はよろしくお願いいたします。",
            channel: l.lineId && !l.email ? "line" : "email",
          });
          if (id) await inbox.processOne(id);
        });
      }
    }

    /* ------------------------- 架電 ------------------------- */
    function doCalls(businessId: string, from: number, until: number, cap: number) {
      const c = cfgOf.get(businessId)!;
      const due = db
        .prepare(
          `SELECT o.id, o.lead_id, o.stage, o.step_key FROM outbox o JOIN leads l ON l.id=o.lead_id
            WHERE o.channel='call' AND o.status IN ('draft','approved') AND o.due_at<=? AND l.business_id=? AND l.unsubscribed=0
            ORDER BY o.due_at LIMIT ?`,
        )
        .all(new RealDate(from).toISOString(), businessId, cap) as { id: string; lead_id: string; stage: string; step_key: string }[];
      let t = from;
      let n = 0;
      for (const r of due) {
        t += rng.int(3, 9) * MIN + rng.int(0, 59) * 1000;
        if (t > until || t > END) break;
        setClock(t);
        const lead = crm.getLead(r.lead_id);
        if (!lead) continue;
        const inA = r.stage === "A" && lead.status === "new";
        // 初回文面の勝ちパターンを受け取った相手は、電話でも話が早い（A/Bの差がアポ率にも出る）
        const a1 = db.prepare("SELECT id FROM outbox WHERE lead_id=? AND step_key='A1'").get(lead.id) as { id: string } | undefined;
        const outcome = inA
          ? rng.weighted({ appointment: c.callAppt * (a1 ? variantMult(a1.id) : 1), absent: 0.36, materials: 0.14, callback: 0.1, rejected: 0.12, invalid: 0.03 })
          : rng.weighted({ materials: 0.35, callback: 0.35, absent: 0.3 });
        const notes: Record<string, string[]> = {
          appointment: ["担当者と話せた。来週の訪問で合意", "現状の契約内容を確認したいとのこと", "比較資料を持って伺う"],
          absent: ["担当者不在", "外出中とのこと", "留守電"],
          materials: ["資料を見てから判断したい", "メールで概要を送ってほしい"],
          callback: ["夕方なら話せる", "月末以降にかけ直し"],
          rejected: ["今は検討していない", "他社で決まっている"],
          invalid: ["番号が使われていない", "移転済み"],
        };
        const scheduledAt =
          outcome === "appointment" ? jstLocal(businessDaysAhead(t, rng.int(2, 6), rng.pick([10, 11, 13, 14, 15, 16]), rng.pick([0, 30]))) : null;
        calls.recordCallOutcome({ outboxId: r.id, outcome, note: rng.pick(notes[outcome]), scheduledAt, now: new Date(t) });
        n++;
        // 架電でアポになった相手は、確認メールに一言返すことが多い
        if (outcome === "appointment" && rng.chance(0.92)) {
          q.push(t + rng.int(1, 20) * HOUR, async () => {
            const l = crm.getLead(r.lead_id);
            if (!l || (!l.email && !l.lineId)) return;
            const id = inbox.addManualInbound({
              leadId: l.id,
              fromAddr: l.email || l.lineId,
              subject: "Re: お打ち合わせ日時のご確認",
              body: "お電話ありがとうございました。当日はよろしくお願いいたします。",
              channel: l.email ? "email" : "line",
            });
            if (id) await inbox.processOne(id);
          });
        }
      }
      return n;
    }

    /* ------------------------- アポの結果 ------------------------- */
    function settleAppointments(now: number) {
      const rows = db
        .prepare("SELECT id, lead_id, scheduled_at FROM appointments WHERE status='scheduled' AND scheduled_at IS NOT NULL AND scheduled_at!=''")
        .all() as { id: string; lead_id: string; scheduled_at: string }[];
      for (const r of rows) {
        if (unrecorded.has(r.id)) continue;
        const at = Date.parse(`${r.scheduled_at.slice(0, 16)}:00+09:00`);
        if (!Number.isFinite(at) || at + 90 * MIN > now) continue;
        if (now - at < DAY && rng.chance(0.25)) continue; // 当日中は記録しないことも（結果待ち）
        const st = rng.weighted({ done: 0.8, no_show: 0.11, canceled: 0.04, unrecorded: 0.05 });
        if (st === "unrecorded") {
          unrecorded.add(r.id); // 結果の記録漏れ（/appointments の「要対応」に出る）
          continue;
        }
        setClock(Math.min(now, at + rng.int(70, 240) * MIN));
        store.setAppointmentStatus(r.id, st);
        if (st === "no_show") reminders.onAppointmentStatusChanged(r.id, "no_show", new Date(clock()));
        if (st === "done") {
          crm.setStatus(r.lead_id, "negotiating");
          crm.logActivity(r.lead_id, "アポ実施。提案内容を検討中", new RealDate(clock()).toISOString());
          const fate = rng.weighted({ won: 0.28, lost: 0.14, open: 0.58 });
          if (fate !== "open") {
            q.push(clock() + rng.int(2, 9) * DAY, () => {
              const l = crm.getLead(r.lead_id);
              if (!l || l.status !== "negotiating") return;
              if (fate === "won") crm.setStatus(l.id, "won");
              else crm.setStatus(l.id, "lost", { lostReason: rng.pick(["予算の都合で見送り", "現行契約の満了まで保留", "社内で別案に決定"]) });
            });
          }
        }
      }
    }

    /* ------------------------- 1日のサイクル ------------------------- */
    async function cycle(day: number) {
      const t0 = day + 9 * HOUR + rng.int(0, 4) * MIN;
      setClock(t0);
      const tick = (sec: number) => setClock(clock() + sec * 1000);
      const weekend = isWeekend(day);
      const recent = END - day < 2 * DAY;

      await store.recordRun("cycle", "", async () => {
        const stepsDone: string[] = [];
        for (const c of CFG) {
          const p = planFor(c.id);
          await store.recordRun("manager", c.id, async () => {
            tick(rng.int(1, 3));
            return {
              ok: true,
              count: p.daily.newLeads,
              summary: `今日の計画: 新規候補${p.daily.newLeads}・初回配信${p.daily.firstTouches}・架電${p.daily.calls}（今月 ${p.actual}/${p.target}・見込み ${p.projected}）`,
            };
          });
          // 発掘（Web検索）＋調査（公式サイトで裏取り）の代わりに、架空の候補を登録
          const perDay = c.leads / (DAYS + 1);
          const n = Math.max(0, Math.round(perDay * (weekend ? 0.45 : 1.18) + (rng.next() - 0.5) * 3));
          const created: { verified: string; rank: string }[] = [];
          await store.recordRun("scout", c.id, async () => {
            for (let i = 0; i < n; i++) {
              tick(rng.int(8, 40));
              const l = makeLead(c, clock(), recent);
              created.push({ verified: String(l.meta.verified), rank: String(l.meta.rank ?? "") });
            }
            return { ok: true, count: n, summary: n ? `候補${n}件を登録（重複除外${rng.int(0, 4)}件・検索${rng.int(3, 6)}回）` : "今日は新規発掘なし" };
          });
          await store.recordRun("analyzer", c.id, async () => {
            tick(rng.int(20, 120));
            const yes = created.filter((x) => x.verified === "yes");
            const cnt = (r: string) => yes.filter((x) => x.rank === r).length;
            const inv = created.filter((x) => x.verified === "invalid").length;
            const pending = created.filter((x) => x.verified === "no").length;
            return {
              ok: true,
              count: created.length,
              summary: created.length
                ? `${created.length}件を調査: 確認済み${yes.length}（A:${cnt("A")} B:${cnt("B")} C:${cnt("C")}）・無効${inv}${pending ? `・調査待ち${pending}` : ""}`
                : "調査する候補はありません",
            };
          });
        }
        await store.recordRun("inbox", "", async () => {
          tick(rng.int(2, 10));
          const m = await inbox.processInbox({ limit: 50 });
          return { ok: m.ok, count: m.count, summary: m.summary };
        });
        await store.recordRun("writer", "", async () => {
          let created = 0,
            leads = 0;
          for (let i = 0; i < 4; i++) {
            const r = crm.runTick(new Date(clock()));
            created += r.created;
            leads = r.leads;
            if (!r.created) break;
          }
          tick(rng.int(2, 8));
          return { ok: true, count: created, summary: `シーケンス: 期日が来たドラフトを${created}件生成（対象リード${leads}件）` };
        });
        // A/Bテスト: 勝者確定 → oa は次の実験へ
        const concluded = exps.autoConcludeExperiments().concluded;
        for (const x of concluded) stepsDone.push(`実験「${x.name}」の勝者を案${x.winner}に確定`);
        if (!secondOaExperiment && !exps.runningExperiment("oa", "A1") && exps.listExperiments({ businessId: "oa", status: "concluded" }).length) {
          secondOaExperiment = true;
          addExp("oa", "A1", "cta_position", 150, [1.25, 0.9]);
        }
        await store.recordRun("writer", "", async () => {
          const r = await personalizeDrafts({ limit: 2000 });
          tick(rng.int(5, 30));
          return r;
        });
        await store.recordRun("reviewer", "", async () => {
          const r = await reviewDrafts({ limit: 2000 });
          tick(rng.int(5, 30));
          return r;
        });
        let sent = { email: 0, line: 0, form: {} as Record<string, number> };
        await store.recordRun("sender", "", async () => {
          sent = doSends(clock());
          return { ok: true, count: sent.email, summary: `送信 ${sent.email}件` };
        });
        await store.recordRun("line", "", async () => {
          tick(rng.int(1, 5));
          return { ok: true, count: sent.line, summary: sent.line ? `LINE送信 ${sent.line}件` : "送るLINEはありません" };
        });
        await store.recordRun("form", "", async () => {
          tick(rng.int(5, 20));
          const f = sent.form;
          const parts = [`送信 ${f.submitted ?? 0}件`];
          if (f.captcha) parts.push(`CAPTCHA ${f.captcha}件`);
          if (f.refused) parts.push(`営業お断り ${f.refused}件`);
          if (f.unsupported) parts.push(`対応不可 ${f.unsupported}件`);
          if (f.failed) parts.push(`失敗 ${f.failed}件`);
          return { ok: !f.failed, count: f.submitted ?? 0, summary: parts.join("・") };
        });
        const total = sent.email + sent.line + (sent.form.submitted ?? 0);
        return {
          ok: true,
          count: CFG.length,
          summary: `${CFG.length}事業を実行: 送信${total}件（メール${sent.email}・LINE${sent.line}・フォーム${sent.form.submitted ?? 0}）${stepsDone.length ? `・${stepsDone.join("・")}` : ""}（デモ）`,
        };
      });
    }

    /* ------------------------- スケジュール ------------------------- */
    for (let day = START; day <= jstDayStart(END); day += DAY) {
      q.push(day + 9 * HOUR, () => cycle(day));
      if (!isWeekend(day)) {
        for (const c of CFG) {
          const cap = Math.round(c.callsPerDay * (0.8 + rng.next() * 0.4));
          q.push(day + 10 * HOUR + rng.int(0, 20) * MIN, () => void doCalls(c.id, clock(), day + 12 * HOUR, Math.ceil(cap * 0.45)));
          q.push(day + 13 * HOUR + 30 * MIN + rng.int(0, 20) * MIN, () => void doCalls(c.id, clock(), day + 17 * HOUR + 30 * MIN, Math.ceil(cap * 0.55)));
        }
      }
      for (let h = 8; h <= 20; h++) {
        q.push(day + h * HOUR + 3 * MIN, async () => {
          await reminders.sendDueReminders(new Date(clock()));
        });
      }
      q.push(day + 19 * HOUR + 30 * MIN, () => settleAppointments(clock()));
      if (jstWeekday(day) === 1) q.push(day + 8 * HOUR + 5 * MIN, async () => void (await reports.sendWeeklyReport(new Date(clock()))));
    }

    let processed = 0;
    for (let ev = q.shift(); ev; ev = q.shift()) {
      if (ev.t > END) continue;
      setClock(ev.t);
      await ev.fn();
      processed++;
      if (processed % 500 === 0) log(`  … ${processed} events（${jstLocal(ev.t)}）`);
    }

    /* ------------------------- 仕上げ ------------------------- */
    setClock(END);
    // 未特定の受信（人の紐付け待ち）を少し
    for (const [from, subject, body] of [
      ["k.ono@unknown.example.jp", "先日のご案内について", "以前お電話をいただいた件で、資料を送っていただけますか？"],
      ["hello@newshop.example.jp", "お問い合わせ", "ホームページを拝見しました。料金を教えてください。"],
    ] as const) {
      setClock(END - rng.int(1, 6) * HOUR);
      const id = inbox.addManualInbound({ fromAddr: from, subject, body, channel: "email" });
      if (id) await inbox.processOne(id);
    }
    setClock(END);

    // 返信が少ない事業・期間には「資料受け取りました」等の一言返信を足す（ファネル: 返信 ≥ アポ を保つ）
    const analytics = await import("../../src/lib/auto/analytics");
    for (const kind of ["30d", "month"]) {
      const period = analytics.resolvePeriod({ kind }, new Date(END));
      for (const c of CFG) {
        const f = Object.fromEntries(analytics.getAnalytics({ businessId: c.id, period, now: new Date(END) }).funnel.map((x) => [x.key, x.value]));
        let need = f.appointment - f.replied + rng.int(3, 8);
        if (need <= 0) continue;
        const cands = db
          .prepare(
            `SELECT o.lead_id, MAX(o.sent_at) AS last FROM outbox o JOIN leads l ON l.id=o.lead_id
              WHERE o.status='sent' AND o.channel IN ('email','line','form') AND o.sent_at>=? AND o.sent_at<? AND l.business_id=? AND l.unsubscribed=0
                AND (l.email!='' OR l.line_id!='')
                AND NOT EXISTS (SELECT 1 FROM inbound_messages m WHERE m.lead_id=o.lead_id)
              GROUP BY o.lead_id ORDER BY o.lead_id`,
          )
          .all(period.from, period.to, c.id) as { lead_id: string; last: string }[];
        for (const cand of cands) {
          if (need <= 0) break;
          const last = Date.parse(cand.last);
          const at = Math.min(END - 5 * MIN, last + rng.int(30, 60 * 30) * MIN);
          if (at <= last) continue;
          setClock(at);
          const l = crm.getLead(cand.lead_id)!;
          const viaLine = !!l.lineId && (!l.email || rng.chance(0.5));
          const id = inbox.addManualInbound({
            leadId: l.id,
            fromAddr: viaLine ? l.lineId : l.email,
            subject: viaLine ? "" : "Re: ご案内の件",
            body: rng.pick(["ご案内ありがとうございます。受け取りました。", "資料ありがとうございます。社内で共有します。", "拝見しました。担当に回しておきます。"]),
            channel: viaLine ? "line" : "email",
          });
          if (id) await inbox.processOne(id);
          need--;
        }
      }
    }
    setClock(END);
    exps.clearExperimentCache();

    /* ------------------------- デモ用ログイン ------------------------- */
    // ログイン機能（src/lib/auth.ts）があれば、デモ用の管理者を1人作る。無い・未完成なら何もしない。
    let login: SeedSummary["login"] = null;
    try {
      const spec = "../../src/lib/auth"; // 静的に解決させない（認証まわりは別作業で変わり得るため）
      const auth = (await import(spec)) as { createUser?: (u: string, p: string, r: "admin" | "member") => Promise<unknown> };
      if (typeof auth.createUser === "function") {
        await auth.createUser(DEMO_LOGIN.username, DEMO_LOGIN.password, "admin");
        login = { ...DEMO_LOGIN };
      }
    } catch (e) {
      log(`（デモ用ログインは作成しませんでした: ${e instanceof Error ? e.message : String(e)}）`);
    }

    /* ------------------------- 集計 ------------------------- */
    const monthStart = store.monthStartJst(new Date(END));
    const since30 = new RealDate(END - 30 * DAY).toISOString();
    const one = (sql: string, ...args: string[]) => Number((db.prepare(sql).get(...args) as { n: number }).n) || 0;
    const businesses = CFG.map((c) => ({
      id: c.id,
      leads: one("SELECT COUNT(*) AS n FROM leads WHERE business_id=?", c.id),
      sent: one("SELECT COUNT(*) AS n FROM outbox o JOIN leads l ON l.id=o.lead_id WHERE o.status='sent' AND o.channel!='call' AND l.business_id=?", c.id),
      replies: one("SELECT COUNT(*) AS n FROM inbound_messages m JOIN leads l ON l.id=m.lead_id WHERE l.business_id=?", c.id),
      calls: one("SELECT COUNT(*) AS n FROM call_logs c JOIN leads l ON l.id=c.lead_id WHERE l.business_id=?", c.id),
      appointmentsMtd: store.countMonthAppointments(c.id, new Date(END)),
      appointments30d: one("SELECT COUNT(*) AS n FROM appointments WHERE business_id=? AND status!='canceled' AND created_at>=?", c.id, since30),
    }));
    const totals: Record<string, number> = {};
    for (const tname of ["leads", "outbox", "inbound_messages", "call_logs", "appointments", "agent_runs", "form_submissions", "experiment_assignments", "appointment_reminders", "weekly_reports", "booking_events", "activities"]) {
      try {
        totals[tname] = one(`SELECT COUNT(*) AS n FROM ${tname}`);
      } catch {
        totals[tname] = 0;
      }
    }
    void monthStart;
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    return { dbPath, from: new RealDate(START).toISOString(), to: new RealDate(END).toISOString(), businesses, totals, login, ms: RealDate.now() - started };
  } finally {
    uninstallClock();
    uninstallUuid();
  }
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function argOf(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const isMain = !!process.argv[1] && pathToFileURL(resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();
if (isMain) {
  const dbPath = resolve(argOf("--db") ?? defaultDemoDbPath());
  const seed = argOf("--seed") ? Number(argOf("--seed")) : undefined;
  console.log(`デモDBを作成します: ${dbPath}`);
  seedDemo({ dbPath, seed })
    .then((s) => {
      console.log(`\n完了（${(s.ms / 1000).toFixed(1)}秒）期間 ${s.from} 〜 ${s.to}`);
      console.table(s.businesses);
      console.log(s.totals);
      if (s.login) console.log(`デモ用ログイン: ${s.login.username} / ${s.login.password}`);
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
