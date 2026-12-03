// The reference-app fixture is read as text by the lint and propose tests, so nothing else would notice it
// breaking. These tests check what can be checked without building it: its JSON parses, its sources are
// balanced, and every station and track id its screens name is one the catalogue defines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE = fileURLToPath(new URL("./fixtures/reference-app", import.meta.url));

/** Relative paths of every file under `root`. */
const walk = (root, prefix = "") =>
  readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(root, join(prefix, entry.name)) : [join(prefix, entry.name)],
  );

/** Problems with unbalanced (), [], {} in TypeScript or TSX text, ignoring strings, template text and comments. */
export function delimiterProblems(text) {
  const pairs = { ")": "(", "]": "[", "}": "{" };
  const stack = [];
  const problems = [];
  const line = (index) => text.slice(0, index).split("\n").length;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return [...problems, `line ${line(i)}: comment never closed`];
      i = end + 1;
    } else if (char === '"' || char === "'") {
      i += 1;
      while (i < text.length && text[i] !== char && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      if (text[i] !== char) problems.push(`line ${line(i)}: string never closed`);
    } else if (char === "`") {
      i += 1;
      while (i < text.length && text[i] !== "`") i += text[i] === "\\" ? 2 : 1;
      if (i >= text.length) return [...problems, `line ${line(i)}: template never closed`];
    } else if ("([{".includes(char)) {
      stack.push([char, i]);
    } else if (char in pairs) {
      const open = stack.pop();
      if (!open || open[0] !== pairs[char]) problems.push(`line ${line(i)}: unexpected "${char}"`);
    }
  }
  for (const [char, index] of stack) problems.push(`line ${line(index)}: "${char}" never closed`);
  return problems;
}

/** Everything wrong with the fixture at `root`: unparseable JSON, unbalanced sources, unresolved ids. */
export function referenceAppProblems(root) {
  const problems = [];
  const files = walk(root);
  for (const file of files.filter((name) => extname(name) === ".json")) {
    try {
      JSON.parse(readFileSync(join(root, file), "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      problems.push(`${file}: not JSON (${error.message})`);
    }
  }
  for (const file of files.filter((name) => [".ts", ".tsx"].includes(extname(name)))) {
    for (const problem of delimiterProblems(readFileSync(join(root, file), "utf8"))) problems.push(`${file}: ${problem}`);
  }
  // Ids the app can play: stations are declared in the catalogue, tracks by their tone table.
  const catalog = readFileSync(join(root, "src/data/catalog.ts"), "utf8");
  const stationIds = new Set([...catalog.matchAll(/^\s*\{ id: "([a-z0-9-]+)"/gm)].map((match) => match[1]));
  const trackIds = new Set([...catalog.matchAll(/^\s*"(track-[a-z0-9-]+)":/gm)].map((match) => match[1]));
  if (stationIds.size === 0 || trackIds.size === 0) problems.push("src/data/catalog.ts: no station or track ids found");
  // A screen named rejected-* is a recorded refusal: it is meant to name ids the app does not have.
  for (const file of files.filter((name) => name.endsWith(".openui") && !name.includes("rejected-"))) {
    const source = readFileSync(join(root, file), "utf8");
    const named = (call) => [...source.matchAll(new RegExp(String.raw`${call}\(\[([^\]]*)\]`, "g"))].flatMap((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((id) => id[1]));
    const featured = [...source.matchAll(/Feature\("([^"]+)"/g)].map((match) => match[1]);
    for (const id of [...named("StationGrid"), ...featured]) if (!stationIds.has(id)) problems.push(`${file}: no station "${id}"`);
    for (const id of named("TrackList")) if (!trackIds.has(id)) problems.push(`${file}: no track "${id}"`);
  }
  return problems;
}

test("the reference-app fixture parses and every id its screens name resolves", () => {
  assert.deepEqual(referenceAppProblems(FIXTURE), []);
});

test("a deliberately broken copy of the fixture is reported", () => {
  const copy = mkdtempSync(join(tmpdir(), "reference-app-"));
  try {
    cpSync(FIXTURE, copy, { recursive: true });
    const edit = (file, change) => {
      const path = join(copy, file);
      writeFileSync(path, change(readFileSync(path, "utf8")));
    };
    edit("src/openui/live-screen.json", (text) => text.replace('"generated"', "generated"));
    edit("src/components/Card.tsx", (text) => `${text}\nexport const broken = (`);
    edit("src/openui/recorded-screen.openui", (text) => text.replace('"track-three"', '"track-nine"').replace('"music-box"', '"no-such-station"'));
    const problems = referenceAppProblems(copy).join("\n");
    assert.match(problems, /live-screen\.json: not JSON/);
    assert.match(problems, /Card\.tsx: line \d+: "\(" never closed/);
    assert.match(problems, /recorded-screen\.openui: no track "track-nine"/);
    assert.match(problems, /recorded-screen\.openui: no station "no-such-station"/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
