// A run's own resources, strays and outcome. Scenarios that leave stray errors behind run in a child process, because
// node:test would otherwise count the stray error against the test itself.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { chromeResource } from "../chrome.mjs";
import { ServerStartError } from "../index.mjs";
import { openSession } from "../lifecycle.mjs";
import { startOwnedServer } from "../server.mjs";
import { alive, failed, failureText, fixture, killPids, markerProcesses, readPids, runScript, sleep, until } from "./helpers.mjs";

const root = mkdtempSync(join(tmpdir(), "browser-checks-session-"));
after(() => rmSync(root, { recursive: true, force: true }));
let counter = 0;
const scratch = () => join(root, `case-${(counter += 1)}`);
const noop = `{ name: "a", run: async () => {} }`;

const named = (outcome, name) => (outcome.results ?? []).find((result) => result.name === name);

describe("a stray error that lands as a check ends", () => {
  const triggers = {
    "an unhandled rejection": ["stray-reject", `Promise.reject(new Error("stray-reject"));`],
    "an un-awaited Playwright call that closing the page rejects": ["closed", `page.waitForSelector("#never", { timeout: 120000 });`],
    "a throw in an un-awaited then": ["stray-then|closed", `page.locator("h1").innerText().then(() => { throw new Error("stray-then"); });`],
    "a timer that throws after 5 ms": ["stray-timer", `setTimeout(() => { throw new Error("stray-timer"); }, 5);`],
    "a timer that throws after 40 ms": ["stray-timer", `setTimeout(() => { throw new Error("stray-timer"); }, 40);`],
  };
  let middle;
  let last;
  before(async () => {
    const dir = scratch();
    const blocks = Object.entries(triggers).map(
      ([name, [, code]]) => `emit({ trigger: ${JSON.stringify(name)}, ...(await outcome({ server: fixture(), checks: [
        { name: "leaky", run: async ({ open }) => { const page = await open(); ${code} } },
        { name: "after", run: async ({ open }) => { await open(); } }] })) });`,
    );
    middle = await runScript(dir, "middle.mjs", blocks.join("\n"));
    const single = { ...triggers, "a timer that throws after 100 ms": ["stray-timer", `setTimeout(() => { throw new Error("stray-timer"); }, 100);`] };
    const lastBlocks = Object.entries(single).map(
      ([name, [, code]]) => `emit({ trigger: ${JSON.stringify(name)}, ...(await outcome({ server: fixture(), checks: [
        { name: "only", run: async ({ open }) => { const page = await open(); ${code} } }] })) });`,
    );
    last = await runScript(dir, "last.mjs", lastBlocks.join("\n"));
  });

  for (const [name, [pattern]] of Object.entries(triggers)) {
    it(`${name}, then return: the run fails, and the next check is not blamed`, () => {
      assert.equal(middle.code, 0, middle.stderr);
      const outcome = middle.outcomes.find((entry) => entry.trigger === name);
      assert.ok(outcome, middle.stdout + middle.stderr);
      assert.equal(failed(outcome), true, `the run looked clean: ${JSON.stringify(outcome)}`);
      assert.match(failureText(outcome), new RegExp(pattern, "i"));
      assert.equal(named(outcome, "after")?.ok, true, `the innocent check was blamed: ${JSON.stringify(outcome)}`);
    });
  }

  for (const name of [...Object.keys(triggers), "a timer that throws after 100 ms"]) {
    it(`${name} in the last check fails the run`, () => {
      assert.equal(last.code, 0, last.stderr);
      const outcome = last.outcomes.find((entry) => entry.trigger === name);
      assert.ok(outcome, last.stdout + last.stderr);
      assert.equal(failed(outcome), true, `the run looked clean: ${JSON.stringify(outcome)}`);
    });
  }
});

