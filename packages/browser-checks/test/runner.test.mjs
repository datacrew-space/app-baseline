import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { UsageError, runChecks } from "../index.mjs";
import { fixture } from "./helpers.mjs";

const out = mkdtempSync(join(tmpdir(), "browser-checks-run-"));
after(() => rmSync(out, { recursive: true, force: true }));
const quiet = [];
const log = (line) => quiet.push(line);
const shotsDir = (name) => join(out, name);
const pngSignature = (path) => readFileSync(path).subarray(0, 4).toString("hex") === "89504e47";

describe("runChecks", () => {
  it("runs passing checks in order, writes screenshots and prints PASS lines", async () => {
    const order = [];
    const lines = [];
    const results = await runChecks({
      server: fixture(),
      screenshotsDir: shotsDir("pass"),
      log: (line) => lines.push(line),
      checks: [
        { name: "home", run: async ({ open, shot }) => {
          order.push("home");
          const page = await open();
          assert.equal(await page.locator("h1").innerText(), "root");
          await shot("home", page);
        } },
        { name: "again", run: async ({ open, shot }) => { order.push("again"); await open(); await shot("again"); } },
      ],
    });
    assert.deepEqual(order, ["home", "again"]);
    assert.deepEqual(results.map((r) => [r.name, r.ok]), [["home", true], ["again", true]]);
    for (const result of results) {
      assert.equal(result.screenshots.length, 1);
      assert.equal(existsSync(result.screenshots[0]), true);
      assert.equal(pngSignature(result.screenshots[0]), true);
    }
    assert.match(lines.join("\n"), /PASS {2}home/);
    assert.match(lines.join("\n"), /PASS {2}again/);
  });

  it("a failing check does not stop the later ones and is reported FAIL with its message", async () => {
    const lines = [];
    const results = await runChecks({
      server: fixture(),
      screenshotsDir: shotsDir("fail"),
      log: (line) => lines.push(line),
      checks: [
        { name: "bad", run: async () => { throw new Error("expected a thing"); } },
        { name: "good", run: async ({ open }) => { await open(); } },
      ],
    });
    assert.deepEqual(results.map((r) => [r.name, r.ok]), [["bad", false], ["good", true]]);
    assert.match(results[0].error, /expected a thing/);
    assert.match(lines.join("\n"), /FAIL {2}bad[\s\S]*expected a thing/);
    assert.match(lines.join("\n"), /PASS {2}good/);
  });

  it("collects console and page errors per page so a check can assert none", async () => {
    let seen;
    const results = await runChecks({
      server: fixture(),
      screenshotsDir: shotsDir("errors"),
      log,
      checks: [
        { name: "sees-error", run: async ({ open, errors }) => {
          const page = await open("errors");
          seen = errors(page);
        } },
        { name: "clean-page", run: async ({ open, assertNoErrors }) => { assertNoErrors(await open()); } },
        { name: "dirty-page", run: async ({ open, assertNoErrors }) => { assertNoErrors(await open("errors")); } },
      ],
    });
    assert.ok(seen.console.some((m) => m.includes("boom in page")), JSON.stringify(seen));
    assert.deepEqual(results.map((r) => r.ok), [true, true, false]);
    assert.match(results[2].error, /boom in page/);
  });

  it("runs the same checks against a second target under a path prefix, labelled by target", async () => {
    const lines = [];
    const results = await runChecks({
      servers: { app: fixture() },
      targets: [{ name: "standalone", server: "app" }, { name: "prefixed", server: "app", path: "/base/" }],
      screenshotsDir: shotsDir("targets"),
      log: (line) => lines.push(line),
      checks: [
        { name: "heading", run: async ({ open, shot, target }) => {
          const page = await open();
          assert.equal(await page.locator("h1").innerText(), target === "prefixed" ? "base" : "root");
          await shot("page", page);
        } },
      ],
    });
    assert.deepEqual(results.map((r) => [r.target, r.name, r.ok]), [["standalone", "heading", true], ["prefixed", "heading", true]]);
    assert.match(results[0].screenshots[0], /standalone[\\/]/);
    assert.match(results[1].screenshots[0], /prefixed[\\/]/);
    assert.match(lines.join("\n"), /PASS {2}prefixed\/heading/);
  });

  it("stops the servers after a check throws", async () => {
    let stopped = 0;
    await runChecks({
      server: { start: async () => ({ url: "http://127.0.0.1:9/", stop: async () => { stopped += 1; } }) },
      screenshotsDir: shotsDir("stop"),
      log,
      checks: [{ name: "throws", run: async () => { throw new Error("no"); } }],
    });
    assert.equal(stopped, 1);
  });

  it("stops the servers when a later server cannot start", async () => {
    let stopped = 0;
    await assert.rejects(
      runChecks({
        servers: {
          a: { start: async () => ({ url: "http://127.0.0.1:9/", stop: async () => { stopped += 1; } }) },
          b: fixture({ FIXTURE_MODE: "exit" }),
        },
        targets: [{ name: "a", server: "a" }, { name: "b", server: "b" }],
        screenshotsDir: shotsDir("setup"),
        log,
        checks: [{ name: "x", run: async () => {} }],
      }),
      /boom on startup/,
    );
    assert.equal(stopped, 1);
  });

  it("rejects duplicate check names, zero checks, and an only filter that matches nothing", async () => {
    const base = { server: fixture(), screenshotsDir: shotsDir("usage"), log };
    const noop = async () => {};
    await assert.rejects(runChecks({ ...base, checks: [{ name: "a", run: noop }, { name: "a", run: noop }] }), (e) => e instanceof UsageError && /duplicate.*a/i.test(e.message));
    await assert.rejects(runChecks({ ...base, checks: [] }), (e) => e instanceof UsageError && /no checks/i.test(e.message));
    await assert.rejects(runChecks({ ...base, checks: [{ name: "a", run: noop }], only: "nope" }), (e) => e instanceof UsageError && /nope/.test(e.message));
  });

  it("screenshot names that differ only by letter case collide, as they are one file on Windows and macOS", async () => {
    const results = await runChecks({
      server: fixture(),
      screenshotsDir: shotsDir("case"),
      log,
      checks: [{ name: "twice", run: async ({ open, shot }) => { await open(); await shot("Home"); await shot("home"); } }],
    });
    assert.equal(results[0].ok, false);
    assert.match(results[0].error, /already used/);
  });

  it("only runs the named check", async () => {
    const ran = [];
    const results = await runChecks({
      server: fixture(),
      screenshotsDir: shotsDir("only"),
      log,
      only: "b",
      checks: [{ name: "a", run: async () => ran.push("a") }, { name: "b", run: async () => ran.push("b") }],
    });
    assert.deepEqual(ran, ["b"]);
    assert.equal(results.length, 1);
  });
});
