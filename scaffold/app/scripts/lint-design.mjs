// design-tooling's lint on the pages package: the same tokens-only rules the kit holds itself to. The kit's
// stylesheet is the vendored one; here the rule is that the pages carry no class, style or colour of their own.
//   node scripts/lint-design.mjs [--src packages/pages/src]
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { lintProject } from "@datacrew-space/design-tooling/lint.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The findings for the source folder `src`, with `web/app/globals.css` as the one stylesheet. */
export function lintPages(src) {
  return lintProject({ css: resolve(root, "web/app/globals.css"), src, prefix: "--ds-" });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { src: { type: "string", default: resolve(root, "packages/pages/src") } } });
  const { findings, filesChecked } = lintPages(values.src);
  for (const { file, line, kind, literal } of findings) console.error(`${file}:${line} ${kind} ${literal}`);
  if (findings.length) process.exit(1);
  console.log(`ok: ${filesChecked} page source files take their style only from tokens`);
}
