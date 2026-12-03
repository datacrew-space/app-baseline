// Behaviour that depends on POSIX process groups or on how npm links bins. Skipped on Windows, where the same
// ground is covered by taskkill (server.test.mjs) and the .cmd shim (cli.test.mjs). Signals: lifecycle.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ServerExitedError, startServer } from "../index.mjs";
import { alive, fixture, installPackage, killPids, readPids, until } from "./helpers.mjs";

const skip = process.platform === "win32" ? "POSIX process groups do not exist on Windows" : false;
const root = mkdtempSync(join(tmpdir(), "browser-checks-posix-"));
after(() => rmSync(root, { recursive: true, force: true }));
const gone = (pids) => until(() => !pids.some(alive), () => `processes to end (alive: ${pids.filter(alive)})`);

describe("process group", { skip }, () => {
  it("stop kills a server that ignores SIGTERM, and a grandchild in its group", async () => {
    const pidsFile = join(root, "ignore.json");
    const server = await startServer(fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: pidsFile, FIXTURE_IGNORE_SIGTERM: "1" }));
    const pids = readPids(pidsFile);
    try {
      await server.stop();
      await gone(pids);
    } finally {
      killPids(pids);
    }
  });

  it("a leader that exits before answering raises ServerExitedError and its group is still killed", async () => {
    const pidsFile = join(root, "orphan.json");
    let pids = [];
    try {
      await assert.rejects(startServer(fixture({ FIXTURE_MODE: "orphan", FIXTURE_PIDS: pidsFile })), ServerExitedError);
      pids = readPids(pidsFile);
      await gone(pids);
    } finally {
      killPids(pids);
    }
  });

  it("stop after the leader exited still kills what remains of its group", async () => {
    const pidsFile = join(root, "later.json");
    const server = await startServer(fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: pidsFile }));
    const [leader, grandchild] = readPids(pidsFile);
    try {
      await fetch(`${server.url}die`);
      await until(() => !alive(leader), "the leader to exit");
      assert.equal(alive(grandchild), true, "the grandchild outlives its leader");
      await server.stop();
      await gone([grandchild]);
    } finally {
      killPids([leader, grandchild]);
    }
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
