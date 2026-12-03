// Who stops the server and Chrome, whichever way the process ends. Each test runs the real command in a child
// process and looks at what is left, by the pids the fixture server recorded.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { alive, killPids, markerProcesses, readPids, runCli, until, writeChecks } from "./helpers.mjs";

const root = mkdtempSync(join(tmpdir(), "browser-checks-life-"));
after(() => rmSync(root, { recursive: true, force: true }));
const posix = process.platform === "win32" ? "POSIX signals do not exist on Windows" : false;
let counter = 0;
const scratch = () => join(root, `case-${(counter += 1)}`);

/** Start the CLI on a check that opens a page and hangs; resolves once the page is open. */
async function hanging(dir, serverMode = "tree") {
  const marker = `marker-${process.pid}-${counter}-${Date.now()}`;
  const pids = join(dir, "pids.json");
  const ready = join(dir, "ready");
  const file = writeChecks(dir, "hang.mjs", {
    env: { FIXTURE_MODE: serverMode, FIXTURE_PIDS: pids },
    extra: `export const launchArgs = [${JSON.stringify(`--browser-checks-marker=${marker}`)}];`,
    body: `export const checks = [{ name: "waits", timeoutMs: 600000, run: async ({ open }) => { await open(); writeFileSync(${JSON.stringify(ready)}, "x"); await new Promise(() => {}); } }];`,
  });
  const run = runCli(file);
  await until(() => existsSync(ready), "the check to open its page");
  return { ...run, pids: readPids(pids), marker };
}

describe("signals while a check runs", { skip: posix }, () => {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    it(`${signal} closes Chrome and the server's process tree and exits ${code}`, async () => {
      const run = await hanging(scratch());
      try {
        assert.ok(markerProcesses(run.marker).length > 0, "Chrome runs before the signal");
        assert.ok(run.pids.every(alive), "the server tree runs before the signal");
        run.child.kill(signal);
        const result = await run.done;
        assert.equal(result.code, code, result.stderr);
        await until(() => !run.pids.some(alive), () => `the server tree to end (alive: ${run.pids.filter(alive)})`);
        await until(() => markerProcesses(run.marker).length === 0, "Chrome to end");
      } finally {
        killPids(run.pids);
      }
    });
  }
});

describe("signals while the server is starting", { skip: posix }, () => {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    it(`${signal} stops the server that has not answered yet and exits ${code}`, async () => {
      const dir = scratch();
      const pids = join(dir, "pids.json");
      const file = writeChecks(dir, "slow.mjs", {
        env: { FIXTURE_MODE: "tree-silent", FIXTURE_PIDS: pids },
        body: `export const checks = [{ name: "never", run: async () => {} }];`,
      });
      const run = runCli(file);
      let recorded = [];
      try {
        await until(() => existsSync(pids), "the server to start");
        recorded = readPids(pids);
        run.child.kill(signal);
        const result = await run.done;
        assert.equal(result.code, code, result.stderr);
        await until(() => !recorded.some(alive), () => `the server tree to end (alive: ${recorded.filter(alive)})`);
      } finally {
        killPids(recorded);
      }
    });
  }
});

describe("a check that ends the process or leaks an error", () => {
  it("process.exit(0) in a check does not exit 0, and the server and Chrome are gone", async () => {
    const dir = scratch();
    const pids = join(dir, "pids.json");
    const file = writeChecks(dir, "exit.mjs", {
      env: { FIXTURE_MODE: "tree", FIXTURE_PIDS: pids },
      body: `export const checks = [{ name: "quits", run: async ({ open }) => { await open(); process.exit(0); } }];`,
    });
    const run = runCli(file);
    const result = await run.done;
    const recorded = readPids(pids);
    try {
      assert.notEqual(result.code, 0, result.stdout + result.stderr);
      assert.match(result.stderr, /process\.exit\(0\)/);
      assert.match(result.stderr, /quits/);
      await until(() => !recorded.some(alive), () => `the server tree to end (alive: ${recorded.filter(alive)})`);
    } finally {
      killPids(recorded);
    }
  });

  for (const [kind, trigger] of [
    ["an unhandled rejection", `Promise.reject(new Error("stray boom"));`],
    ["an uncaught exception", `setTimeout(() => { throw new Error("stray boom"); }, 20);`],
  ]) {
    it(`${kind} fails the running check by name, and later checks still run`, async () => {
      const dir = scratch();
      const file = writeChecks(dir, "stray.mjs", {
        body: `export const checks = [
          { name: "leaky", run: async ({ open }) => { await open(); ${trigger} await new Promise((r) => setTimeout(r, 500)); } },
          { name: "after", run: async ({ open }) => { await open(); } }];`,
      });
      const result = await runCli(file).done;
      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /FAIL {2}leaky[\s\S]*stray boom/);
      assert.match(result.stdout, /PASS {2}after/);
    });
  }
});

describe("a command that ends the process or leaks an error outside a check", () => {
  const exits = (dir, name, body) => runCli(writeChecks(dir, name, { body })).done;

  it("process.exit(0) at the top of the checks file exits non-zero with a message", async () => {
    const result = await exits(scratch(), "top-exit.mjs", `process.exit(0);
export const checks = [{ name: "a", run: async () => {} }];`);
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /process\.exit\(0\)/);
    assert.match(result.stderr, /checks file/);
  });

  for (const delay of [20, 600]) {
    it(`process.exit(0) from a timer ${delay} ms after the last check returned exits 1`, async () => {
      const result = await exits(scratch(), `timer-exit-${delay}.mjs`, `export const checks = [{ name: "last", run: async ({ open }) => { await open(); setTimeout(() => process.exit(0), ${delay}); } }];`);
      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /process\.exit\(0\)/);
    });
  }

  for (const delay of [40, 100, 600]) {
    it(`a timer that throws ${delay} ms after the last check returned exits 1 and prints the error`, async () => {
      const result = await exits(scratch(), `late-${delay}.mjs`, `export const checks = [{ name: "last", run: async ({ open }) => { await open(); setTimeout(() => { throw new Error("late-stray"); }, ${delay}); } }];`);
      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /late-stray/);
    });
  }

  it("a stray error that belongs to no check fails the run with the results printed and the error on stderr", async () => {
    const result = await exits(scratch(), "outside.mjs", `export const checks = [{ name: "last", run: async ({ open }) => { await open(); setTimeout(() => { throw new Error("late-stray"); }, 100); } }];`);
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /\d+ passed, \d+ failed/);
    assert.match(result.stderr, /late-stray/);
  });

  it("an unhandled rejection while the checks file loads exits 1", async () => {
    const result = await exits(scratch(), "load-stray.mjs", `Promise.reject(new Error("load-stray"));
export const checks = [{ name: "a", run: async () => {} }];`);
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /load-stray/);
  });

  it("a server whose stop fails makes the command exit 1 with the error printed", async () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "stop-fails.mjs");
    writeFileSync(file, `export const server = { start: async () => ({ url: "http://127.0.0.1:9/", stop: async () => { throw new Error("stop boom"); } }) };
export const checks = [{ name: "a", run: async () => {} }];
`);
    const result = await runCli(file).done;
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /stop boom/);
  });
});
