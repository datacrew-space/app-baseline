import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCaptures, formatReport, InvalidCapture } from "../compare.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const cli = join(here, "..", "compare.mjs");
const fixture = (name) => join(here, "fixtures", name);
const load = (name) => JSON.parse(readFileSync(fixture(name), "utf8"));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

test("identical captures report no differences", () => {
  const report = compareCaptures(load("compare-a.json"), load("compare-a.json"));
  assert.equal(report.identical, true);
  assert.deepEqual(report.differences, []);
  assert.equal(report.count, 0);
});

test("the fixture pair reports exactly one colour, one type and one landmark difference", () => {
  const report = compareCaptures(load("compare-a.json"), load("compare-b.json"));
  assert.equal(report.count, 3);
  assert.deepEqual(
    report.differences.map((d) => [d.scope, d.group, d.key, d.kind]),
    [
      ["page", "colors", "background", "changed"],
      ["page", "typography", "styles", "changed"],
      ["page", "landmark", "nav#0", "moved"],
    ],
  );
  const [colour, type, landmark] = report.differences;
  assert.deepEqual(colour.removed, ["rgb(20, 20, 40)"]);
  assert.deepEqual(colour.added, ["rgb(30, 30, 60)"]);
  assert.match(type.added[0], /36px/);
  assert.match(type.removed[0], /32px/);
  assert.deepEqual(landmark.changes.box.width, { from: 0.2, to: 0.25 });
});

test("weights, timestamps and ranking order alone are not differences", () => {
  const a = load("compare-a.json");
  const b = load("compare-a.json");
  b.capturedAt = "2030-01-01T00:00:00.000Z";
  b.spacing = [{ value: "16px", weight: 1 }, { value: "8px", weight: 2 }];
  assert.equal(compareCaptures(a, b).count, 0);
});

test("added and removed landmarks, and motion values, are reported", () => {
  const a = load("compare-a.json");
  const b = load("compare-a.json");
  b.landmarks.pop();
  b.landmarks.push({ ...a.landmarks[0], tag: "footer" });
  b.motion.keyframes = ["fade-in"];
  const report = compareCaptures(a, b);
  const seen = report.differences.map((d) => `${d.group}:${d.key}:${d.kind}`).sort();
  assert.deepEqual(seen, ["landmark:footer#0:added", "landmark:main#0:removed", "motion:keyframes:changed"]);
});

test("a box shift inside the tolerance is not a move", () => {
  const b = load("compare-a.json");
  b.landmarks[1].box.width = 0.204;
  assert.equal(compareCaptures(load("compare-a.json"), b).count, 0);
});

test("viewport captures are compared by width; a width in only one file is a difference", () => {
  const withViewports = (mutate) => {
    const capture = load("compare-a.json");
    capture.viewports = [390, 768].map((width) => ({ width, height: 800, capture: structuredClone(load("compare-a.json")) }));
    mutate?.(capture);
    return capture;
  };
  assert.equal(compareCaptures(withViewports(), withViewports()).count, 0);
  const changed = compareCaptures(withViewports(), withViewports((c) => { c.viewports[0].capture.radius = [{ value: "4px", weight: 1 }]; }));
  assert.deepEqual(changed.differences.map((d) => [d.scope, d.group, d.key]), [["viewport 390", "radius", "radius"]]);
  const missing = compareCaptures(withViewports(), withViewports((c) => { c.viewports.pop(); }));
  assert.deepEqual(missing.differences.map((d) => [d.scope, d.group, d.kind]), [["viewport 768", "viewport", "removed"]]);
});

test("a capture with a different schema, or missing a group, is refused by name", () => {
  const bad = load("compare-a.json");
  bad.schema = "something/else";
  assert.throws(() => compareCaptures(bad, load("compare-a.json")), InvalidCapture);
  const partial = load("compare-a.json");
  delete partial.landmarks;
  assert.throws(() => compareCaptures(load("compare-a.json"), partial), /landmarks/);
});

test("the text report names each difference and says when there is none", () => {
  const text = formatReport(compareCaptures(load("compare-a.json"), load("compare-b.json")));
  assert.match(text, /3 differences/);
  assert.match(text, /colors\.background/);
  assert.match(text, /landmark nav#0 moved/);
  assert.match(formatReport(compareCaptures(load("compare-a.json"), load("compare-a.json"))), /No differences/);
});

test("CLI: identical captures exit 0 and print no differences", () => {
  const result = run(fixture("compare-a.json"), fixture("compare-a.json"));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No differences/);
});

test("CLI: differing captures exit 0 without --fail-on-difference, 1 with it", () => {
  assert.equal(run(fixture("compare-a.json"), fixture("compare-b.json")).status, 0);
  const failing = run(fixture("compare-a.json"), fixture("compare-b.json"), "--fail-on-difference");
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /3 differences/);
  assert.equal(run(fixture("compare-a.json"), fixture("compare-a.json"), "--fail-on-difference").status, 0);
});

