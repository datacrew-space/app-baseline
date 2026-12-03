#!/usr/bin/env node
// Propose a draft tokens.json, with its evidence, from one or more captures.
//
//   node propose.mjs <capture.json...> --out <draft.tokens.json> [--threshold 0.02] [--template tokens.json] [--space-base 4]
//
// Captures are the files `extract.mjs` writes (schema app-baseline.design-capture/1). The draft has exactly the
// token names of the template (default: templates/tokens.json). A name the captures give no evidence for
// is left with a null $value and listed under `unfilled` in the evidence file; no value is invented.
// A person reads the draft and approves it. This command never writes a file called tokens.json, and it
// refuses to overwrite any file it did not write itself. Usage: docs/propose.md.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { CAPTURE_SCHEMA, PROPOSE_EVIDENCE_SCHEMA, PROPOSE_MARKER, findProposeMarkerKey, isCaptureSchema } from "./schema-ids.mjs";
import { parseArgs } from "node:util";

export class CaptureFormatError extends Error {
  name = "CaptureFormatError";
}
export class OutputNotOwned extends Error {
  name = "OutputNotOwned";
}
export class DraftEdited extends Error {
  name = "DraftEdited";
}
export class UsageError extends Error {
  name = "UsageError";
}

export { CAPTURE_SCHEMA };
/** OKLab Euclidean distance under which two colours are one colour. ~0.02 is a just-noticeable difference. */
export const DEFAULT_THRESHOLD = 0.02;
/** One step of the spacing scale. A token named `space.N` proposes `N * base`. */
export const DEFAULT_SPACE_BASE = 4;
export const DEFAULT_TEMPLATE = fileURLToPath(new URL("./templates/tokens.json", import.meta.url));

const MARKER = PROPOSE_MARKER;
const SPACE_TOLERANCE_PX = 1; // a spacing value farther than this from every step is reported, not forced
const SIZE_TOLERANCE_PX = 0.5; // type sizes closer than this are one size
const RADIUS_TOLERANCE_PX = 1;
const PILL_PX = 100; // a radius at least this big is the "control" (pill) radius
const ACCENT_MIN_CHROMA = 0.05; // OKLab chroma below this is a neutral, never the accent
const REM_PX = 16;

// ---------------------------------------------------------------- capture reading

const need = (object, key, where) => {
  if (object === null || typeof object !== "object" || !(key in object)) {
    throw new CaptureFormatError(`${where}: missing "${key}". Is this a file written by extract.mjs?`);
  }
  return object[key];
};
const needString = (object, key, where) => {
  const value = need(object, key, where);
  if (typeof value !== "string") throw new CaptureFormatError(`${where}: "${key}" must be a string, got ${JSON.stringify(value)}.`);
  return value;
};
const needCount = (object, key, where) => {
  const value = need(object, key, where);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new CaptureFormatError(`${where}: "${key}" must be a number of 0 or more, got ${JSON.stringify(value)}.`);
  }
  return value;
};
const needList = (object, key, where) => {
  const value = need(object, key, where);
  if (!Array.isArray(value)) throw new CaptureFormatError(`${where}: "${key}" must be a list.`);
  return value;
};

function readCapture(file, path) {
  let json;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new CaptureFormatError(`${path}: not JSON (${error.message}).`);
    throw error;
  }
  if (!isCaptureSchema(json?.schema)) {
    throw new CaptureFormatError(`${path}: schema is ${JSON.stringify(json?.schema)}, expected "<name>.design-capture/1".`);
  }
  const colors = need(json, "colors", path);
  const typography = need(json, "typography", path);
  return {
    path,
    background: needList(colors, "background", `${path} colors`),
    text: needList(colors, "text", `${path} colors`),
    border: needList(colors, "border", `${path} colors`),
    families: needList(typography, "families", `${path} typography`),
    styles: needList(typography, "styles", `${path} typography`),
    spacing: needList(json, "spacing", path),
    radius: needList(json, "radius", path),
    shadow: needList(json, "shadow", path),
    customProperties: readCustomProperties(json.customProperties, path),
  };
}

function readCustomProperties(value, path) {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new CaptureFormatError(`${path}: "customProperties" must be an object.`);
  for (const [name, text] of Object.entries(value)) {
    if (typeof text !== "string") throw new CaptureFormatError(`${path} customProperties: ${name} must be a string, got ${JSON.stringify(text)}.`);
  }
  return value;
}

/** How a capture or template file is named in the output: relative to `base` (the output file's directory), else its basename. */
function displayPath(file, base) {
  const absolute = resolve(file);
  if (!base) return basename(absolute);
  const path = relative(base, absolute).replaceAll("\\", "/");
  return isAbsolute(path) || /^[A-Za-z]:/.test(path) ? basename(absolute) : path;
}

/** Rows of one capture list become observations `{value, weight, capture}`. */
function observe(captures, pick) {
  return captures.flatMap((capture) =>
    pick(capture).map((row) => ({
      value: needString(row, "value", capture.path),
      weight: needCount(row, "weight", capture.path),
      capture: capture.path,
    })),
  );
}

