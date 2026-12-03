import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const fixturePath = join(pkgDir, "test", "fixtures", "server.mjs");
export const cliPath = join(pkgDir, "cli.mjs");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until `condition()` is true. `what` may be a function so the message can show the state at the time. */
export const until = async (condition, what, tries = 150) => {
  for (let i = 0; i < tries; i += 1) {
    if (condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
};

/** A server spec that runs the fixture on the port startServer picks. */
export const fixture = (env = {}, extraArgs = []) => ({
  command: process.execPath,
  args: [fixturePath, "--port", "{port}", "--host", "{host}", ...extraArgs],
  env,
  readyTimeoutMs: 15000,
});

/** True while the process runs. A zombie (ended, not yet reaped by its parent) is not running. */
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
  if (process.platform === "win32") return true;
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return state !== "" && !state.startsWith("Z");
};

/** Kill processes by the pids a test recorded. Never by name or pattern: other sessions share the machine. */
export const killPids = (pids) => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
};

export const readPids = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Lines of `ps` that carry `marker` (POSIX). Used to see whether Chrome, started with the marker, still runs. */
export const markerProcesses = (marker) =>
  spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(marker));

/**
 * Write a checks file for the CLI. `server` is a source expression, `body` the rest of the module.
 * The server runs the fixture; `env` is merged into its environment.
 */
export function writeChecks(dir, name, { env = {}, args = [], body, extra = "" }) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const server = { command: process.execPath, args: [fixturePath, "--port", "{port}", "--host", "{host}", ...args], env, readyTimeoutMs: 15000 };
  writeFileSync(
    file,
    `import { writeFileSync } from "node:fs";\nexport const server = ${JSON.stringify(server)};\n` +
      `export const screenshotsDir = ${JSON.stringify(join(dir, `shots-${name}`))};\n${extra}\n${body}\n`,
  );
  return file;
}

/** Run `node cli.mjs <file> ...` and collect its output. Resolves when it exits; `child` is for sending signals. */
export function runCli(file, { args = [], env = {}, cwd } = {}) {
  const child = spawn(process.execPath, [cliPath, file, ...args], { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const done = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal, get stdout() { return stdout; }, get stderr() { return stderr; } }));
  });
  return { child, done };
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
export const sh = (cmd, args, cwd, env = {}) =>
  spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32", env: { ...process.env, ...env } });

/** Pack this package and install the tarball into a clean app under `dir`. Returns the app folder and its bin. */
export function installPackage(dir) {
  const app = join(dir, "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-app", private: true, type: "module" }));
  const pack = sh(npm, ["pack", pkgDir, "--pack-destination", dir, "--silent"], dir);
  assert.equal(pack.status, 0, pack.stderr);
  const tarball = join(dir, pack.stdout.trim().split(/\r?\n/).pop());
  const install = sh(npm, ["install", tarball, "--no-audit", "--no-fund"], app);
  assert.equal(install.status, 0, install.stderr);
  return { app, bin: join(app, "node_modules", ".bin", "browser-checks") };
}
