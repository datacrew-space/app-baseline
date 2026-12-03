import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { after, describe, it } from "node:test";
import { BrowserLaunchError, UsageError, runChecks } from "../index.mjs";
import { fixture } from "./helpers.mjs";

const out = mkdtempSync(join(tmpdir(), "browser-checks-more-"));
after(() => rmSync(out, { recursive: true, force: true }));
let counter = 0;
const run = (options) =>
  runChecks({ ...(options.servers ? {} : { server: fixture() }), screenshotsDir: join(out, `run-${(counter += 1)}`), log: () => {}, ...options });
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

describe("a check that throws", () => {
  for (const [what, body] of [
    ["undefined", async () => { throw undefined; }],
    ["0", async () => { throw 0; }],
    ["null", async () => { throw null; }],
    ["an empty string", async () => { throw ""; }],
    ["a rejection with no reason", () => Promise.reject()],
    ["an Error", async () => { throw new Error("real"); }],
  ]) {
    it(`fails when it throws ${what}`, async () => {
      const results = await run({ checks: [{ name: "t", run: body }, { name: "later", run: async () => {} }] });
      assert.deepEqual(results.map((r) => r.ok), [false, true]);
      assert.equal(typeof results[0].error, "string");
      assert.ok(results[0].error.length > 0);
    });
  }
});

describe("check timeouts", () => {
  it("a hung check fails by name, its pages are closed, and later checks run", async () => {
    const pages = [];
    const lines = [];
    let closedByThen;
    const results = await run({
      log: (line) => lines.push(line),
      checks: [
        { name: "hangs", timeoutMs: 5000, run: async ({ open }) => { pages.push(await open()); await new Promise(() => {}); } },
        { name: "later", run: async ({ open }) => { closedByThen = pages[0].isClosed(); await open(); } },
      ],
    });
    assert.equal(closedByThen, true, "the hung check's page was closed before the next check ran");
    assert.deepEqual(results.map((r) => [r.name, r.ok]), [["hangs", false], ["later", true]]);
    assert.match(results[0].error, /timed out after 5000 ms/);
    assert.match(lines.join("\n"), /FAIL {2}hangs[\s\S]*timed out after 5000 ms/);
    assert.equal(pages[0].isClosed(), true);
  });

  it("a run-wide checkTimeoutMs applies, and a check's own timeoutMs wins over it", async () => {
    const results = await run({
      checkTimeoutMs: 300,
      checks: [
        { name: "short", run: () => sleep(2000) },
        { name: "long", timeoutMs: 5000, run: () => sleep(800) },
      ],
    });
    assert.deepEqual(results.map((r) => r.ok), [false, true]);
  });

  it("rejects a timeout that is not a positive number", async () => {
    await assert.rejects(run({ checks: [{ name: "a", timeoutMs: 0, run: async () => {} }] }), UsageError);
    await assert.rejects(run({ checkTimeoutMs: "soon", checks: [{ name: "a", run: async () => {} }] }), UsageError);
  });
});

describe("browser contexts", () => {
  it("closes every page a check opened, whether it passed or failed, before the next check starts", async () => {
    const pages = [];
    const closedWhenNextStarted = [];
    const seesEarlier = (name, run) => ({
      name,
      run: async (context) => {
        closedWhenNextStarted.push(pages.map((page) => page.isClosed()));
        await run(context);
      },
    });
    await run({
      checks: [
        seesEarlier("passes", async ({ open }) => { pages.push(await open(), await open()); }),
        seesEarlier("fails", async ({ open }) => { pages.push(await open()); throw new Error("x"); }),
        seesEarlier("after", async () => {}),
      ],
    });
    assert.deepEqual(closedWhenNextStarted, [[], [true, true], [true, true, true]]);
  });
});

