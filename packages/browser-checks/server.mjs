// Start the app's own dev server on a free port and wait until it answers.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { ServerExitedError, ServerStartError, ServerTimeoutError, UsageError } from "./errors.mjs";
import { looseOwner } from "./lifecycle.mjs";
import { killTreeSync, signalGroup } from "./process-tree.mjs";

const IS_WINDOWS = process.platform === "win32";
const DEFAULT_HOST = "localhost";
const TAIL_BYTES = 4000;
const POLL_MS = 100;
const REQUEST_TIMEOUT_MS = 1000;
const TERM_GRACE_MS = 2000;
const KILL_WAIT_MS = 5000;
const PORT_ATTEMPTS = 20;

/**
 * @typedef {object} ServerHandle
 * @property {string} url  Where the app answers (origin plus `path`).
 * @property {number} [port]
 * @property {() => Promise<void>} stop  Ends the server and everything it started. Safe to call twice.
 *
 * @typedef {object} ServerOptions
 * @property {() => Promise<ServerHandle>} [start]  Start the server yourself and return `{ url, stop }`. Overrides `command`.
 * @property {string} [command]  The app's own command.
 * @property {string[]} [args]  Arguments; `{port}` and `{host}` are replaced by the port picked and the host.
 * @property {string} [cwd]
 * @property {Record<string, string>} [env]  Added to process.env. PORT is always the port picked.
 * @property {string} [host]  Host in the URL and in `{host}`. Default "localhost". The free port is checked on IPv4 and IPv6.
 * @property {string} [path]  Path of the app's front page on the server. Default "/".
 * @property {number} [readyTimeoutMs]  How long to wait for the URL to answer below 500. Default 30000.
 * @property {boolean} [shell]  Run through the platform shell, with every argument quoted. Default false, except that a
 *   Windows .cmd or .bat command (npm, npx, pnpm, yarn) always goes through cmd.exe, which cannot carry `"` or `%` in an argument.
 */

/** Can `host:port` be listened on? A family the machine does not have counts as free. */
export function canBind(port, host = DEFAULT_HOST) {
  const hosts = host === DEFAULT_HOST ? ["127.0.0.1", "::1"] : [host];
  return Promise.all(
    hosts.map(
      (one) =>
        new Promise((resolve, reject) => {
          const probe = net.createServer();
          probe.once("error", (error) => {
            if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
            else if (error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT") resolve(true);
            else reject(error);
          });
          probe.listen(port, one, () => probe.close(() => resolve(true)));
        }),
    ),
  ).then((all) => all.every(Boolean));
}

/** Ask the OS for a port, and keep it only if it is free on every family `host` can resolve to. */
export async function freePort(host = DEFAULT_HOST) {
  const first = host === DEFAULT_HOST ? "127.0.0.1" : host;
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt += 1) {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(0, first, () => {
        const { port: picked } = probe.address();
        probe.close((error) => (error ? reject(error) : resolve(picked)));
      });
    });
    if (await canBind(port, host)) return port;
  }
  throw new ServerStartError(`no port that is free on ${host} after ${PORT_ATTEMPTS} tries`);
}

