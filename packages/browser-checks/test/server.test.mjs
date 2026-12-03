import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ServerExitedError, ServerTimeoutError, UsageError, canBind, freePort, startServer } from "../index.mjs";
import { alive, fixture, fixturePath, killPids, readPids, until } from "./helpers.mjs";

const bodyOf = async (url) => (await fetch(url)).text();
// canBind treats a missing family as free, so ask for IPv6 directly.
const ipv6 = await new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(false));
  probe.listen(0, "::1", () => probe.close(() => resolve(true)));
});

describe("startServer", () => {
  it("two servers started at once get different ports that really serve, and the ports are free after stop", async () => {
    const [a, b] = await Promise.all([startServer(fixture()), startServer(fixture())]);
    try {
      assert.notEqual(a.port, b.port);
      assert.match(await bodyOf(a.url), new RegExp(`id="port">${a.port}<`));
      assert.match(await bodyOf(b.url), new RegExp(`id="port">${b.port}<`));
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
    assert.equal(await canBind(a.port, "127.0.0.1"), true, "free again after stop");
  });

  it("passes the port as PORT and the PORT in the spec's env cannot override it", async () => {
    const server = await startServer({
      command: process.execPath,
      args: ["-e", "require('http').createServer((q,s)=>s.end('ok')).listen(Number(process.env.PORT),'127.0.0.1')"],
      env: { PORT: "1" },
      host: "127.0.0.1",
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

  it("a server that never answers raises ServerTimeoutError carrying its output", async () => {
    await assert.rejects(startServer({ ...fixture({ FIXTURE_MODE: "silent" }), readyTimeoutMs: 1000 }), (error) => {
      assert.ok(error instanceof ServerTimeoutError);
      assert.match(error.message, /fixture is not listening/);
      return true;
    });
  });

  it("stop kills the whole process tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "browser-checks-tree-"));
    const pidsFile = join(dir, "pids.json");
    let pids = [];
    try {
      const server = await startServer(fixture({ FIXTURE_MODE: "tree", FIXTURE_PIDS: pidsFile }));
      pids = readPids(pidsFile);
      assert.equal(pids.every(alive), true, "both run before stop");
      await server.stop();
      await until(() => !pids.some(alive), () => `the tree to end (alive: ${pids.filter(alive)})`, 100);
    } finally {
      killPids(pids);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stop can be called twice", async () => {
    const server = await startServer(fixture());
    await server.stop();
    await server.stop();
  });

  it("accepts a start function returning {url, stop}", async () => {
    let stopped = 0;
    const server = await startServer({ start: async () => ({ url: "http://127.0.0.1:1/", stop: async () => { stopped += 1; } }) });
    assert.equal(server.url, "http://127.0.0.1:1/");
    await server.stop();
    assert.equal(stopped, 1);
  });

  it("rejects a start function that does not return {url, stop}", async () => {
    await assert.rejects(startServer({ start: async () => ({}) }), UsageError);
  });

  it("leaves nothing running after stop: the process ends on its own, not after a stop timer", async () => {
    const script = `
      import { startServer } from ${JSON.stringify(new URL("../index.mjs", import.meta.url).href)};
      const server = await startServer({ command: process.execPath, args: [${JSON.stringify(fixturePath)}, "--port", "{port}"], readyTimeoutMs: 15000 });
      await server.stop();
      console.log("stopped");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    let stoppedAt;
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("stopped")) stoppedAt = Date.now();
    });
    const exitedAt = await new Promise((resolve) => child.once("exit", () => resolve(Date.now())));
    assert.ok(stoppedAt, "the script reached stop");
    assert.ok(exitedAt - stoppedAt < 3000, `the process lingered ${exitedAt - stoppedAt} ms after stop`);
  });
});

describe("readiness", () => {
  it("does not take a 5xx answer for ready", async () => {
    const started = Date.now();
    const server = await startServer(fixture({ FIXTURE_MODE: "boot500" }));
    try {
      assert.ok(Date.now() - started >= 1200, "waited for the 500s to stop");
      assert.equal((await fetch(server.url)).status, 200);
    } finally {
      await server.stop();
    }
  });

  it("a server that only ever answers 5xx times out", async () => {
    await assert.rejects(startServer({ ...fixture({ FIXTURE_MODE: "always500" }), readyTimeoutMs: 1500 }), ServerTimeoutError);
  });

  it("takes a 404 for ready: the front page need not exist", async () => {
    const server = await startServer({ ...fixture(), path: "/nothing-here" });
    await server.stop();
  });

  for (const [family, host, supported] of [["IPv4", "127.0.0.1", true], ["IPv6", "::1", ipv6]]) {
    it(`is ready when the app listens on ${family} only, with the default host`, { skip: supported ? false : "no IPv6 here" }, async () => {
      const server = await startServer({ command: process.execPath, args: [fixturePath, "--port", "{port}", "--host", host], readyTimeoutMs: 15000 });
      try {
        assert.match(server.url, /^http:\/\/localhost:\d+\/$/);
        assert.match(await bodyOf(server.url), /root/);
      } finally {
        await server.stop();
      }
    });
  }

  it("uses localhost by default, takes a host option, and substitutes {host}", async () => {
    const byDefault = await startServer(fixture());
    const explicit = await startServer({ ...fixture(), host: "127.0.0.1" });
    try {
      assert.match(byDefault.url, /^http:\/\/localhost:\d+\/$/);
      assert.match(explicit.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
      assert.match(await bodyOf(explicit.url), /root/);
    } finally {
      await Promise.all([byDefault.stop(), explicit.stop()]);
    }
  });

  it("puts an IPv6 literal host in brackets", { skip: ipv6 ? false : "no IPv6 here" }, async () => {
    const server = await startServer({ ...fixture(), host: "::1" });
    try {
      assert.match(server.url, /^http:\/\/\[::1\]:\d+\/$/);
      assert.match(await bodyOf(server.url), /root/);
    } finally {
      await server.stop();
    }
  });
});

describe("free port", () => {
  it("is free on IPv4 and on IPv6", async () => {
    for (let i = 0; i < 5; i += 1) {
      const port = await freePort("localhost");
      assert.equal(await canBind(port, "127.0.0.1"), true);
      if (ipv6) assert.equal(await canBind(port, "::1"), true);
    }
  });

  it("canBind is false for a port taken on either family, and localhost covers both", { skip: ipv6 ? false : "no IPv6 here" }, async () => {
    for (const host of ["127.0.0.1", "::1"]) {
      const holder = net.createServer();
      await new Promise((resolve) => holder.listen(0, host, resolve));
      const { port } = holder.address();
      try {
        assert.equal(await canBind(port, host), false);
        assert.equal(await canBind(port, "localhost"), false, `localhost sees the port taken on ${host}`);
      } finally {
        await new Promise((resolve) => holder.close(resolve));
      }
    }
  });
});

describe("arguments", () => {
  const awkward = "a b & c ; $HOME | x > y 'q' (z) *";
  for (const shell of [undefined, true]) {
    it(`reach the app intact, with spaces and shell metacharacters (shell: ${shell})`, async () => {
      const server = await startServer({ ...fixture({}, ["--label", awkward]), ...(shell ? { shell } : {}) });
      try {
        assert.ok((await bodyOf(`${server.url}label`)).includes(`<h1>${awkward}</h1>`));
      } finally {
        await server.stop();
      }
    });
  }

  it("a Windows .cmd shim is refused for an argument that cmd.exe cannot carry", { skip: process.platform === "win32" ? false : "Windows only" }, async () => {
    await assert.rejects(startServer({ command: "npm", args: ["run", "x", "--", "50%"] }), UsageError);
  });
});