test("CLI: --format json and --out write the report as JSON", () => {
  const stdout = run(fixture("compare-a.json"), fixture("compare-b.json"), "--format", "json");
  assert.equal(JSON.parse(stdout.stdout).count, 3);
  const out = join(mkdtempSync(join(tmpdir(), "compare-")), "report.json");
  const written = run(fixture("compare-a.json"), fixture("compare-b.json"), "--format", "json", "--out", out);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).schema, "app-baseline.capture-comparison/1");
});

test("CLI: bad usage and unreadable input exit 2", () => {
  assert.equal(run().status, 2);
  assert.equal(run(fixture("compare-a.json")).status, 2);
  assert.equal(run(fixture("compare-a.json"), fixture("compare-b.json"), "--format", "xml").status, 2);
  assert.equal(run(fixture("compare-a.json"), fixture("missing.json")).status, 2);
  const junk = join(mkdtempSync(join(tmpdir(), "compare-")), "junk.json");
  writeFileSync(junk, "{not json");
  const result = run(fixture("compare-a.json"), junk);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /InvalidCapture/);
});

test("CLI: --help prints usage and exits 0", () => {
  const result = run("--help");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--fail-on-difference/);
});

test("a repeated viewport width is refused, not silently overwritten", () => {
  const withRepeat = (radius) => {
    const capture = load("compare-a.json");
    capture.viewports = [390, 390].map((width) => ({ width, height: 800, capture: load("compare-a.json") }));
    if (radius) capture.viewports[0].capture.radius = [{ value: radius, weight: 1 }];
    return capture;
  };
  assert.throws(() => compareCaptures(withRepeat(), withRepeat("4px")), (error) => error instanceof InvalidCapture && /390/.test(error.message));
});

test("malformed lists and landmarks raise InvalidCapture", () => {
  const broken = (mutate) => {
    const capture = load("compare-a.json");
    mutate(capture);
    return capture;
  };
  const cases = {
    "landmark without box": (c) => delete c.landmarks[0].box,
    "landmark box edge not a number": (c) => (c.landmarks[0].box.width = "wide"),
    "landmark box edge not finite": (c) => (c.landmarks[0].box.x = null),
    "null colour entry": (c) => (c.colors.background[0] = null),
    "colour entry without a value": (c) => (c.colors.text[0] = { weight: 1 }),
    "spacing entry not an object": (c) => (c.spacing[0] = 8),
    "type style without a size": (c) => delete c.typography.styles[0].size,
    "motion entry not a string": (c) => (c.motion.keyframes = [3]),
    "viewport width not an integer": (c) => (c.viewports = [{ width: "390", capture: load("compare-a.json") }]),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    assert.throws(() => compareCaptures(load("compare-a.json"), broken(mutate)), InvalidCapture, name);
  }
});

test("CLI: a malformed capture exits 2 with InvalidCapture, not a crash", () => {
  const capture = load("compare-a.json");
  delete capture.landmarks[0].box;
  const file = join(mkdtempSync(join(tmpdir(), "compare-")), "nobox.json");
  writeFileSync(file, JSON.stringify(capture));
  const result = run(fixture("compare-a.json"), file);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /InvalidCapture/);
});

test("CLI: an unwritable --out exits 2 with OutputUnwritable, even for identical captures", () => {
  const out = join(mkdtempSync(join(tmpdir(), "compare-")), "no-such-dir", "report.txt");
  const result = run(fixture("compare-a.json"), fixture("compare-a.json"), "--out", out);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /OutputUnwritable/);
});

test("landmark box edges are compared in thousandths: a step of 0.010 is never a move, 0.011 always is", () => {
  const moved = (from, to) => {
    const a = load("compare-a.json");
    const b = load("compare-a.json");
    a.landmarks[1].box.x = from;
    b.landmarks[1].box.x = to;
    return compareCaptures(a, b).count === 1;
  };
  assert.equal(moved(0.2, 0.21), false);
  assert.equal(moved(0.29, 0.3), false);
  assert.equal(moved(0.7, 0.71), false);
  assert.equal(moved(0.21, 0.2), false);
  assert.equal(moved(0.2, 0.211), true);
  assert.equal(moved(0.29, 0.301), true);
  assert.equal(moved(0.7, 0.711), true);
});

test("a capture is accepted under another name prefix, and refused for another kind or version", () => {
  const a = load("compare-a.json");
  assert.equal(compareCaptures({ ...a, schema: "old-name.design-capture/1" }, a).identical, true);
  for (const schema of ["x.other/1", "app-baseline.design-capture/2", undefined]) {
    assert.throws(() => compareCaptures({ ...a, schema }, a), InvalidCapture, String(schema));
  }
});
