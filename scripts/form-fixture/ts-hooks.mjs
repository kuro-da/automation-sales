// node で src/lib の TypeScript を直接読み込むための解決フック（拡張子なし import と "@/..." を .ts に解決）
import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

registerHooks({
  resolve(specifier, context, next) {
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(path.join(SRC, spec.slice(2))).href;
    const isRel = spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("file:");
    if (isRel && context.parentURL?.startsWith("file:") && !context.parentURL.includes("/node_modules/")) {
      const base = spec.startsWith("file:") ? fileURLToPath(spec) : path.resolve(path.dirname(fileURLToPath(context.parentURL)), spec);
      if (!/\.[cm]?[jt]sx?$/.test(base)) {
        for (const cand of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
          if (existsSync(cand) && statSync(cand).isFile()) return next(pathToFileURL(cand).href, context);
        }
      }
      return next(spec.startsWith("file:") ? spec : pathToFileURL(base).href, context);
    }
    return next(spec, context);
  },
});
