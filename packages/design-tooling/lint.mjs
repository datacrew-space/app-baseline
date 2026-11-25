#!/usr/bin/env node
// The tokens-only guards as a command: a stylesheet and component source may take their look
// only from a system's variables. Reports file, line and the literal for every breach.
//
//   node lint.mjs --css <file> --src <dir> --prefix --ds-
//
// Usage and the rules are in `--help` and docs/lint.md.

import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export class LintUsageError extends Error {}

const LITERAL_RULES = [
  ["colour", /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/gi],
  ["colour", /:[^;{}\n]*\b(white|black|red|green|blue|gr[ae]y|yellow|orange|purple|pink|brown|silver|navy|teal)\b/gi],
  ["font", /font-family:(?!\s*var\()|font-size:(?!\s*var\()|\bfont:(?!\s*inherit)/g],
  ["length-or-duration", /(?<![\w-])\d*\.?\d+(px|rem|em|pt|ch|vw|vh|ms|s)\b/g],
];
export const MEDIA_WIDTH = /@media \(max-width: (\d+px)\)/g;
const VAR_REFERENCE = /var\((--[A-Za-z0-9_-]+)/g;
const STYLE_KEYS = /\b(width|height|background|color)\s*:/g;
const CSS_IMPORT = /import\s+"([^"]+\.css)"/g;
const QUOTED_CUSTOM_PROPERTY = /"(--[a-z0-9-]+)"/g;

function splitEntry(entry, option, shape) {
  const split = entry.indexOf(":");
  if (split < 1 || split === entry.length - 1) throw new LintUsageError(`${option} wants ${shape}, got "${entry}".`);
  return [entry.slice(0, split), entry.slice(split + 1)];
}
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const blankComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
const finding = (file, text, index, kind, literal) => ({ file, line: lineOf(text, index), kind, literal: literal.trim() });
const sortFindings = (findings) => findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

/**
 * Check one stylesheet. CSS cannot read a variable in a media query, so a `max-width` query repeats
 * its number. With no `breakpoint`, every such number is a finding. With `breakpoint`, that one
 * width is allowed and the sheet must use it exactly once (any other count is a finding).
 * `allowVars` lists variables outside `prefix` that the sheet may read; none by default.
 * Returns `{ findings, allowedMedia }`.
 * @param {string} source
 * @param {{ file?: string, prefix: string, breakpoint?: string, allowVars?: string[] }} options
 */
export function lintCss(source, { file = "stylesheet", prefix, breakpoint, allowVars = [] }) {
  if (!prefix) throw new LintUsageError("A variable prefix is required, for example --ds-.");
  const text = blankComments(source);
  const allowedMedia = [];
  const masked = text.replace(MEDIA_WIDTH, (match, width, index) => {
    if (width !== breakpoint) return match;
    allowedMedia.push({ file, line: lineOf(text, index), width });
    return match.replace(width, " ".repeat(width.length));
  });
  const findings = [];
  if (breakpoint && allowedMedia.length !== 1) {
    findings.push({ file, line: allowedMedia[1]?.line ?? 1, kind: "breakpoint-count", literal: `${breakpoint} used ${allowedMedia.length} times, want exactly once` });
  }
  for (const [kind, rule] of LITERAL_RULES) {
    for (const match of masked.matchAll(rule)) findings.push(finding(file, masked, match.index, kind, match[0]));
  }
  for (const match of masked.matchAll(VAR_REFERENCE)) {
    if (!match[1].startsWith(prefix) && !allowVars.includes(match[1])) {
      findings.push(finding(file, masked, match.index, "foreign-variable", match[1]));
    }
  }
  return { findings: sortFindings(findings), allowedMedia };
}

/**
 * Check source files, `{ name, text, library }` each, `name` relative to the source folder. A library
 * file may not declare a class, style or colour prop, may not use `style=`, and may import only
 * `libraryStylesheet`. Any other file may write no class, no style and no stylesheet import.
 * Exceptions are exact lists, none by default: `allowInlineStyle` is `"components/File.tsx:--custom-property"`
 * (that file may set that quoted custom property inline); `allowCssImport` is `"theme-assets.ts:@fontsource/"`
 * (that file may import a stylesheet whose specifier starts with that prefix).
 * @param {{ name: string, text: string, library: boolean }[]} files
 * @param {{ allowInlineStyle?: string[], allowCssImport?: string[], libraryStylesheet?: string }} [options]
 */
export function lintSource(files, { allowInlineStyle = [], allowCssImport = [], libraryStylesheet } = {}) {
  const allowed = new Map();
  for (const entry of allowInlineStyle) {
    const [file, property] = splitEntry(entry, "--allow-inline-style", "components/File.tsx:--property");
    if (!property.startsWith("--")) throw new LintUsageError(`--allow-inline-style wants components/File.tsx:--property, got "${entry}".`);
    allowed.set(file, [...(allowed.get(file) ?? []), property]);
  }
  const imports = new Map();
  for (const entry of allowCssImport) {
    const [file, prefix] = splitEntry(entry, "--allow-css-import", "File.ts:prefix");
    imports.set(file, [...(imports.get(file) ?? []), prefix]);
  }
  const findings = [];
  for (const { name, text, library } of files) {
    const add = (index, kind, literal) => findings.push(finding(name, text, index, kind, literal));
    for (const match of text.matchAll(CSS_IMPORT)) {
      const specifier = match[1];
      const permitted = library
        ? specifier.startsWith(".") && libraryStylesheet !== undefined && posix.join(posix.dirname(name), specifier) === libraryStylesheet
        : (imports.get(name) ?? []).some((prefix) => specifier.startsWith(prefix));
      if (!permitted) add(match.index, "stylesheet-import", match[0]);
    }
    if (library) {
      const properties = allowed.get(name); // undefined: no inline style in this file
      for (const match of text.matchAll(/\b(className|style|color|colour|fontSize)\??:/g)) add(match.index, "style-prop", match[0]);
      if (properties === undefined) {
        for (const match of text.matchAll(/\bstyle=/g)) add(match.index, "style-attribute", match[0]);
      } else {
        for (const match of text.matchAll(STYLE_KEYS)) add(match.index, "inline-style-key", match[0]);
        for (const match of text.matchAll(QUOTED_CUSTOM_PROPERTY)) {
          if (!properties.includes(match[1])) add(match.index, "inline-style-property", match[1]);
        }
      }
    } else {
      for (const match of text.matchAll(/\bclassName=|\bstyle=/g)) add(match.index, "class-or-style-attribute", match[0]);
    }
  }
  return sortFindings(findings);
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/**
 * Read the files and run every rule. `library` is the folder under `src` that holds the components.
 * With no allowance options every rule applies with no exceptions.
 * @param {{ css: string, src: string, prefix: string, library?: string, breakpoint?: string, allowVars?: string[], allowInlineStyle?: string[], allowCssImport?: string[] }} options
 */
export function lintProject({ css, src, prefix, library = "components", breakpoint, allowVars, allowInlineStyle, allowCssImport }) {
  const all = [...walk(src)];
  const rel = (path) => relative(src, path).replaceAll("\\", "/");
  const inLibrary = (path) => rel(path).startsWith(`${library}/`);
  const files = all
    .filter((path) => /\.tsx?$/.test(path))
    .map((path) => ({ name: rel(path), text: readFileSync(path, "utf8"), library: inLibrary(path) }));
  const sheet = lintCss(readFileSync(css, "utf8"), { file: css.replaceAll("\\", "/"), prefix, breakpoint, allowVars });
  const libraryStylesheet = rel(resolve(css));
  const findings = [...sheet.findings, ...lintSource(files, { allowInlineStyle, allowCssImport, libraryStylesheet })];
  const given = resolve(css);
  const stylesheets = all.filter((path) => inLibrary(path) && path.endsWith(".css"));
  for (const extra of stylesheets.filter((path) => resolve(path) !== given)) {
    findings.push({ file: rel(extra), line: 1, kind: "extra-stylesheet", literal: rel(extra) });
  }
  return { findings, allowedMedia: sheet.allowedMedia, filesChecked: files.length };
}

const STRING_OPTIONS = ["css", "src", "prefix", "library", "breakpoint", "allow-inline-style", "allow-var", "allow-css-import"];

// `--prefix --ds-` has a value that starts with dashes; join it with `=` so parseArgs reads it as a value.
function joinValues(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--") && STRING_OPTIONS.includes(arg.slice(2)) && argv[i + 1] !== undefined) out.push(`${arg}=${argv[++i]}`);
    else out.push(arg);
  }
  return out;
}

const HELP = `Usage: node lint.mjs --css <file> --src <dir> --prefix <variable prefix>

Fails when a stylesheet or component source takes style from anywhere but the tokens.

  --css <file>                    stylesheet to check: no literal colour, font, length or duration,
                                  and no variable outside the prefix
  --src <dir>                     source folder (.ts and .tsx, searched recursively)
  --prefix <prefix>               variable prefix the tokens use, for example --ds-
  --library <folder>              folder under --src that holds the components (default components);
                                  it may hold one stylesheet only, the one given by --css

With no option below, every rule applies with no exceptions. Each is an exact allowance:
  --breakpoint <width>            the one max-width media query number, for example 720px; the
                                  stylesheet must use it exactly once. Any other width breaches
  --allow-inline-style <F:--prop> file F (path under --src) may set custom property --prop inline,
                                  for example components/Slider.tsx:--sr-fill; repeatable
  --allow-var <--name>            a variable outside the prefix the stylesheet may read; repeatable
  --allow-css-import <F:prefix>   file F (path under --src) may import a stylesheet whose path starts
                                  with prefix, for example theme-assets.ts:@fontsource/; repeatable

The library may import only the --css stylesheet. Reference-app's exceptions, as its test passes them:
  --breakpoint 720px --allow-var --sr-fill --allow-inline-style components/Slider.tsx:--sr-fill \\
  --allow-css-import theme-assets.ts:@fontsource/

Prints file:line, the kind and the literal for each breach. Exit 0 clean, 1 breaches, 2 usage.
Rules and examples: docs/lint.md.`;

export function main(argv, out = console) {
  let values;
  try {
    ({ values } = parseArgs({
      args: joinValues(argv),
      options: {
        css: { type: "string" },
        src: { type: "string" },
        prefix: { type: "string" },
        library: { type: "string" },
        "breakpoint": { type: "string" },
        "allow-inline-style": { type: "string", multiple: true },
        "allow-var": { type: "string", multiple: true },
        "allow-css-import": { type: "string", multiple: true },
        help: { type: "boolean" },
      },
    }));
  } catch (error) {
    out.error(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (values.help) {
    out.log(HELP);
    return 0;
  }
  if (!values.css || !values.src || !values.prefix) {
    out.error(`--css, --src and --prefix are required.\n\n${HELP}`);
    return 2;
  }
  let result;
  try {
    result = lintProject({
      css: values.css,
      src: values.src,
      prefix: values.prefix,
      library: values.library,
      breakpoint: values.breakpoint,
      allowVars: values["allow-var"],
      allowInlineStyle: values["allow-inline-style"],
      allowCssImport: values["allow-css-import"],
    });
  } catch (error) {
    if (error instanceof LintUsageError || error.code === "ENOENT") {
      out.error(error.message);
      return 2;
    }
    throw error;
  }
  for (const f of result.findings) out.log(`${f.file}:${f.line}: ${f.kind}: ${f.literal}`);
  out.log(result.findings.length ? `${result.findings.length} breach(es).` : `ok: ${values.css} and ${result.filesChecked} source files take their style only from tokens.`);
  return result.findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
