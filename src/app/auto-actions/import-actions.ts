"use server";

import { requireUser } from "@/lib/auth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import {
  analyzeImport,
  commitImport,
  ImportError,
  STATUS_LABEL,
  startSequenceForJob,
  undoImport,
  type ImportCounts,
  type Mapping,
  type RowStatus,
} from "@/lib/auto/importer";
import { FIELDS, type FieldKey } from "@/lib/auto/importer";

export interface PreviewRow {
  line: number;
  status: RowStatus;
  statusLabel: string;
  reasons: string[];
  warnings: string[];
  company: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  contactForm: string;
  area: string;
  city: string;
  type: string;
}

export interface PreviewResult {
  ok: boolean;
  error?: string;
  counts?: ImportCounts;
  rows?: PreviewRow[];
}

const INLINE_START_LIMIT = 300;

const VALID = new Set<string>(FIELDS.map((f) => f.key));

function cleanMapping(m: unknown, width: number): Mapping {
  const arr = Array.isArray(m) ? m : [];
  return Array.from({ length: width }, (_, i) => (VALID.has(String(arr[i] ?? "")) ? (String(arr[i]) as FieldKey) : ""));
}

/** 割り当て・事業・オプションを変えるたびに呼ばれる（先頭20行＋件数を返す） */
export async function previewImportAction(input: {
  stageId: string;
  businessId: string;
  mapping: string[];
  skipNoContact: boolean;
}): Promise<PreviewResult> {
  await requireUser();
  try {
    const a = analyzeImport(input.stageId, {
      businessId: input.businessId,
      mapping: cleanMapping(input.mapping, input.mapping.length),
      skipNoContact: !!input.skipNoContact,
    });
    // 先頭20行に加えて、問題のある行も少し見せる
    const first = a.rows.slice(0, 20);
    const issues = a.rows.slice(20).filter((r) => r.status !== "new").slice(0, 10);
    return {
      ok: true,
      counts: a.counts,
      rows: [...first, ...issues].map((r) => ({
        line: r.line,
        status: r.status,
        statusLabel: STATUS_LABEL[r.status],
        reasons: r.reasons,
        warnings: r.warnings,
        company: r.lead.company,
        contactName: r.lead.contactName,
        email: r.lead.email,
        phone: r.lead.phone,
        website: r.lead.meta.website ?? "",
        contactForm: r.lead.meta.contactForm ?? "",
        area: r.lead.meta.area ?? "",
        city: r.lead.meta.city ?? "",
        type: r.lead.meta.type ?? "",
      })),
    };
  } catch (e) {
    return { ok: false, error: e instanceof ImportError ? e.message : `プレビューに失敗しました: ${(e as Error).message}` };
  }
}

/** 確定して取り込む → 結果ページへ */
export async function commitImportAction(input: {
  stageId: string;
  businessId: string;
  mapping: string[];
  source: string;
  verified: "yes" | "no";
  skipNoContact: boolean;
  autoStart: boolean;
}): Promise<{ ok: false; error: string }> {
  await requireUser();
  let jobId = "";
  try {
    const job = commitImport(input.stageId, {
      businessId: input.businessId,
      mapping: cleanMapping(input.mapping, input.mapping.length),
      source: input.source,
      verified: input.verified === "yes" ? "yes" : "no",
      skipNoContact: !!input.skipNoContact,
      autoStart: !!input.autoStart,
      deferStart: true,
    });
    jobId = job.id;
    // 少量はその場で下書きまで作る。大量（runTick が数十秒かかる）は結果ページを先に返してから進める。
    if (input.autoStart && job.counts.imported > 0) {
      if (job.counts.imported <= INLINE_START_LIMIT) startSequenceForJob(job.id);
      else after(() => startSequenceForJob(job.id));
    }
  } catch (e) {
    return { ok: false, error: e instanceof ImportError ? e.message : `取り込みに失敗しました: ${(e as Error).message}` };
  }
  revalidatePath("/leads");
  revalidatePath("/leads/import");
  redirect(`/leads/import/jobs/${jobId}`);
}

/** 「この取り込みを取り消す」 */
export async function undoImportAction(form: FormData) {
  await requireUser();
  const id = String(form.get("jobId") ?? "");
  const back = String(form.get("back") ?? "") === "job" ? `/leads/import/jobs/${id}` : "/leads/import";
  let msg: string;
  try {
    const r = undoImport(id);
    msg = `${r.deleted}件を削除しました` + (r.kept ? `。接触済みの${r.kept}件は残しました` : "");
  } catch (e) {
    msg = e instanceof ImportError ? e.message : `取り消しに失敗しました: ${(e as Error).message}`;
  }
  revalidatePath("/leads");
  revalidatePath("/leads/import");
  redirect(`${back}?msg=${encodeURIComponent(msg)}`);
}
