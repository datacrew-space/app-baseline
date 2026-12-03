// Behaviour that depends on POSIX signals and process groups, or on how npm links bins. Skipped on Windows,
// where the same ground is covered by taskkill (server.test.mjs) and the .cmd shim (cli.test.mjs).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { startServer } from "../index.mjs";
import { alive, fixturePath, installPackage, pkgDir } from "./helpers.mjs";

const skip = process.platform === "win32" ? "POSIX signals and process groups do not exist on Windows" : false;
const root = mkdtempSync(join(tmpdir(), "browser-checks-posix-"));
after(() => rmSync(root, { recursive: true, force: true }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition, what) => {
  for (let i = 0; i < 150; i += 1) {
    if (condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
};
const markerProcesses = (marker) =>
  spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(marker));

describe("SIGINT", { skip }, () => {
  it("closes Chrome and the server's whole process tree and exits 130", async () => {
    const marker = `marker-${process.pid}-${Date.now()}`;
    const pids = join(root, "pids.json");
    const ready = join(root, "ready");
    const child = spawn(process.execPath, [join(pkgDir, "test", "fixtures", "sigint-driver.mjs")], {
      env: { ...process.env, FIXTURE_PIDS: pids, READY: ready, MARKER: marker, SHOTS: join(root, "shots") },
      stdio: "inherit",
    });
    const exit = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    await until(() => existsSync(ready), "the check to open its page");
    const [server, grandchild] = JSON.parse(readFileSync(pids, "utf8"));
    assert.ok(markerProcesses(marker).length > 0, "Chrome is running before the signal");
    assert.equal(alive(server) && alive(grandchild), true);

    child.kill("SIGINT");
    assert.deepEqual(await exit, { code: 130, signal: null });
    await until(() => !alive(server) && !alive(grandchild), () => `the server tree to end (server alive: ${alive(server)}, grandchild alive: ${alive(grandchild)})`);
    await until(() => markerProcesses(marker).length === 0, "Chrome to end");
  });
});

describe("process group", { skip }, () => {
  it("stop kills a server that ignores SIGTERM, and a grandchild in its group", async () => {
    mkdirSync(join(root, "group"));
    const pids = join(root, "group", "pids.json");
    const server = await startServer({
      command: process.execPath,
      args: [fixturePath, "--port", "{port}"],
      env: { FIXTURE_MODE: "tree", FIXTURE_PIDS: pids, FIXTURE_IGNORE_SIGTERM: "1" },
      readyTimeoutMs: 15000,
    });
    const [parent, grandchild] = JSON.parse(readFileSync(pids, "utf8"));
    await server.stop();
    await until(() => !alive(parent) && !alive(grandchild), "the group to end");
  });
});

describe("npm .bin link", { skip }, () => {
  it("is a real symlink and runs", () => {
    const { bin } = installPackage(join(root, "install"));
    assert.equal(lstatSync(bin).isSymbolicLink(), true);
    const result = spawnSync(bin, ["--help"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage/);
  });
});
