import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { lintCss, lintProject, lintSource } from "../lint.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const LINT = join(here, "..", "lint.mjs");
const REFERENCE_APP = join(here, "fixtures", "reference-app", "src");
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Write `{ "components/A.tsx": text }` under a fresh src folder and return its path. */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), "lint-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "src", name)), { recursive: true });
    writeFileSync(join(root, "src", name), text);
  }
  return { src: join(root, "src"), css: join(root, "src", "components", "components.css") };
}
const run = (...args) => spawnSync(process.execPath, [LINT, ...args], { encoding: "utf8" });
const css = (text) => lintCss(text, { prefix: "--ds-" }).findings;

describe("lintCss: one test per kind of literal", () => {
  const cases = {
    "hex colour": ["a {\n  color: #abc;\n}", "colour", "#abc"],
    "colour function": ["a { color: lab(50% 40 59); }", "colour", "lab("],
    "color-mix": ["a { background: color-mix(in srgb, red, blue); }", "colour", "color-mix("],
    "named colour": ["a { color: white; }", "colour", ": white"],
    "font-family": ["a { font-family: Arial; }", "font", "font-family:"],
    "font shorthand": ["a { font: 12px serif; }", "font", "font:"],
    "pixel length": ["a { padding: 4px; }", "length-or-duration", "4px"],
    "rem length": ["a { margin: 0 .5rem; }", "length-or-duration", ".5rem"],
    "em length": ["a { width: calc(100% - 2em); }", "length-or-duration", "2em"],
    "millisecond duration": ["a { transition: color 120ms; }", "length-or-duration", "120ms"],
    "second duration": ["a { transition: color 0.2s; }", "length-or-duration", "0.2s"],
    "variable outside the prefix": ["a { color: var(--brand); }", "foreign-variable", "--brand"],
  };
  for (const [name, [text, kind, literal]] of Object.entries(cases)) {
    it(`flags a ${name} with its line`, () => {
      const found = css(text);
      assert.equal(found.length >= 1, true, text);
      assert.equal(found[0].kind, kind);
      assert.equal(found[0].literal.includes(literal.trim()), true, found[0].literal);
      assert.equal(found[0].line, text.includes("\n") ? 2 : 1);
    });
  }

  it("passes a sheet that uses only variables, inherit, keywords and unitless numbers", () => {
    const clean = "a {\n  font: inherit;\n  background: transparent;\n  white-space: nowrap;\n  color: var(--ds-color-ink);\n  padding: 0 var(--ds-space-12);\n  width: 100%;\n  flex: 1;\n  grid-template-columns: minmax(0, 2fr);\n  height: 100dvh;\n}";
    assert.deepEqual(css(clean), []);
  });

  it("ignores literals inside comments but keeps line numbers", () => {
    const found = css("/* color: #fff;\n   padding: 4px; */\na { margin: 3px; }");
    assert.deepEqual(found.map((f) => [f.line, f.literal]), [[3, "3px"]]);
  });
});

describe("lintCss: allowances are options, and the default allows nothing", () => {
  const sheet = "@media (max-width: 760px) {\n  a { color: var(--ds-color-ink); }\n}";
  it("flags every media width when no breakpoint is given", () => {
    assert.deepEqual(css(sheet).map((f) => f.literal), ["760px"]);
  });
  it("accepts the breakpoint, reports where it is, and flags another width", () => {
    const result = lintCss(sheet + "\n@media (max-width: 500px) { a { color: var(--ds-x); } }", { prefix: "--ds-", breakpoint: "760px" });
    assert.deepEqual(result.allowedMedia, [{ file: "stylesheet", line: 1, width: "760px" }]);
    assert.deepEqual(result.findings.map((f) => f.literal), ["500px"]);
  });
  it("requires the breakpoint exactly once", () => {
    const options = { prefix: "--ds-", breakpoint: "760px" };
    assert.deepEqual(lintCss(sheet, options).findings, []);
    assert.deepEqual(lintCss("a { color: var(--ds-x); }", options).findings.map((f) => f.kind), ["breakpoint-count"]);
    const twice = lintCss(sheet + "\n" + sheet, options).findings;
    assert.deepEqual(twice.map((f) => [f.kind, f.line]), [["breakpoint-count", 4]]);
  });
  it("flags a foreign variable unless it is listed", () => {
    const text = "a { width: var(--sr-fill); }";
    assert.equal(css(text).length, 1);
    assert.deepEqual(lintCss(text, { prefix: "--ds-", allowVars: ["--sr-fill"] }).findings, []);
  });
});