describe("a stray error while setup waits", () => {
  const marker = `launch-marker-${process.pid}-${Date.now()}`;
  const delays = [20, 120, 250, 330];
  const outcomes = new Map();
  let pidsFile;
  before(async () => {
    const dir = scratch();
    pidsFile = join(dir, "pids.json");
    const blocks = delays.map(
      (delay) => `setTimeout(() => { throw new Error("stray-launch"); }, ${delay});
const t${delay} = Date.now();
emit({ delay: ${delay}, ...(await outcome({ server: fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: ${JSON.stringify(pidsFile)} }), launchArgs: [${JSON.stringify(`--browser-checks-marker=${marker}`)}], checks: [${noop}] })) , took: Date.now() - t${delay}, counts: counts() });
await sleep(400);`,
    );
    const run = await runScript(dir, "launch.mjs", blocks.join("\n"), { timeoutMs: 120000 });
    assert.equal(run.code, 0, run.stdout + run.stderr);
    for (const entry of run.outcomes) outcomes.set(entry.delay, entry);
  });

  for (const delay of delays) {
    it(`a stray error ${delay} ms in does not hang the command and leaves no Chrome or server behind`, async () => {
      const outcome = outcomes.get(delay);
      assert.ok(outcome, "the run never finished");
      assert.equal(failed(outcome), true, JSON.stringify(outcome));
      assert.match(failureText(outcome), /stray-launch/);
      assert.ok(outcome.took < 60000, `took ${outcome.took} ms`);
      await until(() => markerProcesses(marker).length === 0, () => `Chrome to end: ${markerProcesses(marker)}`);
      const recorded = existsSync(pidsFile) ? readPids(pidsFile) : [];
      try {
        await until(() => !recorded.some(alive), () => `the server to end (alive: ${recorded.filter(alive)})`);
      } finally {
        killPids(recorded);
      }
    });
  }

  it("an abandoned start is stopped when it arrives, and a start that never arrives does not hang", async () => {
    const dir = scratch();
    const run = await runScript(
      dir,
      "abort.mjs",
      `const url = "http://127.0.0.1:9/";
let stops = 0;
let late = 0;
setTimeout(() => { throw new Error("stray-setup"); }, 100);
const slow = await outcome({ server: { start: async () => { await sleep(700); return { url, stop: async () => { stops += 1; } }; } }, checks: [${noop}] });
emit({ step: "slow", slow, stops, counts: counts() });
setTimeout(() => { throw new Error("stray-hung"); }, 100);
const t0 = Date.now();
const hung = await outcome({ server: { start: () => new Promise(() => {}) }, teardownTimeoutMs: 300, checks: [${noop}] });
emit({ step: "hung", hung, took: Date.now() - t0, counts: counts() });
setTimeout(() => { throw new Error("stray-late"); }, 100);
const lateRun = await outcome({ server: { start: async () => { await sleep(900); return { url, stop: async () => { late += 1; } }; } }, teardownTimeoutMs: 200, checks: [${noop}] });
emit({ step: "late-returned", lateRun, late });
await sleep(1500);
emit({ step: "late-after", late });`,
    );
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const step = (name) => run.outcomes.find((entry) => entry.step === name);
    assert.equal(step("slow").slow.name, "RunFailedError", JSON.stringify(step("slow")));
    assert.match(step("slow").slow.message, /stray-setup/);
    assert.equal(step("slow").stops, 1, "the start that was abandoned was not stopped when it arrived");
    assert.equal(step("hung").hung.name, "RunFailedError", JSON.stringify(step("hung")));
    assert.match(step("hung").hung.message, /stray-hung/);
    assert.match(step("hung").hung.message, /did not finish within 300 ms/);
    assert.ok(step("hung").took < 10000, `took ${step("hung").took} ms`);
    assert.equal(step("late-returned").lateRun.name, "RunFailedError");
    assert.equal(step("late-after").late, 1, "a start that arrived after the run ended was not stopped");
    for (const name of ["slow", "hung"]) assert.deepEqual(step(name).counts, { unhandledRejection: 0, uncaughtException: 0, exit: 0, beforeExit: 0, SIGINT: 0, SIGTERM: 0, SIGHUP: 0 });
  });
});

describe("a server or Chrome that startServer or Chrome made late for a run that ended", () => {
  it("startOwnedServer does not spawn when its owner closed while a port was being picked", async () => {
    const dir = scratch();
    const pids = join(dir, "pids.json");
    const owner = { closed: false, register: () => () => {} };
    const pending = startOwnedServer(fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: pids }), owner);
    owner.closed = true;
    await assert.rejects(pending, ServerStartError);
    await sleep(500);
    assert.equal(existsSync(pids), false, "a server was spawned for an owner that had closed");
  });

  it("a custom start that returns after the session stopped waiting is stopped at once", async () => {
    let stops = 0;
    const session = openSession({ teardownTimeoutMs: 100 });
    try {
      const pending = startOwnedServer({ start: async () => { await sleep(400); return { url: "http://127.0.0.1:9/", stop: async () => { stops += 1; } }; } }, session);
      pending.catch(() => {});
      session.guard(pending).catch(() => {});
      await session.teardown();
      assert.equal(stops, 0);
      await until(() => stops === 1, "the late server to be stopped");
      await assert.rejects(pending, ServerStartError);
    } finally {
      await session.finish();
    }
  });
});

