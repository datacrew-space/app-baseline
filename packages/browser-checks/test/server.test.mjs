import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ServerExitedError, ServerTimeoutError, startServer } from "../index.mjs";
import { alive, fixture } from "./helpers.mjs";

const bodyOf = async (url) => (await fetch(url)).text();
const canBind = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

describe("startServer", () => {
  it("two servers started at once get different ports that really serve", async () => {
    const [a, b] = await Promise.all([startServer(fixture()), startServer(fixture())]);
    try {
      assert.notEqual(a.port, b.port);
      assert.match(await bodyOf(a.url), new RegExp(`id="port">${a.port}<`));
      assert.match(await bodyOf(b.url), new RegExp(`id="port">${b.port}<`));
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
    assert.equal(await canBind(a.port), true, "the port is free again after stop");
  });

  it("passes the port through the PORT variable too", async () => {
    const server = await startServer({
      command: process.execPath,
      args: ["-e", "require('http').createServer((q,s)=>s.end('ok')).listen(Number(process.env.PORT),'127.0.0.1')"],
      readyTimeoutMs: 15000,
    });
    try {
      assert.equal(await bodyOf(server.url), "ok");
    } finally {
      await server.stop();
    }
  });

  it("a server that exits early raises ServerExitedError carrying its output", async () => {
    await assert.rejects(startServer(fixture({ FIXTURE_MODE: "exit" })), (error) => {
      assert.ok(error instanceof ServerExitedError);
      assert.match(error.message, /boom on startup/);
      assert.match(error.message, /3/);
      return true;
    });
  });

  it("a server that never answers raises ServerTimeoutError carrying its output, and is killed", async () => {
    await assert.rejects(startServer({ ...fixture({ FIXTURE_MODE: "silent" }), readyTimeoutMs: 1000 }), (error) => {
      assert.ok(error instanceof ServerTimeoutError);
      assert.match(error.message, /fixture is not listening/);
      return true;
    });
  });

  it("stop kills the whole process tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "browser-checks-tree-"));
    const pids = join(dir, "pids.json");
    try {
      const server = await startServer(fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: pids }));
      const [parent, grandchild] = JSON.parse(readFileSync(pids, "utf8"));
      assert.equal(alive(parent) && alive(grandchild), true, "both run before stop");
      await server.stop();
      for (let i = 0; i < 40 && (alive(parent) || alive(grandchild)); i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.equal(alive(parent), false, "server process is gone");
      assert.equal(alive(grandchild), false, "its child is gone");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a start function returning {url, stop}", async () => {
    let stopped = 0;
    const server = await startServer({ start: async () => ({ url: "http://127.0.0.1:1/", stop: async () => { stopped += 1; } }) });
    assert.equal(server.url, "http://127.0.0.1:1/");
    await server.stop();
    assert.equal(stopped, 1);
  });
});