describe("lintSource", () => {
  const lib = (text, name = "components/A.tsx") => ({ name, text, library: true });
  const app = (text, name = "app/App.tsx") => ({ name, text, library: false });
  const kinds = (files, options) => lintSource(files, options).map((f) => [f.file, f.line, f.kind]);

  it("flags a class, style or colour prop on a library component", () => {
    for (const prop of ["className?: string", "style: object", "color: string", "colour?: string", "fontSize: number"]) {
      assert.deepEqual(kinds([lib(`type P = {\n  ${prop};\n};`)]), [["components/A.tsx", 2, "style-prop"]], prop);
    }
  });
  it("flags an inline style in any library file when nothing is allowed", () => {
    const text = "<div\n style={x} />";
    assert.deepEqual(kinds([lib(text)]), [["components/A.tsx", 2, "style-attribute"]]);
    assert.deepEqual(kinds([lib(text)], { allowInlineStyle: ["components/Other.tsx:--a"] }), [["components/A.tsx", 2, "style-attribute"]]);
  });
  it("allows an inline style that sets only the listed custom property, matched by path under src", () => {
    const text = 'const fill = { "--sr-fill": "1%" };\n<input style={fill} />';
    const options = { allowInlineStyle: ["components/Slider.tsx:--sr-fill"] };
    assert.deepEqual(kinds([lib(text, "components/Slider.tsx")], options), []);
    assert.deepEqual(kinds([lib(text, "components/x/Slider.tsx")], options), [["components/x/Slider.tsx", 2, "style-attribute"]]);
  });
  it("flags an allowed file that sets another property or a style key", () => {
    const options = { allowInlineStyle: ["components/Slider.tsx:--sr-fill"] };
    assert.deepEqual(kinds([lib('{ "--other": 1 }', "components/Slider.tsx")], options), [["components/Slider.tsx", 1, "inline-style-property"]]);
    assert.deepEqual(kinds([lib("{ width: 3 }", "components/Slider.tsx")], options), [["components/Slider.tsx", 1, "inline-style-key"]]);
  });
  it("flags className=, style= and a stylesheet import outside the library", () => {
    assert.deepEqual(kinds([app('import "./x.css";\n<a className="b" style={c} />')]), [
      ["app/App.tsx", 1, "stylesheet-import"],
      ["app/App.tsx", 2, "class-or-style-attribute"],
      ["app/App.tsx", 2, "class-or-style-attribute"],
    ].sort((a, b) => a[1] - b[1]));
  });
  it("allows a stylesheet import only in the listed file, and only by path prefix", () => {
    const text = 'import "@fontsource/x/300.css";';
    const options = { allowCssImport: ["theme-assets.ts:@fontsource/"] };
    assert.deepEqual(kinds([app(text, "theme-assets.ts")], options), []);
    assert.equal(kinds([app(text, "theme-assets.ts")]).length, 1);
    assert.deepEqual(kinds([app(text, "app/App.tsx")], options), [["app/App.tsx", 1, "stylesheet-import"]]);
    assert.equal(kinds([app('import "./@fontsource/x.css";', "theme-assets.ts")], options).length, 1);
    assert.equal(kinds([app('import "bootstrap/dist/css/bootstrap.css";', "theme-assets.ts")], options).length, 1);
  });
  it("lets a library file import only the one library stylesheet", () => {
    const options = { libraryStylesheet: "components/components.css" };
    assert.deepEqual(kinds([lib('import "./components.css";', "components/index.ts")], options), []);
    assert.equal(kinds([lib('import "./components.css";', "components/index.ts")]).length, 1);
    assert.equal(kinds([lib('import "./other.css";', "components/index.ts")], options).length, 1);
    assert.equal(kinds([lib('import "bootstrap/dist/css/bootstrap.css";', "components/index.ts")], options).length, 1);
  });
  it("rejects a malformed --allow-inline-style entry", () => {
    assert.throws(() => lintSource([], { allowInlineStyle: ["Slider.tsx"] }), /components\/File\.tsx:--property/);
  });
});

