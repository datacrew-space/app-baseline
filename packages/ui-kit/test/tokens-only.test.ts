// @vitest-environment node
// The look comes only from tokens: these tests fail when a style value appears anywhere else.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { lintProject, MEDIA_WIDTH } from "../../design-tooling/lint.mjs";
import { flattenTokens, tokensToCss } from "../../design-tooling/tokens-to-css.mjs";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const read = (path: string) => readFileSync(here(path), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = JSON.parse(read("../templates/tokens.json"));
const SOURCE = here("../src/");
const STYLESHEET = "components/components.css";

/** The exceptions this package documents, given to lint exactly. Everything else is breach. */
const options = (src: string) => ({
  css: join(src, STYLESHEET),
  src,
  prefix: "--ds-",
  breakpoint: tokens.size["breakpoint-narrow"].$value as string,
  allowVars: ["--kit-fill"],
  allowInlineStyle: ["components/Slider.tsx:--kit-fill"],
});

/** Every `--ds-*` variable a stylesheet reads that `tokensCss` does not define. */
const undefinedVariables = (css: string, tokensCss: string) => {
  const used = new Set([...strip(css).matchAll(/var\((--ds-[a-z0-9-]+)\)/g)].map((match) => match[1]));
  return [...used].filter((name) => !tokensCss.includes(`  ${name}:`));
};

const scratch: string[] = [];
const copyOfSource = () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-lint-"));
  scratch.push(dir);
  cpSync(SOURCE, dir, { recursive: true });
  return dir;
};
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("lint", () => {
  it("passes on the package, with the documented exceptions", () => {
    const { findings, allowedMedia, filesChecked } = lintProject(options(SOURCE));
    expect(findings).toEqual([]);
    expect(filesChecked).toBeGreaterThan(10);
    expect(allowedMedia.map((media: { width: string }) => media.width)).toEqual([tokens.size["breakpoint-narrow"].$value]);
  });

  it("fails on a planted hex colour in the stylesheet", () => {
    const src = copyOfSource();
    const sheet = join(src, STYLESHEET);
    writeFileSync(sheet, `${readFileSync(sheet, "utf8")}\n.kit-planted { color: #ff00aa; }\n`);
    const { findings } = lintProject(options(src));
    expect(findings.map((finding: { kind: string; literal: string }) => [finding.kind, finding.literal])).toEqual([["colour", "#ff00aa"]]);
  });

  it("fails on a planted inline style in a component", () => {
    const src = copyOfSource();
    const file = join(src, "components", "Section.tsx");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nexport const Planted = () => <p style={{ margin: 0 }} />;\n`);
    const { findings } = lintProject(options(src));
    expect(findings.map((finding: { kind: string; file: string }) => [finding.kind, finding.file])).toEqual([["style-attribute", "components/Section.tsx"]]);
  });

  it("fails without the exceptions: the slider's inline fill and the breakpoint are named", () => {
    const { findings } = lintProject({ css: join(SOURCE, STYLESHEET), src: SOURCE, prefix: "--ds-" });
    const kinds = new Set(findings.map((finding: { kind: string }) => finding.kind));
    expect(kinds).toEqual(new Set(["foreign-variable", "length-or-duration", "style-attribute"]));
    expect(findings.some((finding: { file: string }) => finding.file === "components/Slider.tsx")).toBe(true);
  });
});

describe("tokens", () => {
  const tokensCss = tokensToCss(tokens);

  it("every --ds variable components.css reads is generated from the example tokens.json", () => {
    const used = new Set([...strip(read("../src/components/components.css")).matchAll(/var\((--ds-[a-z0-9-]+)\)/g)].map((match) => match[1]));
    expect(used.size).toBeGreaterThan(30);
    expect(undefinedVariables(read("../src/components/components.css"), tokensCss)).toEqual([]);
  });

  it("names a variable that the tokens do not define", () => {
    expect(undefinedVariables(".kit-x { color: var(--ds-color-nope); }", tokensCss)).toEqual(["--ds-color-nope"]);
    const withoutLine = structuredClone(tokens);
    delete withoutLine.color.line;
    expect(undefinedVariables(read("../src/components/components.css"), tokensToCss(withoutLine))).toContain("--ds-color-line");
  });

  it("the example tokens hold no token the stylesheet does not read, except the breakpoint's record", () => {
    const css = strip(read("../src/components/components.css"));
    const unused = Object.keys(flattenTokens(tokens))
      .map((name) => `--ds-${name.replaceAll(".", "-")}`)
      .filter((name) => !css.includes(`var(${name})`));
    expect(unused).toEqual(["--ds-size-breakpoint-narrow"]);
  });

  it("the stylesheet's only variable outside --ds is the slider fill", () => {
    const css = strip(read("../src/components/components.css")).replace(MEDIA_WIDTH, "");
    const foreign = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]).filter((name) => !name.startsWith("--ds-")));
    expect([...foreign]).toEqual(["--kit-fill"]);
  });
});

describe("motion", () => {
  it("keeps the reduced-motion rules", () => {
    const css = strip(read("../src/components/components.css"));
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css.slice(css.indexOf("prefers-reduced-motion"))).toContain("transition: none");
  });
});

describe("naming", () => {
  it("uses the kit- class prefix only", () => {
    const css = read("../src/components/components.css");
    const classes = new Set([...strip(css).matchAll(/\.([a-z][a-z0-9-]*)/g)].map((match) => match[1]));
    expect([...classes].filter((name) => !name.startsWith("kit-"))).toEqual([]);
  });
});
