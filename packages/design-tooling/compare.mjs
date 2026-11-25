#!/usr/bin/env node
// Compare two design captures (as extract.mjs writes them) and report where they differ,
// per token group and per landmark. Usage and rules: docs/compare.md.
//
//   node compare.mjs <a.json> <b.json> [--format text|json] [--out file] [--fail-on-difference]

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export class InvalidCapture extends Error {
  name = "InvalidCapture";
}
export class CaptureUnreadable extends Error {
  name = "CaptureUnreadable";
}
export class OutputUnwritable extends Error {
  name = "OutputUnwritable";
}

const CAPTURE_SCHEMA = "diesel.design-capture/1";
const REPORT_SCHEMA = "diesel.capture-comparison/1";
// Landmark boxes are fractions of the viewport, rounded to thousandths by the capture. Edges are
// compared as whole thousandths, so a step of exactly 0.010 is within tolerance wherever it falls
// (floating point makes 0.3 - 0.29 and 0.21 - 0.2 land on opposite sides of 0.01).
export const BOX_TOLERANCE_THOUSANDTHS = 10;
const thousandths = (fraction) => Math.round(fraction * 1000);

const USAGE = `Usage: node compare.mjs <a.json> <b.json> [--format text|json] [--out file] [--fail-on-difference]

Compare two design captures and report differences per token group (colors, typography,
spacing, radius, shadow, motion) and per landmark. Viewport captures are compared by width.

  --format text|json     text (default) is a short report; json is the full report
  --out <file>           write the report to a file instead of stdout
  --fail-on-difference   exit 1 when anything differs (default: exit 0 either way)
  --help                 show this text

Exit codes: 0 compared (no difference, or differences without --fail-on-difference);
1 differences found with --fail-on-difference; 2 bad usage, an unreadable or invalid capture, or an unwritable --out.`;

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Throw InvalidCapture unless the capture has every key this command reads, in the form it reads it. */
function check(capture, label) {
  if (!object(capture) || capture.schema !== CAPTURE_SCHEMA) {
    throw new InvalidCapture(`${label}: not a ${CAPTURE_SCHEMA} capture (schema is ${JSON.stringify(capture?.schema)}).`);
  }
  const list = (path, items, entryOk, form) => {
    if (!Array.isArray(items)) throw new InvalidCapture(`${label}: "${path}" is missing or not a list. Capture it again with the current extract.mjs.`);
    items.forEach((entry, index) => {
      if (!entryOk(entry)) throw new InvalidCapture(`${label}: "${path}[${index}]" is not ${form}.`);
    });
  };
  const ranked = (entry) => object(entry) && typeof entry.value === "string";
  const text = (entry) => typeof entry === "string";
  const style = (entry) => object(entry) && STYLE_FIELDS.every((field) => typeof entry[field] === "string");
  const landmark = (entry) =>
    object(entry) && typeof entry.tag === "string" && object(entry.box) && BOX_EDGES.every((edge) => Number.isFinite(entry.box[edge]));
  for (const key of ["background", "text", "border"]) list(`colors.${key}`, capture.colors?.[key], ranked, "an object with a string value");
  list("typography.families", capture.typography?.families, ranked, "an object with a string value");
  list("typography.styles", capture.typography?.styles, style, `an object with string ${STYLE_FIELDS.join(", ")}`);
  for (const key of ["spacing", "radius", "shadow"]) list(key, capture[key], ranked, "an object with a string value");
  list("landmarks", capture.landmarks, landmark, `an object with a tag and a box of finite numbers ${BOX_EDGES.join(", ")}`);
  for (const key of MOTION_KEYS) list(`motion.${key}`, capture.motion?.[key], key === "keyframes" ? text : ranked, key === "keyframes" ? "a string" : "an object with a string value");
  if (capture.viewports !== undefined) {
    list("viewports", capture.viewports, (entry) => object(entry) && Number.isInteger(entry.width), "an object with an integer width");
    const seen = new Set();
    for (const entry of capture.viewports) {
      if (seen.has(entry.width)) throw new InvalidCapture(`${label}: viewport width ${entry.width} appears more than once.`);
      seen.add(entry.width);
      check(entry.capture, `${label} viewport ${entry.width}`);
    }
  }
}

const STYLE_FIELDS = ["family", "size", "weight", "lineHeight", "letterSpacing", "textTransform"];
const BOX_EDGES = ["x", "y", "width", "height"];
const MOTION_KEYS = ["transitionDurations", "transitionEasings", "transitionProperties", "animationNames", "animationDurations", "animationEasings", "keyframes"];

// Ranked lists compare as sets of values: weight is how often a value was seen, and
// differs between any two pages, so it is not a difference. Order is rank, likewise ignored.
const value = (entry) => (typeof entry === "string" ? entry : entry.value);
const styleKey = (s) => [s.family, s.size, s.weight, s.lineHeight, s.letterSpacing, s.textTransform].join(" | ");

function setDifference(scope, group, key, from, to) {
  const before = new Set(from);
  const after = new Set(to);
  const removed = [...before].filter((item) => !after.has(item)).sort();
  const added = [...after].filter((item) => !before.has(item)).sort();
  return removed.length || added.length ? [{ scope, group, key, kind: "changed", removed, added }] : [];
}

function landmarkKeys(landmarks) {
  const seen = new Map();
  return new Map(
    landmarks.map((landmark) => {
      const name = landmark.role ? `${landmark.tag}[${landmark.role}]` : landmark.tag;
      const index = seen.get(name) ?? 0;
      seen.set(name, index + 1);
      return [`${name}#${index}`, landmark];
    }),
  );
}