const quotePosix = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
function quoteCmd(text) {
  if (/["%\r\n]/.test(text)) throw new UsageError(`cmd.exe cannot carry ${JSON.stringify(text)} in an argument (it has a ", a % or a line break); pass it another way`);
  return `"${text.replace(/(\\+)$/, "$1$1")}"`;
}

function resolveOnWindows(command) {
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const hasExtension = extensions.some((extension) => command.toLowerCase().endsWith(extension.toLowerCase()));
  const directories = /[\\/]/.test(command) ? [""] : (process.env.Path ?? process.env.PATH ?? "").split(";").filter(Boolean);
  const names = hasExtension ? [command] : extensions.map((extension) => command + extension);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = directory ? join(directory, name) : name;
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/** What to hand to spawn: the command and arguments as they are, or one quoted line for the shell. */
function spawnPlan(command, args, shell) {
  const resolved = IS_WINDOWS ? resolveOnWindows(command) : undefined;
  const needsShell = shell || /\.(cmd|bat)$/i.test(resolved ?? "");
  if (!needsShell) return { file: command, args, shell: false };
  const quote = IS_WINDOWS ? quoteCmd : quotePosix;
  // The full path, so a .cmd shim finds its own folder however it is quoted.
  return { file: [resolved ?? command, ...args].map(quote).join(" "), args: [], shell: true };
}

function waitFor(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function statusOf(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: "manual" });
    await response.body?.cancel();
    return response.status;
  } catch {
    // Not up yet: connection refused, reset, or a request that timed out.
    return undefined;
  }
}

/**
 * Start a server and wait for it. Resolves `{ url, port, stop }`. The server belongs to the caller: only `stop()`, a
 * signal or the process exiting ends it, and runChecks never stops it. The process is registered the moment it is
 * spawned, so a signal during startup stops it too.
 * @param {ServerOptions} options
 * @returns {Promise<ServerHandle>}
 */
export function startServer(options = {}) {
  return startOwnedServer(options, looseOwner);
}

/**
 * Start a server for `owner` (a runChecks session, or the caller). When the owner closes while this is still starting,
 * whatever comes out is stopped at once and this rejects with ServerStartError.
 * @param {ServerOptions} options
 * @param {import("./lifecycle.mjs").Owner} owner
 * @returns {Promise<ServerHandle>}
 */
export async function startOwnedServer(options, owner) {
  const { start, command, args = [], cwd, env = {}, host = DEFAULT_HOST, path = "/", readyTimeoutMs = 30000, shell = false } = options;
  if (start !== undefined) {
    if (typeof start !== "function") throw new UsageError("server.start must be a function returning { url, stop }");
    const handle = await start();
    if (typeof handle?.url !== "string" || typeof handle?.stop !== "function") {
      throw new UsageError("server.start must resolve to { url, stop }");
    }
    let stopped;
    let release = () => {};
    const stopOnce = () => {
      stopped ??= (async () => {
        try {
          await handle.stop();
        } finally {
          release();
        }
      })();
      return stopped;
    };
    release = owner.register({ name: `server at ${handle.url}`, stop: stopOnce, killSync: () => {} });
    if (owner.closed) throw new ServerStartError(`the run ended while the server at ${handle.url} was starting; it was stopped`);
    return { ...handle, stop: stopOnce };
  }
  if (typeof command !== "string" || command === "") throw new UsageError("a server needs a `command` or a `start` function");

  const port = await freePort(host);
  if (owner.closed) throw new ServerStartError(`the run ended while a port was being picked for \`${command}\`; it was not started`);
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}${path}`;
  const plan = spawnPlan(command, args.map((arg) => arg.replaceAll("{port}", String(port)).replaceAll("{host}", host)), shell);
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk).slice(-TAIL_BYTES);
  };
  const child = spawn(plan.file, plan.args, {
    cwd,
    env: { ...process.env, ...env, PORT: String(port) },
    shell: plan.shell,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !IS_WINDOWS,
    windowsHide: true,
  });
  child.stdout.setEncoding("utf8").on("data", collect);
  child.stderr.setEncoding("utf8").on("data", collect);

  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => resolve({ error }));
  });
  let ended;
  exited.then((result) => {
    ended = result;
  });

  let stopping;
  const stop = () => {
    stopping ??= (async () => {
      if (IS_WINDOWS) {
        killTreeSync(child.pid);
        await waitFor(exited, KILL_WAIT_MS);
      } else {
        // Ask the group to stop, give it a moment, then kill whatever is left, also after the leader has gone.
        signalGroup(child.pid, "SIGTERM");
        await waitFor(exited, TERM_GRACE_MS);
        signalGroup(child.pid, "SIGKILL");
        await waitFor(exited, KILL_WAIT_MS);
      }
      release();
    })();
    return stopping;
  };
  // Registered at spawn time, before anything is awaited, so a signal during startup finds it.
  const release = owner.register({ name: `server \`${command}\` at ${url}`, stop, killSync: () => killTreeSync(child.pid) });

  const describeOutput = () => (output.trim() ? `\n--- server output (tail) ---\n${output.trim()}` : "\n(the server printed nothing)");
  const exitedError = () => {
    const how = ended.error ? `could not be started: ${ended.error.message}` : `exited with ${ended.code ?? ended.signal} before it was ready`;
    return new ServerExitedError(`server \`${command}\` ${how} (waiting for ${url})${describeOutput()}`, ended.error ? { cause: ended.error } : undefined);
  };

  const deadline = Date.now() + readyTimeoutMs;
  while (true) {
    if (owner.closed && !ended) {
      await stop();
      throw new ServerStartError(`the run ended while \`${command}\` was starting; it was stopped`);
    }
    if (ended) {
      await stop();
      throw exitedError();
    }
    const status = await statusOf(url);
    if (status !== undefined && status < 500) {
      if (ended || child.exitCode !== null || child.signalCode !== null) {
        // Something answers, but not the process that was started: another program owns that port.
        await stop();
        ended ??= { code: child.exitCode, signal: child.signalCode };
        throw exitedError();
      }
      break;
    }
    if (Date.now() >= deadline) {
      await stop();
      throw new ServerTimeoutError(`server \`${command}\` did not answer below 500 at ${url} within ${readyTimeoutMs} ms${status === undefined ? "" : ` (last status ${status})`}${describeOutput()}`);
    }
    await Promise.race([sleep(POLL_MS), exited]);
  }
  return { url, port, stop };
}
