/**
 * リスト一括取り込みの試験（使い捨てDB・外部送信なし）。
 *   npm run test:import
 * Shift_JIS / UTF-8 BOM / セル内改行 / xlsx / 見出し自動割り当て / 重複（ファイル内・既存）/ 不備 / 取り消し。
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "autosales-import-"));
process.env.DATABASE_PATH = join(dir, "import.db");
process.env.ANTHROPIC_API_KEY = "";
process.env.MAIL_MODE = "dry";
process.env.FORM_MODE = "dry";
process.env.AUTOPILOT_DISABLED = "1";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));

let passed = 0;
async function step(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

async function main() {
  const imp = await import("../src/lib/auto/importer");
  const crm = await import("../src/lib/crm");
  const store = await import("../src/lib/auto/store");
  const { getDb } = await import("../src/lib/db");
  const ExcelJS = (await import("exceljs")).default;
  const BIZ = "oa";

  console.log("リスト一括取り込み試験");

  await step("正規化: 電話・メール・URL・住所", () => {
    assert.deepEqual(imp.normalizePhone("０６－１２３４－５６７８"), { value: "06-1234-5678", valid: true });
    assert.deepEqual(imp.normalizePhone("03(1234)5678"), { value: "03-1234-5678", valid: true });
    assert.equal(imp.normalizePhone("+81 90-1234-5678").value, "090-1234-5678");
    assert.equal(imp.normalizePhone("TEL:0120-123-456").valid, true);
    assert.equal(imp.normalizePhone("1234").valid, false);
    assert.equal(imp.normalizePhone("").valid, true);
    assert.deepEqual(imp.normalizeEmail("ＩＮＦＯ＠Example.co.jp"), { value: "info@example.co.jp", valid: true });
    assert.equal(imp.normalizeEmail("mailto:a@b.example; c@d.example").value, "a@b.example");
    assert.equal(imp.normalizeEmail("not-an-email").valid, false);
    assert.equal(imp.normalizeWebUrl("www.example.co.jp").value, "https://www.example.co.jp/");
    assert.equal(imp.normalizeWebUrl("localhost").valid, false);
    assert.deepEqual(imp.splitAddress("〒530-0001 大阪府大阪市北区梅田1-1"), { prefecture: "大阪府", city: "大阪市北区", address: "大阪府大阪市北区梅田1-1" });
    assert.equal(imp.splitAddress("東京千代田区丸の内").prefecture, "東京都");
    assert.equal(imp.splitAddress("京都市中京区").prefecture, "");
    assert.equal(imp.splitAddress("北海道上川郡東川町").city, "上川郡東川町");
    assert.equal(imp.normalizePrefecture("福岡"), "福岡県");
  });

  await step("見出しの自動割り当て（日本語・英語の同義語）", () => {
    const m = imp.autoMap(["企業名", "氏名", "TEL", "E-mail", "HP", "お問い合わせフォーム", "所在地", "都道府県", "市区町村", "業態", "メモ", "LINE ID", "役職", "部署", "謎の列"]);
    assert.deepEqual(m, ["company", "contactName", "phone", "email", "website", "contactForm", "address", "prefecture", "city", "type", "notes", "lineId", "title", "department", ""]);
    const e = imp.autoMap(["Company Name", "Contact", "Email Address", "Phone Number", "Website", "Address", "Industry", "Notes"]);
    assert.deepEqual(e, ["company", "contactName", "email", "phone", "website", "address", "type", "notes"]);
    // 「会社名」と「会社URL」が両方ある場合に取り違えない
    assert.deepEqual(imp.autoMap(["会社URL", "会社名"]), ["website", "company"]);
  });

  await step("CSV: 引用符・\"\"・セル内改行・CRLF・TSV", () => {
    const rows = imp.parseDelimited('a,"b ""q""","c\r\nd"\r\n1,2,3\r\n', ",");
    assert.deepEqual(rows, [["a", 'b "q"', "c\r\nd"], ["1", "2", "3"]]);
    assert.deepEqual(imp.parseDelimited("x\ty\n1\t2", "\t"), [["x", "y"], ["1", "2"]]);
  });

  let sjisStage = "";
  await step("Shift_JIS の CSV を文字化けなく読む（機種依存文字 ㈱・髙・① を含む）", async () => {
    const t = await imp.parseFile(fixture("import-sjis.csv"), "import-sjis.csv");
    assert.equal(t.encoding, "Shift_JIS");
    assert.equal(t.headers[0], "会社名");
    assert.equal(t.rows.length, 3);
    assert.equal(t.rows[1][0], "㈱髙橋工業");
    assert.match(t.rows[1][7], /①/);
    sjisStage = imp.stageUpload(t, "import-sjis.csv");
  });

  await step("Shift_JIS: 正規化と重複（ファイル内・会社名）", () => {
    const st = imp.getStaged(sjisStage)!;
    const a = imp.analyzeRows(st.rows, { businessId: BIZ, mapping: imp.autoMap(st.headers), skipNoContact: true });
    assert.deepEqual([a.counts.new, a.counts.dup_file, a.counts.invalid], [2, 1, 0]);
    const [r1, r2, r3] = a.rows;
    assert.equal(r1.lead.phone, "06-1234-5678");
    assert.equal(r1.lead.email, "info@sample-shoji.example");
    assert.equal(r1.lead.meta.website, "https://www.sample-shoji.example/");
    assert.equal(r1.lead.meta.area, "大阪府");
    assert.equal(r1.lead.meta.city, "大阪市北区");
    assert.equal(r1.lead.meta.type, "卸売");
    assert.equal(r2.lead.phone, "03-1234-5678");
    assert.equal(r2.lead.meta.area, "東京都");
    assert.equal(r3.status, "dup_file");
    assert.match(r3.reasons[0], /2行目と会社名が一致/);
  });

  let utfStage = "";
  await step("UTF-8 BOM の CSV（セル内改行・\"\"・不備・連絡先なし・ポータルURL）", async () => {
    const t = await imp.parseFile(fixture("import-utf8bom.csv"), "import-utf8bom.csv");
    assert.equal(t.encoding, "UTF-8 (BOM)");
    assert.equal(t.headers[0], "企業名"); // BOM が見出しに混ざらない
    assert.equal(t.rows.length, 5);
    assert.equal(t.rows[0][0], '株式会社 "引用" テスト');
    assert.equal(t.rows[0][9], "1行目\r\n2行目, カンマ入り");
    utfStage = imp.stageUpload(t, "import-utf8bom.csv");
    const st = imp.getStaged(utfStage)!;
    const a = imp.analyzeRows(st.rows, { businessId: BIZ, mapping: imp.autoMap(st.headers), skipNoContact: true });
    const by = (co: string) => a.rows.find((r) => r.lead.company === co || r.raw[0] === co)!;
    assert.equal(by('株式会社 "引用" テスト').status, "new");
    assert.equal(by('株式会社 "引用" テスト').lead.meta.contactForm, "https://quote-test.example/contact");
    assert.equal(by('株式会社 "引用" テスト').lead.meta.area, "福岡県");
    assert.equal(by("メールだけ不正株式会社").status, "invalid");
    assert.match(by("メールだけ不正株式会社").warnings[0], /メール形式が不正/);
    assert.equal(by("名無し").status, "new"); // 会社名なし → 担当者名で登録
    assert.equal(by("連絡先なし株式会社").status, "no_contact");
    assert.equal(by("ポータル掲載株式会社").status, "new");
    // 連絡先なしを取り込む設定にすると new になる
    const b = imp.analyzeRows(st.rows, { businessId: BIZ, mapping: imp.autoMap(st.headers), skipNoContact: false });
    assert.equal(b.counts.no_contact, 0);
  });

  await step("xlsx（先頭の表示シート・数値/リンク/リッチテキストのセル）", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("リスト");
    ws.addRow(["店舗名", "担当者", "電話", "メール", "Webサイト", "住所"]);
    ws.addRow(["カフェ・エクセル", "伊藤", "0451112222", { text: "ito@cafe-excel.example", hyperlink: "mailto:ito@cafe-excel.example" }, "cafe-excel.example", "神奈川県横浜市西区みなとみらい1"]);
    ws.addRow([{ richText: [{ text: "株式会社" }, { text: "リッチ" }] }, "", "", "", "https://rich.example/", "愛知県名古屋市中区"]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const t = await imp.parseFile(buf, "list.xlsx");
    assert.equal(t.format, "xlsx");
    assert.deepEqual(t.headers.slice(0, 3), ["店舗名", "担当者", "電話"]);
    assert.equal(t.rows[0][3], "ito@cafe-excel.example");
    assert.equal(t.rows[1][0], "株式会社リッチ");
    const a = imp.analyzeRows(t.rows, { businessId: BIZ, mapping: imp.autoMap(t.headers), skipNoContact: true });
    assert.equal(a.rows[0].lead.phone, "0451112222");
    assert.equal(a.rows[0].lead.meta.city, "横浜市西区");
    assert.equal(a.rows[1].lead.meta.city, "名古屋市中区");
    assert.equal(a.counts.new, 2);
    // 拡張子 xlsx だが中身が壊れている
    await assert.rejects(imp.parseFile(new TextEncoder().encode("a,b"), "bad.xlsx"), imp.ImportError);
    await assert.rejects(imp.parseFile(new Uint8Array(0), "empty.csv"), imp.ImportError);
  });

  await step("既存リードとの重複（会社名・メール・電話・ドメイン。ポータルのドメインは対象外。事業ごと）", () => {
    crm.createLead({ businessId: BIZ, company: "株式会社既存A", email: "boss@dup-mail.example" });
    crm.createLead({ businessId: BIZ, company: "既存B", phone: "092-555-6666" });
    crm.createLead({ businessId: BIZ, company: "既存C", meta: { website: "https://www.dup-domain.example/" } });
    crm.createLead({ businessId: BIZ, company: "既存D", meta: { website: "https://tabelog.com/osaka/X/" } });
    crm.createLead({ businessId: "agency", company: "別事業の会社" });
    const rows = [
      ["既存A", "", "", ""],
      ["新しい会社1", "BOSS@dup-mail.example", "", ""],
      ["新しい会社2", "", "０９２‐５５５‐６６６６", ""],
      ["新しい会社3", "", "", "http://dup-domain.example/about"],
      ["新しい会社4", "", "", "https://tabelog.com/osaka/Y/"],
      ["別事業の会社", "x@other.example", "", ""],
    ];
    const a = imp.analyzeRows(rows, { businessId: BIZ, mapping: ["company", "email", "phone", "website"], skipNoContact: false });
    assert.deepEqual(a.rows.map((r) => r.status), ["dup_existing", "dup_existing", "dup_existing", "dup_existing", "new", "new"]);
    assert.match(a.rows[1].reasons[0], /メール/);
    assert.match(a.rows[2].reasons[0], /電話番号/);
    assert.match(a.rows[3].reasons[0], /ドメイン/);
  });

  let jobId = "";
  await step("取り込み確定: 1トランザクション・meta（verified/importJob）・import_jobs・二重確定しない", () => {
    const before = crm.listLeads({ businessId: BIZ }).length;
    const st = imp.getStaged(utfStage)!;
    const job = imp.commitImport(utfStage, {
      businessId: BIZ,
      mapping: imp.autoMap(st.headers),
      source: "購入リスト_テスト",
      verified: "no",
      skipNoContact: true,
      autoStart: true,
    });
    jobId = job.id;
    assert.equal(job.counts.imported, 3);
    assert.equal(job.counts.invalid, 1);
    assert.equal(job.counts.no_contact, 1);
    assert.ok((job.counts.drafts ?? 0) >= 1, "シーケンスが開始される");
    assert.equal(job.mapping["企業名"], "company");
    const leads = crm.listLeads({ businessId: BIZ }).filter((l) => l.meta.importJob === jobId);
    assert.equal(leads.length, 3);
    assert.equal(crm.listLeads({ businessId: BIZ }).length, before + 3);
    for (const l of leads) {
      assert.equal(l.meta.verified, "no");
      assert.equal(l.source, "購入リスト_テスト");
    }
    const q = leads.find((l) => l.company.includes("引用"))!;
    assert.equal(q.phone, "092-111-2222");
    assert.equal(q.notes, "1行目 2行目, カンマ入り");
    // 同じアップロードをもう一度確定しても二重登録しない
    const again = imp.commitImport(utfStage, { businessId: BIZ, mapping: imp.autoMap(st.headers), verified: "no" });
    assert.equal(again.id, jobId);
    assert.equal(crm.listLeads({ businessId: BIZ }).length, before + 3);
    assert.equal(imp.listImportJobs()[0].id, jobId);
  });

  await step("取り込まなかった行のCSV（BOM付き UTF-8・理由つき・数式インジェクション対策）", () => {
    const r = imp.jobRejectedCsv(jobId)!;
    assert.ok(r.csv.startsWith("﻿行,判定,理由,企業名"));
    assert.match(r.csv, /不備/);
    assert.match(r.csv, /連絡先なし/);
    assert.match(r.csv, /メール形式が不正/);
    assert.match(imp.rejectedCsv(["a"], [{ line: 2, status: "invalid", reasons: [], raw: ["=HYPERLINK(1)"] }]), /"'=HYPERLINK\(1\)"/);
  });

  await step("2回目の取り込みでは既存として重複判定される", () => {
    const st = imp.getStaged(sjisStage)!;
    const job = imp.commitImport(sjisStage, { businessId: BIZ, mapping: imp.autoMap(st.headers), verified: "yes" });
    assert.equal(job.counts.imported, 2);
    const t = imp.parseDelimited("会社名,電話\n株式会社サンプル商事,\n", ",");
    const a = imp.analyzeRows(t.slice(1), { businessId: BIZ, mapping: imp.autoMap(t[0]), skipNoContact: false });
    assert.equal(a.rows[0].status, "dup_existing");
    const l = crm.listLeads({ businessId: BIZ }).find((x) => x.meta.importJob === job.id)!;
    assert.equal(l.meta.verified, "yes");
  });

  await step("取り消し: 送信済み・アポのあるリードは残し、それ以外は削除", () => {
    const leads = crm.listLeads({ businessId: BIZ }).filter((l) => l.meta.importJob === jobId);
    const [sent, appt] = leads;
    getDb().prepare("UPDATE outbox SET status='sent', sent_at=? WHERE lead_id=?").run(new Date().toISOString(), sent.id);
    assert.ok(store.createAppointment({ leadId: appt.id, source: "manual" }));
    const r = imp.undoImport(jobId);
    assert.equal(r.deleted, 1);
    assert.equal(r.kept, 2);
    assert.ok(r.keptReasons.some((x) => x.includes("送信済み")));
    assert.ok(r.keptReasons.some((x) => x.includes("アポあり")));
    const left = crm.listLeads({ businessId: BIZ }).filter((l) => l.meta.importJob === jobId);
    assert.deepEqual(left.map((l) => l.id).sort(), [sent.id, appt.id].sort());
    const deletedId = leads.find((l) => l.id !== sent.id && l.id !== appt.id)!.id;
    assert.equal(crm.getLead(deletedId), null);
    assert.equal(crm.listOutbox({ leadId: deletedId }).length, 0);
    const job = imp.getImportJob(jobId)!;
    assert.ok(job.undoneAt);
    assert.equal(job.undoResult?.deleted, 1);
  });

  await step("上限: 20,000行を超えるファイルは断る", async () => {
    const big = "会社名\n" + Array.from({ length: imp.MAX_ROWS + 1 }, (_, i) => `会社${i}`).join("\n");
    await assert.rejects(imp.parseFile(new TextEncoder().encode(big), "big.csv"), /上限/);
  });

  await step("性能: 5,000行の判定が速い", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => [`性能テスト${i}株式会社`, `03-${String(1000 + (i % 9000)).padStart(4, "0")}-${String(i).padStart(4, "0")}`, `p${i}@perf.example`]);
    const t0 = Date.now();
    const a = imp.analyzeRows(rows, { businessId: BIZ, mapping: ["company", "phone", "email"], skipNoContact: true });
    assert.equal(a.counts.new, 5000);
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
  });

  console.log(`\n${passed} 件すべて成功`);
}

main()
  .then(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