// ---------------------------------------------------------------- colour

const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/;

/** `{r,g,b,alpha}` from a computed colour. Anything else is a malformed capture. */
export function parseColor(value, where = "colour") {
  const match = RGB.exec(String(value).trim());
  if (!match) throw new CaptureFormatError(`${where}: cannot read colour ${JSON.stringify(value)} (expected rgb() or rgba()).`);
  const alphaText = match[4];
  const alpha = alphaText === undefined ? 1 : alphaText.endsWith("%") ? parseFloat(alphaText) / 100 : parseFloat(alphaText);
  return { r: +match[1], g: +match[2], b: +match[3], alpha };
}

export function toOklab({ r, g, b }) {
  const lin = (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export const oklabDistance = (x, y) => Math.hypot(x.L - y.L, x.a - y.a, x.b - y.b);
/** WCAG contrast ratio of two opaque colours. */
export function contrastRatio(x, y) {
  const lin = (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}
const chroma = (lab) => Math.hypot(lab.a, lab.b);
const hex = ({ r, g, b }) => "#" + [r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("");
const byWeightThenName = (x, y) => y.weight - x.weight || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);

/**
 * Greedy, deterministic clustering: distinct values by total weight (ties by text), each joins the first
 * cluster whose seed is within `threshold`, else starts one. The seed is the heaviest value, so a cluster's
 * colour is always a colour that was really seen.
 */
function clusterColors(observations, threshold, skipped) {
  const totals = new Map();
  for (const observation of observations) {
    const color = parseColor(observation.value, observation.capture);
    if (color.alpha < 1) {
      skipped.push({ value: observation.value, reason: "translucent; its on-screen colour depends on what is behind it" });
      continue;
    }
    totals.set(observation.value, (totals.get(observation.value) ?? 0) + observation.weight);
  }
  const values = [...totals].map(([key, weight]) => ({ key, weight, color: parseColor(key), lab: toOklab(parseColor(key)) })).sort(byWeightThenName);
  const clusters = [];
  for (const value of values) {
    const home = clusters.find((cluster) => oklabDistance(cluster.seed.lab, value.lab) <= threshold);
    if (home) home.values.push(value);
    else clusters.push({ seed: value, values: [value] });
  }
  return clusters.map((cluster) => {
    const raw = new Set(cluster.values.map((value) => value.key));
    return {
      hex: hex(cluster.seed.color),
      color: cluster.seed.color,
      lab: cluster.seed.lab,
      weight: cluster.values.reduce((sum, value) => sum + value.weight, 0),
      key: cluster.seed.key,
      observations: observations.filter((observation) => raw.has(observation.value)),
    };
  });
}

// ---------------------------------------------------------------- evidence

/** `[{capture, seen, values}]` in the order the captures were given. */
function sourcesOf(observations, order, weightOf = (o) => o.weight, valueOf = (o) => o.value) {
  return order
    .map((capture) => {
      const mine = observations.filter((observation) => observation.capture === capture);
      return {
        capture,
        seen: mine.reduce((sum, observation) => sum + weightOf(observation), 0),
        values: [...new Set(mine.map((observation) => String(valueOf(observation))))].sort(),
      };
    })
    .filter((source) => source.seen > 0);
}

// ---------------------------------------------------------------- measures

const px = (text) => {
  const match = /^(-?[\d.]+)px$/.exec(String(text).trim());
  return match ? parseFloat(match[1]) : null;
};
const rem = (pixels) => `${+(pixels / REM_PX).toFixed(4)}rem`;

function clusterNumbers(observations, tolerance, valueOf) {
  const totals = new Map();
  for (const observation of observations) {
    const number = valueOf(observation);
    if (number === null) continue;
    totals.set(number, (totals.get(number) ?? 0) + observation.weight);
  }
  const values = [...totals].map(([number, weight]) => ({ number, weight, key: String(number) })).sort(byWeightThenName);
  const clusters = [];
  for (const value of values) {
    const home = clusters.find((cluster) => Math.abs(cluster.seed.number - value.number) <= tolerance);
    if (home) home.numbers.add(value.number);
    else clusters.push({ seed: value, numbers: new Set([value.number]) });
  }
  return clusters.map((cluster) => ({
    number: cluster.seed.number,
    weight: observations.filter((o) => cluster.numbers.has(valueOf(o))).reduce((sum, o) => sum + o.weight, 0),
    observations: observations.filter((o) => cluster.numbers.has(valueOf(o))),
  }));
}

// ---------------------------------------------------------------- custom properties

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const DIMENSION = /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)$/;
const DURATION = /^(?:\d+\.?\d*|\.\d+)(?:ms|s)$/;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;
const BEZIER = /^cubic-bezier\(\s*-?[\d.]+\s*(?:,\s*-?[\d.]+\s*){3}\)$/;
const VAR = /^var\(\s*(--[^\s,)]+)\s*(?:,[^)]*)?\)$/;
const KIND_NAME = { color: "colour", dimension: "dimension", duration: "duration", "cubic-bezier": "cubic-bezier", number: "number", shadow: "shadow", family: "font family or keyword" };