describe("screenshots", () => {
  it("are unique per target and check, so the same name in two checks does not collide", async () => {
    const results = await run({
      checks: [
        { name: "one", run: async ({ open, shot }) => { await open(); await shot("home"); } },
        { name: "two", run: async ({ open, shot }) => { await open(); await shot("home"); } },
      ],
    });
    const [a, b] = results.map((r) => r.screenshots[0]);
    assert.notEqual(a, b);
    assert.ok(existsSync(a) && existsSync(b));
  });

  it("a name used twice in one check fails the check instead of overwriting", async () => {
    const [result] = await run({
      checks: [{ name: "twice", run: async ({ open, shot }) => { await open(); await shot("home"); await shot("home"); } }],
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /already used/);
  });

  it("never leave screenshotsDir, whatever the target, check or screenshot is called", async () => {
    const dir = join(out, "escape");
    const results = await runChecks({
      servers: { app: fixture() },
      targets: [{ name: "..", server: "app" }, { name: "a/../../b", server: "app" }],
      screenshotsDir: dir,
      log: () => {},

      checks: [{ name: "../c", run: async ({ open, shot }) => { await open(); await shot("../../x"); } }],
    });
    assert.deepEqual(results.map((r) => r.ok), [true, true]);
    for (const result of results) {
      for (const file of result.screenshots) assert.ok(resolve(file).startsWith(resolve(dir) + sep), file);
    }
  });

  it("targets or checks whose names collide once made safe are refused", async () => {
    const noop = async () => {};
    await assert.rejects(
      run({ servers: { app: fixture() }, targets: [{ name: "a b", server: "app" }, { name: "a-b", server: "app" }], checks: [{ name: "x", run: noop }] }),
      (error) => error instanceof UsageError && /collide/.test(error.message),
    );
    await assert.rejects(
      run({ checks: [{ name: "a b", run: noop }, { name: "a-b", run: noop }] }),
      (error) => error instanceof UsageError && /collide/.test(error.message),
    );
  });

  it("retry once when a screenshot fails, and fail the check when it fails twice", async () => {
    let calls = 0;
    const results = await run({
      checks: [
        { name: "flaky", run: async ({ open, shot }) => {
          const page = await open();
          const real = page.screenshot.bind(page);
          page.screenshot = async (options) => {
            calls += 1;
            if (calls === 1) throw new Error("captureScreenshot failed");
            return real(options);
          };
          await shot("home", page);
        } },
        { name: "broken", run: async ({ open, shot }) => {
          const page = await open();
          page.screenshot = async () => { calls += 10; throw new Error("still failing"); };
          await shot("home", page);
        } },
      ],
    });
    assert.equal(results[0].ok, true);
    assert.equal(calls, 2 + 20, "one failure and one retry, then two failures");
    assert.equal(results[1].ok, false);
    assert.match(results[1].error, /still failing/);
  });
});

describe("selecting checks", () => {
  it("any unmatched only name is an error, even when another matches", async () => {
    await assert.rejects(
      run({ only: ["a", "zzz"], checks: [{ name: "a", run: async () => {} }] }),
      (error) => error instanceof UsageError && /zzz/.test(error.message),
    );
  });
});

describe("pages", () => {
  it("open fails on a 404 or 500 unless the check opts out", async () => {
    const results = await run({
      checks: [
        { name: "404", run: async ({ open }) => { await open("missing"); } },
        { name: "500", run: async ({ open }) => { await open("broken"); } },
        { name: "opt-out", run: async ({ open }) => { await open("missing", { expectOk: false }); } },
      ],
    });
    assert.deepEqual(results.map((r) => r.ok), [false, false, true]);
    assert.match(results[0].error, /404/);
    assert.match(results[1].error, /500/);
  });

  it("a favicon that is not there is not counted as an error", async () => {
    const [result] = await run({
      checks: [{ name: "favicon", run: async ({ open, assertNoErrors, errors }) => {
        const page = await open("favicon-page");
        await page.waitForLoadState("networkidle");
        assert.deepEqual(errors(page).all, []);
        assertNoErrors(page);
      } }],
    });
    assert.equal(result.ok, true, result.error);
  });

  it("errors(page) says which mistake it is when the page was not opened by open()", async () => {
    const [result] = await run({
      checks: [{ name: "foreign", run: async ({ browser, errors }) => {
        const page = await (await browser.newContext()).newPage();
        errors(page);
      } }],
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /not opened by open\(\)/);
  });

  it("a target path without a trailing slash still resolves relative paths under it", async () => {
    const [result] = await run({
      servers: { app: fixture() },
      targets: [{ name: "prefixed", server: "app", path: "/base" }],
      checks: [{ name: "base", run: async ({ open, url }) => {
        assert.match(url, /\/base\/$/);
        const page = await open();
        assert.equal(await page.locator("h1").innerText(), "base");
      } }],
    });
    assert.equal(result.ok, true, result.error);
  });
});

describe("Chrome", () => {
  it("a bad chromePath raises BrowserLaunchError naming it, and the servers are stopped", async () => {
    let stopped = 0;
    await assert.rejects(
      run({
        server: { start: async () => ({ url: "http://localhost:9/", stop: async () => { stopped += 1; } }) },
        chromePath: join(out, "no-such-chrome"),
        checks: [{ name: "a", run: async () => {} }],
      }),
      (error) => error instanceof BrowserLaunchError && /no-such-chrome/.test(error.message),
    );
    assert.equal(stopped, 1);
  });

  it("CHROME_PATH is honoured", async () => {
    const before = process.env.CHROME_PATH;
    process.env.CHROME_PATH = join(out, "env-chrome-path");
    try {
      await assert.rejects(run({ checks: [{ name: "a", run: async () => {} }] }), (error) => error instanceof BrowserLaunchError && /env-chrome-path/.test(error.message));
    } finally {
      if (before === undefined) delete process.env.CHROME_PATH;
      else process.env.CHROME_PATH = before;
    }
  });
});
