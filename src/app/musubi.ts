"use server";
import { requireUser } from "@/lib/auth";
import { catalog, shop } from "@/lib/agri";

export async function loadMusubi() {
  await requireUser();
  try {
    const response = await fetch(shop,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
    if (!response.ok) return [];
    const bytes = await response.arrayBuffer();
    const charset = response.headers.get("content-type")?.match(/charset=([\w-]+)/i)?.[1];
    return catalog(new TextDecoder(charset || "utf-8").decode(bytes));
  } catch {
    return [];
  }
}