function landmarkDifferences(scope, a, b) {
  const before = landmarkKeys(a);
  const after = landmarkKeys(b);
  const out = [];
  for (const [key, from] of before) {
    const to = after.get(key);
    if (!to) {
      out.push({ scope, group: "landmark", key, kind: "removed" });
      continue;
    }
    const changes = {};
    let moved = false;
    for (const side of ["x", "y", "width", "height"]) {
      if (Math.abs(thousandths(from.box[side]) - thousandths(to.box[side])) > BOX_TOLERANCE_THOUSANDTHS) {
        (changes.box ??= {})[side] = { from: from.box[side], to: to.box[side] };
        moved = true;
      }
    }
    for (const prop of ["position", "display", "flexDirection", "gridTemplateColumns"]) {
      if (from[prop] !== to[prop]) changes[prop] = { from: from[prop], to: to[prop] };
    }
    if (Object.keys(changes).length) out.push({ scope, group: "landmark", key, kind: moved ? "moved" : "changed", changes });
  }
  for (const key of after.keys()) if (!before.has(key)) out.push({ scope, group: "landmark", key, kind: "added" });
  return out;
}

function captureDifferences(scope, a, b) {
  const out = [];
  for (const key of ["background", "text", "border"]) out.push(...setDifference(scope, "colors", key, a.colors[key].map(value), b.colors[key].map(value)));
  out.push(...setDifference(scope, "typography", "families", a.typography.families.map(value), b.typography.families.map(value)));
  out.push(...setDifference(scope, "typography", "styles", a.typography.styles.map(styleKey), b.typography.styles.map(styleKey)));
  for (const group of ["spacing", "radius", "shadow"]) out.push(...setDifference(scope, group, group, a[group].map(value), b[group].map(value)));
  for (const key of MOTION_KEYS) out.push(...setDifference(scope, "motion", key, a.motion[key].map(value), b.motion[key].map(value)));
  out.push(...landmarkDifferences(scope, a.landmarks, b.landmarks));
  return out;
}

/** Compare two captures. Each differing token list, and each landmark that moved, changed, appeared or went, is one difference. */
export function compareCaptures(a, b) {
  check(a, "first capture");
  check(b, "second capture");
  const differences = captureDifferences("page", a, b);
  const widths = new Map((a.viewports ?? []).map((entry) => [entry.width, [entry.capture, undefined]]));
  for (const entry of b.viewports ?? []) widths.set(entry.width, [widths.get(entry.width)?.[0], entry.capture]);
  for (const [width, [from, to]] of [...widths].sort(([x], [y]) => x - y)) {
    const scope = `viewport ${width}`;
    if (!from) differences.push({ scope, group: "viewport", key: String(width), kind: "added" });
    else if (!to) differences.push({ scope, group: "viewport", key: String(width), kind: "removed" });
    else differences.push(...captureDifferences(scope, from, to));
  }
  return { schema: REPORT_SCHEMA, identical: differences.length === 0, count: differences.length, differences };
}

const list = (items) => items.map((item) => `    ${item}`).join("\n");

/** A short text report: one block per difference. */
export function formatReport(report) {
  if (report.identical) return "No differences.\n";
  const lines = [`${report.count} ${report.count === 1 ? "difference" : "differences"}:`];
  for (const d of report.differences) {
    const where = d.scope === "page" ? "" : ` (${d.scope})`;
    if (d.group === "landmark") {
      lines.push(`- landmark ${d.key} ${d.kind}${where}`);
      for (const [prop, change] of Object.entries(d.changes ?? {})) {
        if (prop === "box") for (const [side, c] of Object.entries(change)) lines.push(`    box.${side}: ${c.from} -> ${c.to}`);
        else lines.push(`    ${prop}: ${change.from} -> ${change.to}`);
      }
    } else if (d.group === "viewport") {
      lines.push(`- viewport ${d.key} ${d.kind}${where}`);
    } else {
      lines.push(`- ${d.group}.${d.key}${where}`);
      if (d.removed.length) lines.push(`  only in first:\n${list(d.removed)}`);
      if (d.added.length) lines.push(`  only in second:\n${list(d.added)}`);
    }
  }
  return lines.join("\n") + "\n";
}

function readCapture(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR" || error.code === "EACCES") throw new CaptureUnreadable(`Cannot read ${file}: ${error.code}.`);
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new InvalidCapture(`${file} is not valid JSON: ${error.message}`);
    throw error;
  }
}

function writeOutput(file, output) {
  try {
    writeFileSync(file, output);
  } catch (error) {
    if (["ENOENT", "EACCES", "EISDIR", "ENOTDIR", "EPERM", "EROFS"].includes(error.code)) throw new OutputUnwritable(`Cannot write ${file}: ${error.code}.`);
    throw error;
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { format: { type: "string" }, out: { type: "string" }, "fail-on-difference": { type: "boolean" }, help: { type: "boolean" } },
    });
  } catch (error) {
    if (error.code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`${error.message}\n${USAGE}`);
      process.exit(2);
    }
    throw error;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const format = values.format ?? "text";
  if (positionals.length !== 2 || !["text", "json"].includes(format)) {
    console.error(USAGE);
    process.exit(2);
  }
  let report;
  try {
    report = compareCaptures(readCapture(positionals[0]), readCapture(positionals[1]));
  } catch (error) {
    if (error instanceof InvalidCapture || error instanceof CaptureUnreadable) {
      console.error(`${error.name}: ${error.message}`);
      process.exit(2);
    }
    throw error;
  }
  const output = format === "json" ? JSON.stringify(report, null, 2) + "\n" : formatReport(report);
  try {
    if (values.out) writeOutput(values.out, output);
    else process.stdout.write(output);
  } catch (error) {
    if (!(error instanceof OutputUnwritable)) throw error;
    console.error(`${error.name}: ${error.message}`);
    process.exit(2);
  }
  if (values["fail-on-difference"] && !report.identical) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
