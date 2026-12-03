import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const fixturePath = join(pkgDir, "test", "fixtures", "server.mjs");

/** A server spec that runs the fixture on the port startServer picks. */
export const fixture = (env = {}) => ({
  command: process.execPath,
  args: [fixturePath, "--port", "{port}"],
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

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
export const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });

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
