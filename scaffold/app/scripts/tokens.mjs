// Generate web/app/tokens.css from tokens.json with design-tooling, or with --check fail when the committed
// file is not what the tokens would generate.
//   node scripts/tokens.mjs [--check] [--tokens tokens.json] [--out web/app/tokens.css]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "@datacrew-space/design-tooling/is-main.mjs";
import { tokensToCss } from "@datacrew-space/design-tooling/tokens-to-css.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The CSS that `tokensFile` generates. */
export function generate(tokensFile) {
  return tokensToCss(JSON.parse(readFileSync(tokensFile, "utf8")));
}

/** Names the stale or missing file, or returns nothing when `out` is what `tokensFile` generates. */
export function staleness(tokensFile, out) {
  if (!existsSync(out)) return `${out} does not exist`;
  if (readFileSync(out, "utf8") !== generate(tokensFile)) return `${out} is stale against ${tokensFile}`;
  return undefined;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean" },
      tokens: { type: "string", default: resolve(root, "tokens.json") },
      out: { type: "string", default: resolve(root, "web/app/tokens.css") },
    },
  });
  if (values.check) {
    const problem = staleness(values.tokens, values.out);
    if (problem) {
      console.error(`${problem}. Run \`npm run tokens\` and commit the result.`);
      process.exit(1);
    }
    console.log(`${values.out} matches ${values.tokens}`);
  } else {
    writeFileSync(values.out, generate(values.tokens));
    console.log(`wrote ${values.out}`);
  }
}
