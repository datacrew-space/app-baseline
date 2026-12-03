import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { flattenTokens } from "../tokens-to-css.mjs";
import { propose, writeProposal, CaptureFormatError, OutputNotOwned, DraftEdited, DEFAULT_THRESHOLD, parseColor, toOklab, oklabDistance } from "../propose.mjs";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const CLI = here("../propose.mjs");
const A = here("./fixtures/propose/near-duplicates.capture.json");
const B = here("./fixtures/propose/second.capture.json");
const TEMPLATE = here("../templates/tokens.json");
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const scratch = () => mkdtempSync(join(tmpdir(), "propose-test-"));
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

/** The draft without its unfilled (null) leaves, so tokens-to-css's flattenTokens accepts it. */
function stripUnfilled(tree) {
  const copy = structuredClone(tree);
  const walk = (node) => {
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith("$") || child === null || typeof child !== "object") continue;
      if ("$value" in child) {
        if (child.$value === null) delete node[key];
      } else walk(child);
    }
  };
  walk(copy);
  return copy;
}

test("writes a W3C tokens draft and an evidence file", () => {
  const dir = scratch();
  try {
    const out = join(dir, "draft.tokens.json");
    const run = cli(A, "--out", out);
    assert.equal(run.status, 0, run.stderr);
    const draft = load(out);
    assert.equal(draft.color.surface.$value, "#fbf8f4", "the most-seen background becomes the surface");
    assert.ok(existsSync(`${out}.evidence.json`));
    assert.doesNotThrow(() => flattenTokens(stripUnfilled(draft)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every filled token has evidence naming the capture and how often it was seen", () => {
  const { tokens, evidence } = propose([A, B]);
  const flat = flattenTokens(stripUnfilled(tokens));
  assert.ok(Object.keys(flat).length > 15);
  for (const name of Object.keys(flat)) {
    const entry = evidence.tokens[name];
    assert.ok(entry, `evidence for ${name}`);
    assert.ok(entry.sources.length >= 1);
    for (const source of entry.sources) {
      assert.match(source.capture, /\.capture\.json$/);
      assert.ok(source.seen > 0, `${name} seen count`);
    }
  }
  const surface = evidence.tokens["color.surface"];
  assert.deepEqual(surface.sources.map((s) => s.capture.split("/").pop()), ["near-duplicates.capture.json", "second.capture.json"]);
  assert.equal(surface.sources[0].seen, 90000 + 5000 + 3000 + 2000);
  assert.equal(surface.sources[1].seen, 10000);
});

test("the draft has exactly the token names of templates/tokens.json; names with no evidence are listed as unfilled, not invented", () => {
  const { tokens, evidence } = propose([A]);
  const names = (tree) => Object.keys(flattenTokens(tree)).sort();
  const template = names(load(TEMPLATE));
  const draftNames = [];
  const collect = (node, path) => {
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith("$")) continue;
      if ("$value" in child) draftNames.push([...path, key].join("."));
      else collect(child, [...path, key]);
    }
  };
  collect(tokens, []);
  assert.deepEqual(draftNames.sort(), template);

  const unfilled = evidence.unfilled.map((entry) => entry.token);
  assert.ok(unfilled.includes("size.sidebar"), "not measured by extract");
  assert.ok(unfilled.includes("color.tone-sky"));
  for (const name of unfilled) {
    const leaf = name.split(".").reduce((node, key) => node[key], tokens);
    assert.equal(leaf.$value, null, `${name} carries no invented value`);
    assert.ok(!(name in evidence.tokens));
  }
  assert.equal(Object.keys(evidence.tokens).length + unfilled.length, template.length);

  // A capture with no radius evidence leaves the radius names unfilled rather than guessing.
  const bare = propose([B]);
  assert.ok(bare.evidence.unfilled.some((entry) => entry.token === "radius.card" && /no evidence/i.test(entry.reason)));
});

test("near-duplicate colours merge into one token; the threshold is an option with a stated default", () => {
  assert.equal(DEFAULT_THRESHOLD, 0.02);
  const merged = propose([A]);
  assert.equal(merged.evidence.tokens["color.surface"].sources[0].values.length, 4, "four near-identical backgrounds became one");
  const hexes = Object.values(flattenTokens(stripUnfilled(merged.tokens))).map((leaf) => leaf.value.toLowerCase());
  assert.ok(!hexes.includes("#fcf8f4"), "a merged-away value is not a token");

  const strict = propose([A], { threshold: 0 });
  assert.equal(strict.evidence.tokens["color.surface"].sources[0].values.length, 1, "threshold 0 merges nothing");
  assert.equal(merged.evidence.tokens["color.surface-raised"].sources[0].seen, 41000);
  assert.equal(strict.evidence.tokens["color.surface-raised"].sources[0].seen, 40000);
});

test("type sizes and spacing are fitted to scale steps", () => {
  const { tokens, evidence } = propose([A]);
  assert.equal(tokens.font["size-body"].$value, "0.9375rem");
  assert.equal(tokens.font["size-label"].$value, "0.6875rem");
  assert.equal(tokens.font["size-display"].$value, "2.5rem");
  assert.equal(tokens.space["2"].$value, "8px");
  assert.equal(evidence.tokens["space.2"].sources[0].seen, 90 + 6, "9px is fitted to the 8px step");
  assert.equal(evidence.tokens["space.6"].sources[0].seen, 60 + 5, "25px is fitted to the 24px step");
  assert.ok(evidence.unfitted.spacing.some((entry) => entry.value === "18px"), "a value near no step is reported, not forced");
});

test("the same input gives byte-identical output", () => {
  const dir = scratch();
  try {
    const one = join(dir, "one.tokens.json");
    const two = join(dir, "two.tokens.json");
    assert.equal(cli(A, B, "--out", one).status, 0);
    assert.equal(cli(A, B, "--out", two).status, 0);
    assert.equal(readFileSync(one, "utf8"), readFileSync(two, "utf8"));
    assert.equal(readFileSync(`${one}.evidence.json`, "utf8"), readFileSync(`${two}.evidence.json`, "utf8"));
    const before = readFileSync(one, "utf8");
    assert.equal(cli(A, B, "--out", one).status, 0, "re-running over its own draft is allowed");
    assert.equal(readFileSync(one, "utf8"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses, non-zero, when --out is an existing file not written by propose", () => {
  const dir = scratch();
  try {
    const hand = join(dir, "hand.json");
    const body = JSON.stringify({ color: { ink: { $value: "#000000" } } });
    writeFileSync(hand, body);
    const run = cli(A, "--out", hand);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /OutputNotOwned/);
    assert.equal(readFileSync(hand, "utf8"), body, "file untouched");
    assert.ok(!existsSync(`${hand}.evidence.json`));
    assert.throws(() => writeProposal([A], hand), OutputNotOwned);

    const notJson = join(dir, "notes.txt");
    writeFileSync(notJson, "hand written");
    assert.notEqual(cli(A, "--out", notJson).status, 0);
    assert.equal(readFileSync(notJson, "utf8"), "hand written");

    const approved = join(dir, "tokens.json");
    assert.notEqual(cli(A, "--out", approved).status, 0, "a file called tokens.json is never written");
    assert.ok(!existsSync(approved));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a file that is not a capture, with a named error", () => {
  const dir = scratch();
  try {
    const bad = join(dir, "bad.capture.json");
    writeFileSync(bad, JSON.stringify({ schema: "something-else/1" }));
    assert.throws(() => propose([bad]), CaptureFormatError);
    const missingKey = join(dir, "missing.capture.json");
    const broken = load(A);
    delete broken.radius;
    writeFileSync(missingKey, JSON.stringify(broken));
    assert.throws(() => propose([missingKey]), CaptureFormatError);
    const run = cli(bad, "--out", join(dir, "x.tokens.json"));
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /CaptureFormatError/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--help documents usage and the default threshold and exits 0", () => {
  const run = cli("--help");
  assert.equal(run.status, 0);
  assert.match(run.stdout, /--out/);
  assert.match(run.stdout, /--threshold/);
  assert.match(run.stdout, /0\.02/);
});

// ---- custom properties: the strongest evidence for the token their name maps onto

const VARS_PREFIXED = here("./fixtures/propose/vars-prefixed.capture.json");
const VARS_OTHER = here("./fixtures/propose/vars-other-names.capture.json");
const VARS_MISTYPED = here("./fixtures/propose/vars-mistyped.capture.json");

test("a custom property whose name ends in -<group>-<name> fills that token, whatever its prefix, and the evidence says so", () => {
  const { tokens, evidence } = propose([VARS_PREFIXED]);
  assert.equal(tokens.color.ink.$value, "#111111", "the custom property beats the computed-style rule (#2b2a28)");
  assert.equal(tokens.font["size-body"].$value, "1rem");
  assert.equal(tokens.motion.quick.$value, "200ms", "a token with no computed-style rule is filled too");
  assert.equal(tokens.font["weight-regular"].$value, 500, "a numeric token gets a number");
  const entry = evidence.tokens["color.ink"];
  assert.equal(entry.from, "custom-property");
  assert.equal(entry.customProperty, "--acme-color-ink");
  assert.match(entry.rule, /custom property/);
  assert.ok(entry.sources[0].capture.endsWith("vars-prefixed.capture.json"));
  assert.deepEqual(entry.sources[0].values, ["#111111"]);
  assert.equal(evidence.tokens["space.2"].from, "custom-property");
});

test("when computed styles disagree with a custom property the property is kept and the disagreement is recorded", () => {
  const { evidence } = propose([VARS_PREFIXED]);
  assert.deepEqual(evidence.tokens["color.ink"].computedStyleDisagreement, { value: "#2b2a28", rule: "text colour of the highest contrast against the surface" });
  assert.equal(evidence.tokens["font.size-body"].computedStyleDisagreement.value, "0.9375rem");
  assert.equal(evidence.tokens["color.surface"].computedStyleDisagreement, undefined, "agreement records nothing");
  assert.equal(evidence.tokens["space.2"].computedStyleDisagreement, undefined);
  assert.equal(evidence.tokens["motion.quick"].computedStyleDisagreement, undefined, "no computed value to disagree with");
});

test("a var() that points at another mapped property becomes a token reference", () => {
  const { tokens, evidence } = propose([VARS_PREFIXED]);
  assert.equal(tokens.color.focus.$value, "{color.ink}");
  assert.equal(evidence.tokens["color.focus"].customProperty, "--acme-color-focus");
});

test("a site whose variables use other names gets exactly the computed-style proposal, and the evidence lists the unmatched names", () => {
  const plain = propose([A]);
  const other = propose([VARS_OTHER]);
  assert.deepEqual(other.tokens, plain.tokens);
  assert.deepEqual(Object.keys(other.evidence.tokens), Object.keys(plain.evidence.tokens));
  assert.ok(Object.values(other.evidence.tokens).every((entry) => entry.from === undefined), "no value came from a custom property");
  assert.deepEqual(other.evidence.customProperties.unmatched, ["--bg", "--brand-primary", "--fg", "--gap", "--text-main"]);
  assert.deepEqual(other.evidence.customProperties.ignored, []);
});

test("a wrongly typed custom property is ignored, the computed-style value stands, and the evidence says why", () => {
  const { tokens, evidence } = propose([VARS_MISTYPED]);
  const plain = propose([A]);
  assert.equal(tokens.color.ink.$value, plain.tokens.color.ink.$value, "a length is not a colour");
  assert.equal(tokens.font["weight-regular"].$value, plain.tokens.font["weight-regular"].$value);
  assert.equal(tokens.motion.quick.$value, null, "140 is not a duration, and nothing else fills it");
  assert.equal(tokens.space["2"].$value, "8px");
  const ignored = Object.fromEntries(evidence.customProperties.ignored.map((entry) => [entry.property, entry]));
  assert.equal(ignored["--x-color-ink"].token, "color.ink");
  assert.match(ignored["--x-color-ink"].reason, /colou?r/);
  assert.match(ignored["--x-motion-quick"].reason, /duration/);
  assert.match(ignored["--x-space-2"].reason, /dimension/);
  assert.match(ignored["--x-color-focus"].reason, /var\(\)/);
  assert.equal(evidence.tokens["color.ink"].from, undefined);
});

// Round trip: a recorded capture of the sample app's page (see docs/propose.md) is proposed from, and every proposed token is compared with templates/tokens.json.
const REFERENCE_CAPTURE = here("./fixtures/propose/reference.capture.json");
const PX_TOLERANCE = 0.5; // sizes and radii: the tolerance propose itself merges type sizes within
const NUMBER_TOLERANCE = 0.01; // unitless numbers (line height ratios)

// KNOWN GAPS of the computed-style rules, for this page, when the capture's custom properties are withheld.
// This is a list of shortcomings, not of expectations. Each gap token is pinned to its current state
// (GAP_PROPOSED below: the wrong value it gets today; any token not named there is unfilled). A gap token
// that becomes a correct match passes, and the list can shrink: delete the entry. A gap token whose state
// changes to a different wrong value, or from unfilled to a wrong value, fails. Every token NOT listed here
// must match.
const GAP_PROPOSED = {
  "font.size-body": "0.8125rem",
  "font.size-small": "0.6875rem",
  "font.size-heading": "0.9375rem",
};
const KNOWN_GAPS = {
  "color.on-accent": "computed styles carry no 'text on the accent' relation",
  "color.focus": "no rule; a focus ring is a state, not measured by extract",
  "color.tone-blush": "decorative card tones: no rule says which background is a tone",
  "color.tone-sage": "decorative card tones",
  "color.tone-sky": "decorative card tones",
  "color.tone-sand": "decorative card tones",
  "color.tone-lilac": "decorative card tones",
  "font.size-label": "needs two sizes below the body size; the heaviest size is wrong, so only one lies below it",
  "font.size-small": "the heaviest size is the 13px secondary text, so rank-around-body is off by one",
  "font.size-body": "the page sets more characters in 13px than in 15px; computed styles carry no text colour to tie a size to ink",
  "font.size-heading": "no 20px text is rendered on this page",
  "font.weight-medium": "no rule",
  "border.hairline": "border widths are not measured by extract",
  "border.focus": "border widths are not measured by extract",
  "size.sidebar": "layout sizes are not measured by extract",
  "size.player": "layout sizes are not measured by extract",
  "size.card-min": "layout sizes are not measured by extract",
  "size.content-max": "layout sizes are not measured by extract",
  "size.control": "layout sizes are not measured by extract",
  "size.control-large": "layout sizes are not measured by extract",
  "size.icon": "layout sizes are not measured by extract",
  "size.icon-stroke": "layout sizes are not measured by extract",
  "size.art-thumb": "layout sizes are not measured by extract",
  "size.art-hero": "layout sizes are not measured by extract",
  "size.slider-track": "layout sizes are not measured by extract",
  "size.slider-thumb": "layout sizes are not measured by extract",
  "size.breakpoint-narrow": "layout sizes are not measured by extract",
  "motion.quick": "motion is not measured by extract",
  "motion.ease": "motion is not measured by extract",
  "motion.press-scale": "motion is not measured by extract",
  "motion.lift": "motion is not measured by extract",
  "opacity.disabled": "opacity is not measured by extract",
};

const hexToLab = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return toOklab({ r: n >> 16, g: (n >> 8) & 255, b: n & 255 });
};
/** Every leaf of a token tree as `{ "group.name": $value }`, references left as written. */
function leaves(tree) {
  const out = {};
  const walk = (node, path) => {
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith("$") || child === null || typeof child !== "object") continue;
      if ("$value" in child) out[[...path, key].join(".")] = child.$value;
      else walk(child, [...path, key]);
    }
  };
  walk(tree, []);
  return out;
}
const toPx = (text) => (text.endsWith("rem") ? parseFloat(text) * 16 : parseFloat(text));
/** A shadow as a list of `{ lengths, colour }` layers, so `a b c rgba()` and `rgba() a b c` compare equal. */
const shadowLayers = (text) =>
  text.split(/,\s*(?![^(]*\))/).map((layer) => {
    const colour = layer.match(/rgba?\([^)]*\)/)[0];
    const lengths = layer.replace(colour, "").trim().split(/\s+/).map(parseFloat);
    while (lengths.length < 4) lengths.push(0); // offset-x, offset-y, blur, spread: a missing spread is 0
    return { lengths, colour: parseColor(colour) };
  });

/** How a proposed value compares with the template's: "match", or "differs". */
function compareToken(name, proposed, expected) {
  if (typeof expected === "string" && expected.startsWith("{")) return proposed === expected ? "match" : "differs";
  if (name.startsWith("color.")) {
    return oklabDistance(hexToLab(proposed), hexToLab(expected)) <= DEFAULT_THRESHOLD ? "match" : "differs";
  }
  if (name.startsWith("shadow.")) {
    const a = shadowLayers(proposed);
    const b = shadowLayers(expected);
    const same = a.length === b.length && a.every((layer, i) => layer.lengths.every((n, j) => n === b[i].lengths[j]) && ["r", "g", "b", "alpha"].every((k) => Math.abs(layer.colour[k] - b[i].colour[k]) < 1e-9));
    return same ? "match" : "differs";
  }
  if (typeof expected === "number") return typeof proposed === "number" && Math.abs(proposed - expected) <= NUMBER_TOLERANCE ? "match" : "differs";
  if (/^-?[\d.]+(px|rem)$/.test(expected)) return Math.abs(toPx(proposed) - toPx(expected)) <= PX_TOLERANCE ? "match" : "differs";
  if (name.startsWith("font.tracking")) return Math.abs(parseFloat(proposed) - parseFloat(expected)) <= NUMBER_TOLERANCE ? "match" : "differs";
  return proposed === expected ? "match" : "differs";
}

/** `{ matched: [names], differs: {name: {proposed, tokens}}, unfilled: [names] }` for a draft against the template. */
function roundTrip(captureFile) {
  const template = leaves(load(TEMPLATE));
  const draft = leaves(propose([captureFile]).tokens);
  const result = { matched: [], differs: {}, unfilled: [] };
  for (const name of Object.keys(template)) {
    if (draft[name] === null) result.unfilled.push(name);
    else if (compareToken(name, draft[name], template[name]) === "match") result.matched.push(name);
    else result.differs[name] = { proposed: draft[name], tokens: template[name] };
  }
  return result;
}

// With the capture's own variables (--ds-<group>-<name>, which are the tokens themselves) this test mostly
// proves the name-matching rule. The test below, without them, is the measure of the computed-style rules.
test("round trip WITH custom properties (mostly proves the name-matching rule): all 59 tokens match templates/tokens.json", () => {
  const template = Object.keys(leaves(load(TEMPLATE)));
  const { matched, differs, unfilled } = roundTrip(REFERENCE_CAPTURE);
  assert.equal(template.length, 59);
  assert.deepEqual(differs, {}, "no proposed token differs from the template");
  assert.deepEqual(unfilled, [], "no token is left unfilled");
  assert.deepEqual(matched, template);
});

test("round trip WITHOUT custom properties (the measure of the computed-style rules): gaps stay pinned, nothing else may fail", () => {
  const dir = scratch();
  try {
    const bare = load(REFERENCE_CAPTURE);
    bare.customProperties = {};
    const file = join(dir, "reference.no-vars.capture.json");
    writeFileSync(file, JSON.stringify(bare));
    const { matched, differs, unfilled } = roundTrip(file);
    const unexpected = [...Object.keys(differs), ...unfilled].filter((name) => !(name in KNOWN_GAPS));
    assert.deepEqual(unexpected, [], "every token outside KNOWN_GAPS matches; one that was right and is now wrong or unfilled fails here");
    for (const name of Object.keys(KNOWN_GAPS)) {
      if (matched.includes(name)) continue; // fixed: delete its KNOWN_GAPS entry; the list can shrink
      const state = name in differs ? differs[name].proposed : null;
      assert.equal(state, GAP_PROPOSED[name] ?? null, `${name}: a known gap changed to a different wrong state (pinned ${GAP_PROPOSED[name] ?? "unfilled"})`);
    }
    const names = Object.keys(leaves(load(TEMPLATE)));
    for (const name of Object.keys(KNOWN_GAPS)) assert.ok(names.includes(name), `${name} is a template token`);
    for (const name of ["color.surface", "color.surface-raised", "color.line", "color.accent", "radius.card", "space.4", "shadow.raised", "font.family-body", "color.ink", "color.ink-muted", "color.surface-sunken"]) {
      assert.ok(matched.includes(name), `${name} was right and must stay right`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- evidence for a value chosen by computed-style rules: runner-ups and margin

function withoutVars(file, dir) {
  const bare = load(file);
  bare.customProperties = {};
  const out = join(dir, "bare.capture.json");
  writeFileSync(out, JSON.stringify(bare));
  return out;
}

test("a value chosen by a computed-style rule records its runner-up candidates and the margin", () => {
  const dir = scratch();
  try {
    const { evidence } = propose([withoutVars(REFERENCE_CAPTURE, dir)]);
    const ink = evidence.tokens["color.ink"];
    assert.deepEqual(ink.candidates.slice(0, 2), [
      { value: "#2b2a28", weight: 198 },
      { value: "#7b766f", weight: 401 },
    ]);
    assert.equal(ink.margin, 198 - 401, "negative: the rule chose against the heavier colour, which a reader should see");
    const body = evidence.tokens["font.size-body"];
    assert.equal(body.candidates[0].value, body.value);
    assert.ok(body.candidates.length >= 2 && body.candidates.length <= 4);
    assert.equal(body.margin, body.candidates[0].weight - body.candidates[1].weight);
    assert.ok(body.margin > 0, "the heaviest size beats the next by this much");
    assert.ok(evidence.tokens["radius.card"].candidates.length >= 2);
    assert.equal(evidence.tokens["space.4"].margin, null, "a spacing step is fitted by name; it has no rivals");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ink is the text colour of the highest contrast against the surface; sunken is the least chromatic darker background", () => {
  const dir = scratch();
  try {
    const { tokens, evidence } = propose([withoutVars(REFERENCE_CAPTURE, dir)]);
    assert.equal(tokens.color.ink.$value, "#2b2a28");
    assert.equal(tokens.color["ink-muted"].$value, "#7b766f");
    assert.equal(tokens.color["surface-sunken"].$value, "#f3eee7");
    assert.match(evidence.tokens["color.ink"].rule, /highest contrast/);
    assert.match(evidence.tokens["color.surface-sunken"].rule, /least chromatic/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evidence values for family, weight and leading tokens list that family, weight or leading, and seen counts only those styles", () => {
  const { evidence } = propose([A]);
  // near-duplicates: body 15px/400 (900 chars) with 11px... the display style is 40px, weight 300, family Display Face, 44/40 = 1.1
  assert.deepEqual(evidence.tokens["font.family-display"].sources[0].values, ['"Display Face", serif']);
  assert.deepEqual(evidence.tokens["font.weight-display"].sources[0].values, ["300"]);
  assert.deepEqual(evidence.tokens["font.leading-display"].sources[0].values, ["1.1"]);
  assert.deepEqual(evidence.tokens["font.weight-regular"].sources[0].values, ["400"]);
  assert.deepEqual(evidence.tokens["font.leading-body"].sources[0].values, ["1.5"]);
  assert.equal(evidence.tokens["font.weight-regular"].sources[0].seen, 900, "only the 400-weight styles of the body size");
  assert.deepEqual(evidence.tokens["font.size-body"].sources[0].values, ["15px"], "a size token still lists sizes");
});

test("seen for a weight counts only styles of that weight", () => {
  const dir = scratch();
  try {
    const mixed = load(A);
    // two styles share the 15px size: 900 characters at 400, 300 characters at 700
    mixed.typography.styles.push({ ...mixed.typography.styles[0], weight: "700", textWeight: 300 });
    const file = join(dir, "mixed.capture.json");
    writeFileSync(file, JSON.stringify(mixed));
    const { tokens, evidence } = propose([file]);
    assert.equal(tokens.font["weight-regular"].$value, 400);
    assert.equal(evidence.tokens["font.weight-regular"].sources[0].seen, 900);
    assert.deepEqual(evidence.tokens["font.weight-regular"].sources[0].values, ["400"]);
    assert.equal(evidence.tokens["font.size-body"].sources[0].seen, 1200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- re-running over an edited draft, usage errors, typed input, paths in evidence

test("re-running over a draft a person edited refuses with DraftEdited unless --overwrite-edited is passed", () => {
  const dir = scratch();
  try {
    const out = join(dir, "draft.tokens.json");
    assert.equal(cli(A, "--out", out).status, 0);
    const untouched = readFileSync(out, "utf8");
    assert.equal(cli(A, "--out", out).status, 0, "an unedited draft is replaced silently");
    const edited = load(out);
    edited.color.ink.$value = "#000000";
    writeFileSync(out, JSON.stringify(edited, null, 2) + "\n");
    const editedText = readFileSync(out, "utf8");
    const run = cli(A, "--out", out);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /DraftEdited/);
    assert.equal(readFileSync(out, "utf8"), editedText, "the edited draft is untouched");
    assert.throws(() => writeProposal([A], out), DraftEdited);
    const forced = cli(A, "--out", out, "--overwrite-edited");
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(readFileSync(out, "utf8"), untouched);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a non-numeric --space-base or --threshold is bad usage: exit 2 with a message", () => {
  const dir = scratch();
  try {
    for (const flag of ["--space-base", "--threshold"]) {
      const run = cli(A, "--out", join(dir, "x.tokens.json"), flag, "abc");
      assert.equal(run.status, 2, `${flag}: ${run.stderr}`);
      assert.match(run.stderr, new RegExp(`UsageError.*${flag}`));
    }
    assert.ok(!existsSync(join(dir, "x.tokens.json")));
    assert.equal(cli(A, "--out", join(dir, "y.tokens.json"), "--space-base", "0").status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("input is checked for type, not only presence", () => {
  const dir = scratch();
  try {
    const attempt = (mutate) => {
      const capture = load(A);
      mutate(capture);
      const file = join(dir, "typed.capture.json");
      writeFileSync(file, JSON.stringify(capture));
      return () => propose([file]);
    };
    assert.throws(attempt((c) => (c.colors.background[0].weight = "401")), CaptureFormatError);
    assert.throws(attempt((c) => (c.colors.background[0].value = 7)), CaptureFormatError);
    assert.throws(attempt((c) => (c.typography.styles[0].textWeight = "900")), CaptureFormatError);
    assert.throws(attempt((c) => (c.typography.styles[0].size = 15)), CaptureFormatError);
    assert.throws(attempt((c) => (c.spacing[0].weight = null)), CaptureFormatError);
    assert.throws(attempt((c) => (c.customProperties = ["--a"])), CaptureFormatError);
    assert.throws(attempt((c) => (c.customProperties = { "--ds-color-ink": 5 })), CaptureFormatError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capture paths in the evidence are relative to the output file, never absolute", () => {
  const dir = scratch();
  try {
    const sub = join(dir, "captures");
    mkdirSync(sub);
    const copy = join(sub, "a.capture.json");
    writeFileSync(copy, readFileSync(A));
    const out = join(dir, "draft.tokens.json");
    const { evidence } = writeProposal([copy], out);
    assert.deepEqual(evidence.captures, ["captures/a.capture.json"]);
    assert.equal(evidence.tokens["color.surface"].sources[0].capture, "captures/a.capture.json");
    const bare = propose([A]).evidence;
    assert.deepEqual(bare.captures, ["near-duplicates.capture.json"], "without an output file: the basename");
    assert.doesNotMatch(JSON.stringify([evidence, bare]), /[A-Za-z]:[\/]|"\/[a-z]/i);
    const mod = join(dir, "bad.capture.json");
    writeFileSync(mod, "{}");
    assert.throws(() => propose([mod]), (error) => error instanceof CaptureFormatError && !error.message.includes(dir.replaceAll("\\", "/")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unexpected error keeps its stack on stderr", () => {
  const dir = scratch();
  try {
    const run = cli(A, "--out", join(dir, "x.tokens.json"), "--template", join(dir, "missing.json"));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /ENOENT/);
    assert.match(run.stderr, /\n\s+at /, "a stack trace");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- several custom properties for one token: exact name, then shortest prefix; a real tie is ambiguous

function captureWithProperties(properties) {
  const dir = scratch();
  const capture = load(A);
  capture.customProperties = properties;
  const file = join(dir, "props.capture.json");
  writeFileSync(file, JSON.stringify(capture));
  return { file, dir };
}
function proposeWithProperties(properties) {
  const { file, dir } = captureWithProperties(properties);
  try {
    return propose([file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("an exact --<group>-<name> beats a prefixed property, whatever their order", () => {
  for (const properties of [
    { "--btn-color-accent": "#ffffff", "--color-accent": "#b9788a" },
    { "--color-accent": "#b9788a", "--btn-color-accent": "#ffffff" },
    { "--a-color-accent": "#000000", "--color-accent": "#b9788a" },
  ]) {
    const { tokens, evidence } = proposeWithProperties(properties);
    assert.equal(tokens.color.accent.$value, "#b9788a", JSON.stringify(properties));
    assert.equal(evidence.tokens["color.accent"].customProperty, "--color-accent");
    assert.deepEqual(evidence.customProperties.ambiguous, []);
  }
});

test("of prefixed properties the shortest prefix wins, not the alphabetically first", () => {
  const { tokens, evidence } = proposeWithProperties({ "--a-b-color-accent": "#ffffff", "--ds-color-accent": "#b9788a" });
  assert.equal(tokens.color.accent.$value, "#b9788a");
  assert.equal(evidence.tokens["color.accent"].customProperty, "--ds-color-accent");
  assert.ok(evidence.customProperties.ignored.some((entry) => entry.property === "--a-b-color-accent" && /--ds-color-accent/.test(entry.reason)));
});

test("a tie in prefix length with different values is ambiguous: no custom-property fill, the candidates are recorded", () => {
  const plain = propose([A]);
  const { tokens, evidence } = proposeWithProperties({ "--aa-color-accent": "#ffffff", "--bb-color-accent": "#000000" });
  assert.equal(tokens.color.accent.$value, plain.tokens.color.accent.$value, "the computed-style rules apply");
  assert.equal(evidence.tokens["color.accent"].from, undefined);
  assert.deepEqual(evidence.customProperties.ambiguous, [
    {
      capture: "props.capture.json",
      token: "color.accent",
      candidates: [
        { property: "--aa-color-accent", value: "#ffffff" },
        { property: "--bb-color-accent", value: "#000000" },
      ],
    },
  ]);
});

test("a tie in prefix length with the same value fills the token", () => {
  const { tokens, evidence } = proposeWithProperties({ "--aa-color-accent": "#b9788a", "--bb-color-accent": "#B9788A" });
  assert.equal(tokens.color.accent.$value, "#b9788a");
  assert.equal(evidence.tokens["color.accent"].from, "custom-property");
  assert.deepEqual(evidence.customProperties.ambiguous, []);
});

// ---- schema ids and the marker: files written under another name prefix stay usable

const asSchema = (schema) => ({ ...load(A), schema });

test("a capture is accepted under the current id and under another name prefix, and refused for another kind or version", () => {
  const dir = scratch();
  try {
    const write = (name, capture) => {
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify(capture));
      return file;
    };
    const expected = propose([A]).tokens;
    assert.deepEqual(propose([write("current.json", asSchema("app-baseline.design-capture/1"))]).tokens, expected);
    assert.deepEqual(propose([write("prefixed.json", asSchema("old-name.design-capture/1"))]).tokens, expected);
    for (const [name, schema] of [["kind.json", "x.other/1"], ["version.json", "app-baseline.design-capture/2"], ["none.json", undefined]]) {
      assert.throws(() => propose([write(name, asSchema(schema))]), CaptureFormatError, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The digest an older release wrote: sha256 of the draft's JSON without the marker's own digest. */
const digestWithout = (tokens, key) => {
  const copy = structuredClone(tokens);
  delete copy.$extensions[key].digest;
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
};

/** A draft as propose wrote it, with the marker under `key` instead (same position, digest recomputed). */
function draftMarkedAs(key) {
  const { tokens } = propose([A]);
  const marker = tokens.$extensions["app-baseline.propose"];
  tokens.$extensions = { [key]: { version: marker.version } };
  tokens.$extensions[key].digest = digestWithout(tokens, key);
  return tokens;
}

test("a draft marked under another name prefix is intact when its digest matches: re-running replaces it with the current marker", () => {
  const dir = scratch();
  try {
    const out = join(dir, "old.tokens.json");
    writeFileSync(out, JSON.stringify(draftMarkedAs("old-name.propose"), null, 2));
    writeFileSync(`${out}.evidence.json`, JSON.stringify({ $extensions: { "old-name.propose": { version: 1 } } }));
    assert.equal(cli(A, "--out", out).status, 0);
    const written = load(out);
    assert.deepEqual(Object.keys(written.$extensions), ["app-baseline.propose"]);
    assert.deepEqual(written, propose([A]).tokens);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a draft marked under another name prefix and edited is never silently overwritten", () => {
  const dir = scratch();
  try {
    const out = join(dir, "old.tokens.json");
    const draft = draftMarkedAs("old-name.propose");
    draft.color.ink.$value = "#123456";
    const body = JSON.stringify(draft, null, 2);
    writeFileSync(out, body);
    assert.throws(() => writeProposal([A], out), DraftEdited);
    const run = cli(A, "--out", out);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /DraftEdited/);
    assert.equal(readFileSync(out, "utf8"), body, "file untouched");
    assert.equal(cli(A, "--out", out, "--overwrite-edited").status, 0, "an explicit flag still replaces it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file with a look-alike extension is foreign, not a draft", () => {
  const dir = scratch();
  try {
    const out = join(dir, "hand.json");
    for (const extensions of [{ "x.other": { version: 1 } }, { "x.propose": { version: 2 } }, { "x.propose": "yes" }]) {
      const body = JSON.stringify({ $extensions: extensions });
      writeFileSync(out, body);
      assert.throws(() => writeProposal([A], out), OutputNotOwned);
      assert.equal(readFileSync(out, "utf8"), body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