/** The type of a CSS value written as text: color, dimension, duration, cubic-bezier, number, shadow or family. */
export function classifyValue(text) {
  const value = String(text).trim();
  if (value === "") return null;
  if (HEX.test(value) || RGB.test(value)) return "color";
  if (DIMENSION.test(value)) return "dimension";
  if (DURATION.test(value)) return "duration";
  if (BEZIER.test(value)) return "cubic-bezier";
  if (NUMBER.test(value)) return "number";
  if (/(?:rgba?\(|#[0-9a-f]{3,8}\b)/i.test(value) && /-?\d+\.?\d*px/.test(value)) return "shadow";
  return "family";
}

/** The kind each template token takes, from its template value (a reference takes its target's kind). */
function templateKinds(templateTree) {
  const values = new Map(leafPaths(templateTree).map((path) => [path.join("."), path.reduce((node, key) => node[key], templateTree).$value]));
  const kindOf = (name, depth = 0) => {
    const value = values.get(name);
    const reference = typeof value === "string" ? /^\{([^}]+)\}$/.exec(value) : null;
    if (reference) return depth > 8 || !values.has(reference[1]) ? null : kindOf(reference[1], depth + 1);
    return classifyValue(value);
  };
  return new Map([...values.keys()].map((name) => [name, kindOf(name)]));
}

/** The token a custom property name maps onto: the longest "<group>-<name>" the name is or ends in after a "-". Null if none or tied. */
function tokenForProperty(property, tokenNames) {
  const bare = property.replace(/^--/, "");
  const hits = tokenNames.filter((name) => {
    const key = name.replaceAll(".", "-");
    return bare === key || bare.endsWith("-" + key);
  });
  if (hits.length === 0) return null;
  const longest = Math.max(...hits.map((name) => name.length));
  const best = hits.filter((name) => name.length === longest);
  return best.length === 1 ? best[0] : null;
}

const TRANSLUCENT = (raw) => `${JSON.stringify(raw)} is translucent; its on-screen colour depends on what is behind it`;

/** A custom property value made fit for its token, or `{ reason }`. */
function coerceCustomValue(raw, kind, name) {
  const found = classifyValue(raw);
  if (found !== kind) return { reason: `${JSON.stringify(raw)} is a ${KIND_NAME[found] ?? "empty value"}, but ${name} takes a ${KIND_NAME[kind] ?? "value of its template type"}` };
  const text = raw.trim();
  if (kind === "number") return { value: Number(text) };
  if (kind === "color") {
    if (HEX.test(text)) {
      const digits = text.slice(1).toLowerCase();
      const full = digits.length <= 4 ? [...digits].map((c) => c + c).join("") : digits;
      if (full.length === 8 && full.slice(6) !== "ff") return { reason: TRANSLUCENT(raw) };
      return { value: "#" + full.slice(0, 6) };
    }
    const color = parseColor(text);
    return color.alpha < 1 ? { reason: TRANSLUCENT(raw) } : { value: hex(color) };
  }
  return { value: text };
}

const toPixels = (text) => {
  const match = /^(-?[\d.]+)(px|rem|em)$/.exec(String(text));
  return match ? parseFloat(match[1]) * (match[2] === "px" ? 1 : REM_PX) : null;
};
const labOfHex = (text) => {
  const n = parseInt(text.slice(1), 16);
  return toOklab({ r: n >> 16, g: (n >> 8) & 255, b: n & 255 });
};

/** Whether a custom property value and a computed-style value are one value for a token of this kind. */
function sameValue(kind, a, b, threshold) {
  if (kind === "color") return oklabDistance(labOfHex(a), labOfHex(b)) <= threshold;
  if (kind === "dimension") return toPixels(a) !== null && toPixels(b) !== null && Math.abs(toPixels(a) - toPixels(b)) <= SIZE_TOLERANCE_PX;
  if (kind === "number") return Math.abs(Number(a) - Number(b)) < 1e-9;
  return String(a) === String(b);
}

/**
 * Fill tokens from the captures' custom properties, overriding `filled`. Returns the evidence block
 * `{ unmatched, ignored, ambiguous }`. The matching rule is stated in docs/propose.md.
 */
function applyCustomProperties(captures, templateTree, filled, threshold) {
  const kinds = templateKinds(templateTree);
  const tokenNames = [...kinds.keys()];
  const unmatched = new Set();
  const ignored = [];
  const ambiguous = [];
  const accepted = new Map(); // token -> entry; the first capture that supplies it wins
  for (const capture of captures) {
    const properties = Object.keys(capture.customProperties).sort();
    const mappedTo = new Map(properties.map((property) => [property, tokenForProperty(property, tokenNames)]));
    /** Characters before "<group>-<name>" in the property name; 0 is the exact name. */
    const prefixLength = (property, token) => property.length - 2 - token.length;
    const ignore = (property, token, reason) => ignored.push({ capture: capture.path, property, token, value: capture.customProperties[property], reason });
    const candidates = new Map(); // token -> [{property, value, raw, prefix}]
    const offer = (property, token, value, raw) => {
      if (!candidates.has(token)) candidates.set(token, []);
      candidates.get(token).push({ property, value, raw, capture: capture.path, prefix: prefixLength(property, token) });
    };
    /** The candidate that wins for a token: shortest prefix (the exact name is prefix 0); a tie of different values wins nothing. */
    const decide = (token) => {
      const offered = candidates.get(token) ?? [];
      if (offered.length === 0) return { entry: null, tied: [], rest: [] };
      const shortest = Math.min(...offered.map((c) => c.prefix));
      const tied = offered.filter((c) => c.prefix === shortest);
      const values = new Set(tied.map((c) => c.value));
      return { entry: values.size === 1 ? tied[0] : null, tied, rest: offered.filter((c) => c.prefix !== shortest) };
    };
    const pending = [];
    for (const property of properties) {
      const token = mappedTo.get(property);
      if (token === null) {
        unmatched.add(property);
        continue;
      }
      const raw = String(capture.customProperties[property]).trim();
      if (VAR.test(raw)) {
        pending.push({ property, token, raw });
        continue;
      }
      const coerced = coerceCustomValue(raw, kinds.get(token), token);
      if (coerced.reason) ignore(property, token, coerced.reason);
      else offer(property, token, coerced.value, raw);
    }
    // var(--other): a reference when --other is itself an accepted token of the same kind; passes let chains settle.
    for (let pass = 0; pass < 8 && pending.length > 0; pass++) {
      for (let index = pending.length - 1; index >= 0; index--) {
        const { property, token, raw } = pending[index];
        const targetToken = mappedTo.get(VAR.exec(raw)[1]);
        if (targetToken && targetToken !== token && decide(targetToken).entry && kinds.get(targetToken) === kinds.get(token)) {
          pending.splice(index, 1);
          offer(property, token, `{${targetToken}}`, raw);
        }
      }
    }
    for (const { property, token, raw } of pending) {
      const target = VAR.exec(raw)[1];
      const literal = capture.customProperties[target];
      if (literal === undefined) ignore(property, token, `var() points at ${target}, which is not a custom property in this capture`);
      else if (VAR.test(String(literal).trim())) ignore(property, token, `var() points at ${target}, a chain this rule does not follow`);
      else {
        const coerced = coerceCustomValue(String(literal).trim(), kinds.get(token), token);
        if (coerced.reason) ignore(property, token, `var() ${coerced.reason}`);
        else offer(property, token, coerced.value, raw);
      }
    }
    for (const token of [...candidates.keys()].sort()) {
      const { entry, tied, rest } = decide(token);
      for (const loser of rest) ignore(loser.property, token, `a custom property with a shorter prefix (${tied[0].property}) supplies ${token}`);
      if (!entry) {
        ambiguous.push({ capture: capture.path, token, candidates: tied.map((c) => ({ property: c.property, value: c.raw })) });
        continue;
      }
      for (const twin of tied.filter((c) => c !== entry)) ignore(twin.property, token, `${entry.property} has the same prefix length and the same value`);
      const earlier = accepted.get(token);
      if (!earlier) accepted.set(token, entry);
      else if (earlier.value !== entry.value) ignore(entry.property, token, `an earlier capture (${earlier.capture}) already supplies ${token}`);
    }
  }
  for (const [token, entry] of accepted) {
    const computed = filled.get(token);
    const extra = { from: "custom-property", customProperty: entry.property };
    const isReference = typeof entry.value === "string" && entry.value.startsWith("{");
    if (computed && !isReference && !sameValue(kinds.get(token), String(entry.value), String(computed.value), threshold)) {
      extra.computedStyleDisagreement = { value: computed.value, rule: computed.rule };
    }
    filled.set(token, {
      value: entry.value,
      sources: [{ capture: entry.capture, seen: 1, values: [entry.raw] }],
      unit: "custom property",
      rule: `custom property ${entry.property}: its name ends in ${token.replaceAll(".", "-")}`,
      extra,
    });
  }
  const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  ignored.sort((x, y) => order(x.capture, y.capture) || order(x.property, y.property));
  return { unmatched: [...unmatched].sort(), ignored, ambiguous };
}

// ---------------------------------------------------------------- the proposal

function leafPaths(tree, path = []) {
  return Object.entries(tree).flatMap(([key, node]) => {
    if (key.startsWith("$")) return [];
    return "$value" in node ? [[...path, key]] : leafPaths(node, [...path, key]);
  });
}

/**
 * Propose tokens from capture files. Pure apart from reading the inputs.
 * @returns {{tokens: object, evidence: object}}
 */
export function propose(captureFiles, { threshold = DEFAULT_THRESHOLD, template = DEFAULT_TEMPLATE, spaceBase = DEFAULT_SPACE_BASE, pathBase } = {}) {
  if (!(threshold >= 0) || !Number.isFinite(threshold)) throw new UsageError(`--threshold must be a number >= 0, got ${threshold}.`);
  if (!(spaceBase > 0) || !Number.isFinite(spaceBase)) throw new UsageError(`--space-base must be a number > 0, got ${spaceBase}.`);
  if (captureFiles.length === 0) throw new UsageError("Give at least one capture file.");
  const names = captureFiles.map((file) => displayPath(file, pathBase));
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new UsageError(`Two captures are both named ${duplicate}; rename one.`);
  const captures = captureFiles.map((file, index) => readCapture(file, names[index]));
  const order = captures.map((capture) => capture.path);
  const templateTree = JSON.parse(readFileSync(template, "utf8"));
  const skipped = [];

  /** token name -> {value, sources, unit, rule, candidates, margin} */
  const filled = new Map();
  const rank = (items, valueOf, weightOf) => {
    const totals = new Map();
    for (const item of items) totals.set(valueOf(item), (totals.get(valueOf(item)) ?? 0) + weightOf(item));
    return [...totals].map(([value, weight]) => ({ value, weight })).sort((x, y) => y.weight - x.weight || (String(x.value) < String(y.value) ? -1 : 1));
  };
  /**
   * `pool`: every candidate the rule chose among, `{value, weight}` in the rule's own order. The evidence keeps
   * the chosen one first, then up to three others in that order, and the margin (chosen weight minus the next
   * candidate's, in the token's unit; negative when the rule chose against the heavier one).
   */
  const fill = (name, value, observations, unit, rule, { weightOf, shown, pool } = {}) => {
    if (observations.length === 0) return;
    const chosen = pool?.find((candidate) => candidate.value === value);
    const candidates = chosen ? [chosen, ...pool.filter((candidate) => candidate !== chosen)].slice(0, 4) : [];
    const margin = candidates.length > 1 ? candidates[0].weight - candidates[1].weight : null;
    filled.set(name, { value, sources: sourcesOf(observations, order, weightOf, shown), unit, rule, extra: { candidates, margin } });
  };

  // Colour
  const background = clusterColors(observe(captures, (c) => c.background), threshold, skipped);
  const text = clusterColors(observe(captures, (c) => c.text), threshold, skipped);
  const border = clusterColors(observe(captures, (c) => c.border), threshold, skipped);
  const AREA = "px of capture area (each element's vote capped at the viewport)";
  const CHARS = "characters of own text";
  const ELEMENTS = "elements";
  const poolOf = (clusters) => clusters.map((cluster) => ({ value: cluster.hex, weight: cluster.weight }));
  const fillColor = (name, cluster, unit, rule, clusters) => cluster && fill(name, cluster.hex, cluster.observations, unit, rule, { pool: poolOf(clusters) });
  const surface = background[0];
  fillColor("color.surface", surface, AREA, "heaviest background", background);
  const lighter = surface ? background.filter((c) => c.lab.L > surface.lab.L) : [];
  fillColor("color.surface-raised", lighter[0], AREA, "heaviest background lighter than surface", lighter);
  const darker = surface
    ? background.filter((c) => c.lab.L < surface.lab.L).sort((x, y) => chroma(x.lab) - chroma(y.lab) || byWeightThenName(x, y))
    : [];
  fillColor("color.surface-sunken", darker[0], AREA, "least chromatic background darker than surface (ties: heaviest)", darker);
  const contrast = (cluster) => (surface ? contrastRatio(cluster.color, surface.color) : cluster.weight);
  const inkOrder = [...text].sort((x, y) => contrast(y) - contrast(x) || byWeightThenName(x, y));
  const ink = inkOrder[0];
  fillColor("color.ink", ink, CHARS, surface ? "text colour of the highest contrast against the surface" : "heaviest text colour (no surface to contrast against)", inkOrder);
  const quieter = ink ? text.filter((c) => contrast(c) < contrast(ink)) : [];
  fillColor("color.ink-muted", quieter[0], CHARS, "heaviest text colour of lower contrast than ink", quieter);
  fillColor("color.line", border[0], ELEMENTS, "heaviest border colour", border);
  const chromatic = [
    ...background.map((cluster) => ({ cluster, unit: AREA })),
    ...text.map((cluster) => ({ cluster, unit: CHARS })),
    ...border.map((cluster) => ({ cluster, unit: ELEMENTS })),
  ]
    .filter(({ cluster }) => chroma(cluster.lab) >= ACCENT_MIN_CHROMA)
    .sort((x, y) => chroma(y.cluster.lab) - chroma(x.cluster.lab) || byWeightThenName(x.cluster, y.cluster));
  if (chromatic[0]) fillColor("color.accent", chromatic[0].cluster, chromatic[0].unit, `most chromatic colour (OKLab chroma >= ${ACCENT_MIN_CHROMA})`, chromatic.map((entry) => entry.cluster));

  // Type
  const styles = captures.flatMap((capture) =>
    capture.styles.map((style) => ({
      capture: capture.path,
      family: needString(style, "family", capture.path),
      size: needString(style, "size", capture.path),
      fontWeight: needString(style, "weight", capture.path), // CSS font-weight; `weight` is the evidence weight, set below
      lineHeight: needString(style, "lineHeight", capture.path),
      letterSpacing: needString(style, "letterSpacing", capture.path),
      textTransform: needString(style, "textTransform", capture.path),
      value: needString(style, "size", capture.path),
      weightOf: needCount(style, "textWeight", capture.path),
    })),
  );
  const sizeClusters = clusterNumbers(
    styles.map((style) => ({ ...style, weight: style.weightOf })),
    SIZE_TOLERANCE_PX,
    (style) => px(style.size),
  ).sort((x, y) => x.number - y.number);
  const sizeSeen = (o) => o.weightOf;
  const topStyle = (cluster) => [...cluster.observations].sort((x, y) => y.weightOf - x.weightOf || (x.value < y.value ? -1 : 1))[0];
  const families = observe(captures, (c) => c.families).sort((x, y) => y.weight - x.weight);
  if (sizeClusters.length > 0) {
    const byWeight = [...sizeClusters].sort((x, y) => y.weight - x.weight || x.number - y.number);
    const body = byWeight[0];
    const bodyIndex = sizeClusters.indexOf(body);
    const below = sizeClusters.slice(0, bodyIndex).reverse(); // nearest first
    const above = sizeClusters.slice(bodyIndex + 1).slice(-3); // ascending, the three largest
    const SIZE_RULE = "type size by rank around the heaviest size (body)";
    const sizePool = byWeight.map((cluster) => ({ value: rem(cluster.number), weight: cluster.weight }));
    const setSize = (name, cluster) => cluster && fill(name, rem(cluster.number), cluster.observations, CHARS, SIZE_RULE, { weightOf: sizeSeen, pool: sizePool });
    setSize("font.size-body", body);
    setSize("font.size-small", below[0]);
    setSize("font.size-label", below[1]);
    ["font.size-heading", "font.size-title", "font.size-display"].forEach((name, index) => setSize(name, above[index]));

    const bodyStyle = topStyle(body);
    const parsedWeight = (style) => (Number.isFinite(+style.fontWeight) ? +style.fontWeight : null);
    const leading = (style, size) => {
      const line = px(style.lineHeight);
      return line === null ? null : +(line / size).toFixed(3);
    };
    /** Fill a token from the styles of one size cluster that share the chosen style's measure. */
    const fillMeasure = (name, cluster, style, measure, shown, rule) => {
      const value = measure(style);
      if (value === null) return;
      const mine = cluster.observations.filter((o) => measure(o) === value);
      const pool = rank(cluster.observations.filter((o) => measure(o) !== null), measure, sizeSeen);
      fill(name, value, mine, CHARS, rule, { weightOf: sizeSeen, shown, pool });
    };
    fillMeasure("font.weight-regular", body, bodyStyle, parsedWeight, (o) => String(o.fontWeight), "weight of the body style");
    fillMeasure("font.leading-body", body, bodyStyle, (o) => leading(o, body.number), (o) => String(leading(o, body.number)), "line height / size of the body style");

    const largest = sizeClusters[sizeClusters.length - 1];
    if (largest !== body) {
      const largestStyle = topStyle(largest);
      fillMeasure("font.weight-display", largest, largestStyle, parsedWeight, (o) => String(o.fontWeight), "weight of the largest style");
      fillMeasure("font.leading-display", largest, largestStyle, (o) => leading(o, largest.number), (o) => String(leading(o, largest.number)), "line height / size of the largest style");
      fillMeasure("font.family-display", largest, largestStyle, (o) => o.family, (o) => o.family, "family of the largest style");
    }

    const label = styles
      .filter((style) => style.textTransform === "uppercase" && px(style.letterSpacing) > 0 && px(style.size) > 0)
      .sort((x, y) => y.weightOf - x.weightOf || (x.value < y.value ? -1 : 1));
    if (label[0]) {
      const trackingOf = (style) => `${+(px(style.letterSpacing) / px(style.size)).toFixed(2)}em`;
      const pool = rank(label, trackingOf, sizeSeen);
      fill("font.tracking-label", trackingOf(label[0]), [label[0]], CHARS, "letter spacing / size of the heaviest uppercase style", { weightOf: sizeSeen, shown: (o) => o.letterSpacing, pool });
    }
  }
  if (families.length > 0) {
    const top = families[0].value;
    fill("font.family-body", top, families.filter((family) => family.value === top), CHARS, "heaviest font family", { pool: rank(families, (f) => f.value, (f) => f.weight) });
  }

  // Spacing: fitted to steps named by the template, step N = N * base.
  const spacing = observe(captures, (c) => c.spacing);
  const unfittedSpacing = new Map();
  const stepNames = leafPaths(templateTree)
    .filter(([group, name]) => group === "space" && /^\d+$/.test(name))
    .map(([, name]) => ({ name, px: +name * spaceBase }))
    .filter((step) => step.px > 0);
  const fitted = new Map(stepNames.map((step) => [step.name, []]));
  for (const observation of spacing) {
    const pixels = px(observation.value);
    const nearest = pixels === null ? null : [...stepNames].sort((x, y) => Math.abs(x.px - pixels) - Math.abs(y.px - pixels) || x.px - y.px)[0];
    if (nearest && Math.abs(nearest.px - pixels) <= SPACE_TOLERANCE_PX) fitted.get(nearest.name).push(observation);
    else unfittedSpacing.set(observation.value, (unfittedSpacing.get(observation.value) ?? 0) + observation.weight);
  }
  for (const step of stepNames) fill(`space.${step.name}`, `${step.px}px`, fitted.get(step.name), ELEMENTS, `nearest step of ${spaceBase}px, within ${SPACE_TOLERANCE_PX}px`);

  // Radius and shadow
  const radii = clusterNumbers(observe(captures, (c) => c.radius), RADIUS_TOLERANCE_PX, (o) => px(o.value));
  const pill = radii.filter((cluster) => cluster.number >= PILL_PX).sort((x, y) => y.weight - x.weight);
  const rest = radii.filter((cluster) => cluster.number < PILL_PX).sort((x, y) => y.number - x.number);
  const radiusPool = (clusters) => clusters.map((cluster) => ({ value: `${cluster.number}px`, weight: cluster.weight }));
  const setRadius = (name, cluster, pool, rule) => cluster && fill(name, `${cluster.number}px`, cluster.observations, ELEMENTS, rule, { pool: radiusPool(pool) });
  setRadius("radius.control", pill[0], pill, `heaviest radius of ${PILL_PX}px or more (pill)`);
  setRadius("radius.card", rest[0], rest, "largest radius below the pill");
  setRadius("radius.art", rest[1], rest.slice(1), "second-largest radius below the pill");
  const shadows = observe(captures, (c) => c.shadow).sort((x, y) => y.weight - x.weight || (x.value < y.value ? -1 : 1));
  if (shadows.length > 0) fill("shadow.raised", shadows[0].value, shadows.filter((s) => s.value === shadows[0].value), ELEMENTS, "heaviest box shadow", { pool: rank(shadows, (s) => s.value, (s) => s.weight) });


  // Custom properties: the strongest evidence for the token their name maps onto.
  const customProperties = applyCustomProperties(captures, templateTree, filled, threshold);

  // Assemble: the template's names, in the template's order.
  const tokens = structuredClone(templateTree);
  tokens.$description =
    "DRAFT proposed by propose.mjs from the captures listed in the evidence file. " +
    "A person approves it; propose never writes tokens.json. A null $value has no evidence and is listed under unfilled.";
  tokens.$extensions = { [MARKER]: { version: 1 } };
  const evidenceTokens = {};
  const unfilled = [];
  for (const path of leafPaths(templateTree)) {
    const name = path.join(".");
    const leaf = path.reduce((node, key) => node[key], tokens);
    const entry = filled.get(name);
    if (entry) {
      leaf.$value = entry.value;
      evidenceTokens[name] = { value: entry.value, rule: entry.rule, unit: entry.unit, sources: entry.sources, ...entry.extra };
    } else {
      leaf.$value = null;
      const hasRule = ruleNames.has(name) || /^space\.\d+$/.test(name);
      unfilled.push({ token: name, reason: hasRule ? "no evidence in the captures" : "no proposal rule: not measured by extract, or a decision for a person" });
    }
  }

  tokens.$extensions[MARKER].digest = digestOf(tokens);

  const evidence = {
    $extensions: { [MARKER]: { version: 1 } },
    schema: PROPOSE_EVIDENCE_SCHEMA,
    options: { threshold, spaceBase, template: template === DEFAULT_TEMPLATE ? "templates/tokens.json" : displayPath(template, pathBase) },
    captures: order,
    tokens: evidenceTokens,
    customProperties,
    unfilled,
    unfitted: { spacing: [...unfittedSpacing].map(([value, seen]) => ({ value, seen })).sort((x, y) => y.seen - x.seen || (x.value < y.value ? -1 : 1)) },
    skipped: { colors: [...new Map(skipped.map((s) => [s.value, s])).values()].sort((x, y) => (x.value < y.value ? -1 : 1)) },
  };
  return { tokens, evidence };
}

/** Names that have a proposal rule, so "no rule" and "no evidence" can be told apart. */
const ruleNames = new Set([
  "color.surface", "color.surface-raised", "color.surface-sunken", "color.ink", "color.ink-muted", "color.line", "color.accent",
  "font.family-display", "font.family-body", "font.size-label", "font.size-small", "font.size-body", "font.size-heading", "font.size-title",
  "font.size-display", "font.weight-regular", "font.weight-display", "font.tracking-label", "font.leading-body", "font.leading-display",
  "radius.control", "radius.card", "radius.art", "shadow.raised",
]);

// ---------------------------------------------------------------- writing

/** sha256 of the draft's JSON with its own digest left out. Any change to a name, value or description changes it; whitespace does not. */
function digestOf(tokens, key = MARKER) {
  const copy = structuredClone(tokens);
  delete copy.$extensions?.[key]?.digest;
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
}

/** "foreign" (not written by propose), "edited" (carries the marker but not a matching digest), or "intact". */
function ownership(file) {
  let json;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return "foreign";
    throw error;
  }
  // A draft an earlier release wrote carries the marker under another name prefix. Its digest was taken with
  // that key in place, so verify it under the key found, and treat a mismatch as edited, never as foreign.
  const key = findProposeMarkerKey(json?.$extensions);
  if (key === undefined) return "foreign";
  return json.$extensions[key].digest === digestOf(json, key) ? "intact" : "edited";
}

function assertWritable(file, what, { checkEdits = false, overwriteEdited = false } = {}) {
  if (!existsSync(file)) return;
  const state = statSync(file).isFile() ? ownership(file) : "foreign";
  if (state === "foreign") {
    throw new OutputNotOwned(`${file} exists and was not written by propose (${what}). Choose another --out, or remove it yourself.`);
  }
  if (checkEdits && state === "edited" && !overwriteEdited) {
    throw new DraftEdited(`${file} was written by propose and has been edited since (its digest no longer matches). Re-running would overwrite the edits. Move the draft, or pass --overwrite-edited.`);
  }
}

const writeAtomic = (file, text) => {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
};

/** Propose and write `<out>` and `<out>.evidence.json`. Checks every output path before writing any. */
export function writeProposal(captureFiles, out, options = {}) {
  const target = resolve(out);
  const evidenceTarget = `${target}.evidence.json`;
  if (basename(target).toLowerCase() === "tokens.json") {
    throw new OutputNotOwned(`${out}: propose never writes a file called tokens.json. Write a draft, review it, then move it yourself.`);
  }
  assertWritable(target, "draft", { checkEdits: true, overwriteEdited: options.overwriteEdited });
  assertWritable(evidenceTarget, "evidence");
  const { tokens, evidence } = propose(captureFiles, { ...options, pathBase: dirname(target) });
  writeAtomic(target, JSON.stringify(tokens, null, 2) + "\n");
  writeAtomic(evidenceTarget, JSON.stringify(evidence, null, 2) + "\n");
  return { tokens, evidence, out: target, evidenceOut: evidenceTarget };
}

// ---------------------------------------------------------------- CLI

const HELP = `Usage: node propose.mjs <capture.json...> --out <draft.tokens.json> [options]

Reads captures written by extract.mjs and writes a draft W3C tokens file plus
<draft.tokens.json>.evidence.json (which capture each value came from, how often it
was seen, which token names are unfilled). It never writes tokens.json and refuses to
overwrite a file it did not write.

Options:
  --out <file>         the draft to write (required)
  --threshold <n>      OKLab distance under which colours merge (default ${DEFAULT_THRESHOLD})
  --template <file>    tokens file whose names the draft uses (default templates/tokens.json)
  --overwrite-edited   replace a draft propose wrote that a person has edited since (default: refuse)
  --space-base <px>    one step of the spacing scale, space.N = N * base (default ${DEFAULT_SPACE_BASE})
  --help               this text

Exit status: 0 written, 1 refused or failed, 2 bad usage.`;

/** The text of a numeric option as a number; `propose` is the one place that checks its range. Empty or unreadable text is NaN, which it refuses. */
const numberOption = (text) => (text.trim() === "" ? NaN : Number(text));
const NAMED = [CaptureFormatError, OutputNotOwned, DraftEdited, UsageError];

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        out: { type: "string" },
        threshold: { type: "string" },
        template: { type: "string" },
        "space-base": { type: "string" },
        "overwrite-edited": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    if (error.code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`UsageError: ${error.message}\n\n${HELP}`);
      process.exit(2);
    }
    throw error;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (!values.out || positionals.length === 0) {
    console.error(`UsageError: give at least one capture and --out.\n\n${HELP}`);
    process.exit(2);
  }
  const options = { overwriteEdited: Boolean(values["overwrite-edited"]) };
  if (values.threshold !== undefined) options.threshold = numberOption(values.threshold);
  if (values.template !== undefined) options.template = values.template;
  if (values["space-base"] !== undefined) options.spaceBase = numberOption(values["space-base"]);
  const result = writeProposal(positionals, values.out, options);
  console.error(`Wrote ${result.out} and ${result.evidenceOut} (${Object.keys(result.evidence.tokens).length} filled, ${result.evidence.unfilled.length} unfilled)`);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    // A named error is a refusal the message explains. Anything else is a bug: keep its stack.
    console.error(NAMED.some((type) => error instanceof type) ? `${error.name}: ${error.message}` : (error.stack ?? String(error)));
    process.exit(error instanceof UsageError ? 2 : 1);
  });
}
