// Start the app's own dev server on a free port and wait until it answers.
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { ServerExitedError, ServerTimeoutError, UsageError } from "./errors.mjs";

// On Windows npm, npx, pnpm and yarn are .cmd shims, which only a shell can start.
const NEEDS_SHELL = process.platform === "win32" ? /^(npm|npx|pnpm|yarn)$/i : /^$/;
const HOST = "127.0.0.1";
const TAIL_BYTES = 4000;
const POLL_MS = 100;
const REQUEST_TIMEOUT_MS = 1000;
const KILL_GRACE_MS = 5000;

/**
 * @typedef {object} ServerHandle
 * @property {string} url  Where the app answers (origin plus `path`).
 * @property {number} [port]
 * @property {() => Promise<void>} stop  Ends the server and everything it started. Safe to call twice.
 *
 * @typedef {object} ServerOptions
 * @property {() => Promise<ServerHandle>} [start]  Start the server yourself and return `{ url, stop }`. Overrides `command`.
 * @property {string} [command]  The app's own command. Run without a shell unless `shell` is set.
 * @property {string[]} [args]  Arguments; `{port}` is replaced by the port picked.
 * @property {string} [cwd]
 * @property {Record<string, string>} [env]  Added to process.env. PORT is set to the port picked.
 * @property {string} [path]  Path of the app's front page on the server. Default "/".
 * @property {number} [readyTimeoutMs]  How long to wait for the URL to answer. Default 30000.
 * @property {boolean} [shell]  Run through a shell. Default: true on Windows for npm, npx, pnpm and yarn, else false.
 */

/** Ask the OS for a free port on 127.0.0.1. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** Kill a process and everything it started. */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    // taskkill /T walks the tree; the child may already be gone, which is fine.
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return true;
  } catch {
    // Not up yet: connection refused, reset, or a request that timed out.
    return false;
  }
}

/**
 * Start a server and wait for it. Resolves `{ url, port, stop }`.
 * @param {ServerOptions} options
 * @returns {Promise<ServerHandle>}
 */
export async function startServer(options = {}) {
  const { start, command, args = [], cwd, env = {}, path = "/", readyTimeoutMs = 30000, shell = NEEDS_SHELL.test(options.command ?? "") } = options;
  if (start !== undefined) {
    if (typeof start !== "function") throw new UsageError("server.start must be a function returning { url, stop }");
    const handle = await start();
    if (typeof handle?.url !== "string" || typeof handle?.stop !== "function") {
      throw new UsageError("server.start must resolve to { url, stop }");
    }
    return handle;
  }
  if (typeof command !== "string" || command === "") throw new UsageError("a server needs a `command` or a `start` function");

  const port = await freePort();
  const url = `http://${HOST}:${port}${path}`;
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk).slice(-TAIL_BYTES);
  };
  const child = spawn(command, args.map((arg) => arg.replaceAll("{port}", String(port))), {
    cwd,
    env: { ...process.env, ...env, PORT: String(port) },
    shell,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  child.stdout.setEncoding("utf8").on("data", collect);
  child.stderr.setEncoding("utf8").on("data", collect);

  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => resolve({ error }));
  });
  let stopping;
  const stop = () => {
    stopping ??= (async () => {
      killTree(child);
      await Promise.race([exited, sleep(KILL_GRACE_MS)]);
    })();
    return stopping;
  };
  const describeOutput = () => (output.trim() ? `\n--- server output (tail) ---\n${output.trim()}` : "\n(the server printed nothing)");

  const deadline = Date.now() + readyTimeoutMs;
  let ended;
  exited.then((result) => {
    ended = result;
  });
  while (true) {
    if (ended) {
      await stop();
      const how = ended.error ? `could not be started: ${ended.error.message}` : `exited with ${ended.code ?? ended.signal} before answering`;
      throw new ServerExitedError(`server \`${command}\` ${how} at ${url}${describeOutput()}`, ended.error ? { cause: ended.error } : undefined);
    }
    if (await answers(url)) break;
    if (Date.now() >= deadline) {
      await stop();
      throw new ServerTimeoutError(`server \`${command}\` did not answer at ${url} within ${readyTimeoutMs} ms${describeOutput()}`);
    }
    await Promise.race([sleep(POLL_MS), exited]);
  }
  return { url, port, stop };
}