describe("lintProject and the command", () => {
  const goodCss = "a { color: var(--ds-color-ink); }";

  it("reports a second stylesheet in the library folder", () => {
    const { src, css: sheet } = project({ "components/components.css": goodCss, "components/extra.css": goodCss });
    const { findings } = lintProject({ css: sheet, src, prefix: "--ds-" });
    assert.deepEqual(findings.map((f) => [f.file, f.kind]), [["components/extra.css", "extra-stylesheet"]]);
  });

  it("exits 1 and prints file, line and literal for a breach", () => {
    const { src, css: sheet } = project({ "components/components.css": "a {\n  padding: 4px;\n}", "app/App.tsx": "x" });
    const result = run("--css", sheet, "--src", src, "--prefix", "--ds-");
    assert.equal(result.status, 1);
    assert.match(result.stdout, /components\.css:2: length-or-duration: 4px/);
  });

  it("exits 1 for a source breach and names the file and line", () => {
    const { src, css: sheet } = project({ "components/components.css": goodCss, "app/App.tsx": "const a = 1;\nconst b = <i className=\"x\" />;" });
    const result = run("--css", sheet, "--src", src, "--prefix", "--ds-");
    assert.equal(result.status, 1);
    assert.match(result.stdout, /app\/App\.tsx:2: class-or-style-attribute: className=/);
  });

  it("exits 0 on a clean project, and the options turn a documented exception into a pass", () => {
    const files = {
      "components/components.css": "@media (max-width: 760px) {\n  a { width: var(--sr-fill); }\n}",
      "components/Slider.tsx": 'const f = { "--sr-fill": "1%" };\nexport const S = () => <input style={f} />;',
    };
    const { src, css: sheet } = project(files);
    const base = ["--css", sheet, "--src", src, "--prefix", "--ds-"];
    const options = ["--breakpoint", "760px", "--allow-var", "--sr-fill", "--allow-inline-style", "components/Slider.tsx:--sr-fill"];
    assert.equal(run(...base).status, 1);
    assert.equal(run(...base, ...options.slice(0, 2)).status, 1);
    assert.equal(run(...base, "--breakpoint", "500px", ...options.slice(2)).status, 1);
    assert.equal(run(...base, ...options.slice(0, 4), "--allow-inline-style", "components/Other.tsx:--sr-fill").status, 1);
    const ok = run(...base, ...options);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  });

  it("exits 2 with usage when an argument is missing, and prints --help", () => {
    const missing = run("--css", "x.css");
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /--src/);
    const help = run("--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--breakpoint/);
  });

  it("exits 2 for a stylesheet that does not exist", () => {
    const { src } = project({ "components/components.css": goodCss });
    assert.equal(run("--css", join(src, "nope.css"), "--src", src, "--prefix", "--ds-").status, 2);
  });

  const REFERENCE_APP_OPTIONS = [
    "--breakpoint", "720px",
    "--allow-var", "--sr-fill",
    "--allow-inline-style", "components/Slider.tsx:--sr-fill",
    "--allow-css-import", "theme-assets.ts:@fontsource/",
  ];
  const REFERENCE_APP_BASE = ["--css", join(REFERENCE_APP, "components", "components.css"), "--src", REFERENCE_APP, "--prefix", "--ds-"];

  it("exits 0 on the reference app with the exceptions it documents", () => {
    const result = run(...REFERENCE_APP_BASE, ...REFERENCE_APP_OPTIONS);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });

  it("exits 1 on the reference app without them and names the excepted files", () => {
    const result = run(...REFERENCE_APP_BASE);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /components\/Slider\.tsx:\d+: style-attribute/);
    assert.match(result.stdout, /theme-assets\.ts:\d+: stylesheet-import/);
    assert.match(result.stdout, /components\.css:\d+: length-or-duration: 720px/);
    assert.match(result.stdout, /components\.css:\d+: foreign-variable: --sr-fill/);
  });

  it("the docs and --help print the same options the test passes", () => {
    const flat = (text) => text.replace(/\\\r?\n/g, " ").replace(/\s+/g, " ");
    const command = REFERENCE_APP_OPTIONS.join(" ");
    for (const text of [readFileSync(join(here, "..", "docs", "lint.md"), "utf8"), run("--help").stdout]) {
      assert.equal(flat(text).includes(command), true, command);
    }
  });

  describe("the reviewer's probes against the reference app's documented command", () => {
    /** Copy the reference app's src, apply a change, run the documented command. */
    function probe(change) {
      const root = mkdtempSync(join(tmpdir(), "lint-probe-"));
      roots.push(root);
      cpSync(REFERENCE_APP, join(root, "src"), { recursive: true });
      change(join(root, "src"));
      const sheet = join(root, "src", "components", "components.css");
      return run("--css", sheet, "--src", join(root, "src"), "--prefix", "--ds-", ...REFERENCE_APP_OPTIONS);
    }
    const append = (file, text) => (src) => appendFileSync(join(src, file), text);

    it("an inline style in Button.tsx", () => {
      const result = probe(append("components/Button.tsx", '\nexport const X = () => <i style={{ padding: "4px", opacity: 0.5 }} />;\n'));
      assert.equal(result.status, 1);
      assert.match(result.stdout, /components\/Button\.tsx:\d+: style-attribute/);
    });
    it("a second @media (max-width: 500px)", () => {
      const result = probe(append("components/components.css", "\n@media (max-width: 500px) { .x { color: var(--ds-color-ink); } }\n"));
      assert.equal(result.status, 1);
      assert.match(result.stdout, /500px/);
    });
    it("the breakpoint repeated, equal to the token", () => {
      const result = probe(append("components/components.css", "\n@media (max-width: 720px) { .x { color: var(--ds-color-ink); } }\n"));
      assert.equal(result.status, 1);
      assert.match(result.stdout, /breakpoint-count/);
    });
    it("a bootstrap stylesheet import", () => {
      const result = probe(append("theme-assets.ts", '\nimport "bootstrap/dist/css/bootstrap.css";\n'));
      assert.equal(result.status, 1);
      assert.match(result.stdout, /theme-assets\.ts:\d+: stylesheet-import/);
    });
    it("a font stylesheet import in an app file, and one whose relative path contains @fontsource/", () => {
      for (const specifier of ["@fontsource/inter/400.css", "./@fontsource/x.css"]) {
        const result = probe(append("app/App.tsx", "\nimport \"" + specifier + "\";\n"));
        assert.equal(result.status, 1, specifier);
        assert.match(result.stdout, /app\/App\.tsx:\d+: stylesheet-import/);
      }
    });
    it("a read of a variable a component sets inline but the command does not list", () => {
      const result = probe((src) => {
        appendFileSync(join(src, "components/Button.tsx"), '\nexport const other = { "--sr-other": "1" };\n');
        appendFileSync(join(src, "components/components.css"), "\n.x { width: var(--sr-other); }\n");
      });
      assert.equal(result.status, 1);
      assert.match(result.stdout, /foreign-variable: --sr-other/);
    });
  });
});