describe("a resource that will not stop", () => {
  for (const [kind, stop] of [
    ["rejects", `async () => { throw new Error("stop-rejected"); }`],
    ["throws before it returns a promise", `() => { throw new Error("stop-threw"); }`],
    ["never finishes", `() => new Promise(() => {})`],
  ]) {
    it(`a custom stop that ${kind} fails the run, the other server is still stopped, and the command does not hang`, async () => {
      const run = await runScript(
        scratch(),
        "stop.mjs",
        `const url = "http://127.0.0.1:9/";
let siblingStops = 0;
const t0 = Date.now();
const result = await outcome({
  servers: { bad: { start: async () => ({ url, stop: ${stop} }) }, good: { start: async () => ({ url, stop: async () => { siblingStops += 1; } }) } },
  targets: [{ name: "t", server: "good" }],
  teardownTimeoutMs: 400,
  checks: [${noop}] });
emit({ result, siblingStops, took: Date.now() - t0, counts: counts() });`,
      );
      assert.equal(run.code, 0, run.stdout + run.stderr);
      const [{ result, siblingStops, took, counts }] = run.outcomes;
      assert.equal(result.name, "RunFailedError", JSON.stringify(result));
      assert.match(result.message, kind === "never finishes" ? /did not finish within 400 ms/ : /stop-(rejected|threw)/);
      assert.equal(result.results.length, 1);
      assert.equal(result.results[0].ok, true);
      assert.equal(siblingStops, 1);
      assert.ok(took < 30000, `took ${took} ms`);
      assert.equal(counts.exit, 0);
    });
  }

  it("Chrome that does not close in time is killed by its own pid, and the failure is reported", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const pid = child.pid;
    const session = openSession({ teardownTimeoutMs: 300 });
    try {
      const server = { process: () => child, close: () => new Promise(() => {}) };
      session.register(chromeResource(server, () => ({ close: () => new Promise(() => {}) })));
      assert.equal(alive(pid), true);
      await session.teardown();
      await until(() => !alive(pid), "the stand-in Chrome to be killed by pid");
      assert.equal(session.failures.length, 1);
      assert.match(session.failures[0].message, /Chrome/);
      assert.match(session.failures[0].message, /did not finish within 300 ms/);
    } finally {
      await session.finish();
      killPids([pid]);
    }
  });
});

describe("what a run owns", () => {
  it("a server the caller started is used by two runs in a row and never stopped by them", async () => {
    const run = await runScript(
      scratch(),
      "reuse.mjs",
      `const handle = await startServer(fixture());
const options = { server: handle, checks: [{ name: "home", run: async ({ open }) => { const page = await open(); if ((await page.locator("h1").innerText()) !== "root") throw new Error("wrong page"); } }] };
const first = await outcome(options);
const second = await outcome(options);
const status = (await fetch(handle.url)).status;
const during = counts();
await handle.stop();
emit({ first, second, status, during, after: counts() });`,
    );
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const [{ first, second, status, during, after }] = run.outcomes;
    assert.deepEqual(first.results.map((r) => r.ok), [true], JSON.stringify(first));
    assert.deepEqual(second.results.map((r) => r.ok), [true], JSON.stringify(second));
    assert.equal(status, 200);
    assert.equal(during.exit, 1, "the handlers belong to the open server until it is stopped");
    assert.equal(after.exit, 0);
  });

  const parallel = (strayInB) => `let opened;
const isOpen = new Promise((resolve) => (opened = resolve));
let release;
const gate = new Promise((resolve) => (release = resolve));
const a = outcome({ server: fixture(), checks: [{ name: "slow", run: async ({ open }) => {
  const page = await open();
  opened();
  await gate;
  await page.reload();
  const text = await page.locator("h1").innerText();
  if (text !== "root") throw new Error("wrong page " + text);
} }] });
await isOpen;
const b = await outcome({ server: fixture(), checks: [{ name: "quick", run: async ({ open }) => { await open(); ${strayInB ? `setTimeout(() => { throw new Error("stray-in-b"); }, 5);` : ""} } }] });
release();
emit({ a: await a, b, counts: counts() });`;

  it("parallel runs do not close each other's Chrome or servers", async () => {
    const run = await runScript(scratch(), "parallel.mjs", parallel(false));
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const [{ a, b, counts }] = run.outcomes;
    assert.deepEqual(a.results?.map((r) => r.ok), [true], JSON.stringify(a));
    assert.deepEqual(b.results?.map((r) => r.ok), [true], JSON.stringify(b));
    assert.equal(counts.exit, 0);
  });

  it("a stray error raised by one parallel run fails that run only", async () => {
    const run = await runScript(scratch(), "parallel-stray.mjs", parallel(true));
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const [{ a, b }] = run.outcomes;
    assert.deepEqual(a.results?.map((r) => r.ok), [true], `the other run was blamed: ${JSON.stringify(a)}`);
    assert.equal(failed(b), true, JSON.stringify(b));
    assert.match(failureText(b), /stray-in-b/);
  });

  it("process handlers are removed after a run, a failing run, a setup failure and a standalone server", async () => {
    const run = await runScript(
      scratch(),
      "listeners.mjs",
      `const before = counts();
await outcome({ server: fixture(), checks: [{ name: "ok", run: async ({ open }) => { await open(); } }] });
const afterPass = counts();
await outcome({ server: fixture(), checks: [{ name: "bad", run: async () => { throw new Error("no"); } }] });
const afterFail = counts();
await outcome({ server: fixture({ FIXTURE_MODE: "exit" }), checks: [${noop}] });
const afterSetup = counts();
const handle = await startServer(fixture());
const during = counts();
await handle.stop();
emit({ before, afterPass, afterFail, afterSetup, during, afterServer: counts() });`,
    );
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const [{ before: base, afterPass, afterFail, afterSetup, during, afterServer }] = run.outcomes;
    assert.deepEqual(afterPass, base);
    assert.deepEqual(afterFail, base);
    assert.deepEqual(afterSetup, base);
    assert.deepEqual(afterServer, base);
    assert.equal(during.exit, 1);
    assert.equal(during.SIGINT, 1);
  });
});
