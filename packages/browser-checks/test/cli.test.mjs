// The command: exit codes, --only, and a packed install run through node_modules/.bin.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fixturePath, pkgDir } from "./helpers.mjs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const root = mkdtempSync(join(tmpdir(), "browser-checks-cli-"));
const app = join(root, "app");
after(() => rmSync(root, { recursive: true, force: true }));

const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
const checksFile = (name, body) => {
  const path = join(app, name);
  writeFileSync(
    path,
    `export const server = { command: process.execPath, args: [${JSON.stringify(fixturePath)}, "--port", "{port}"], readyTimeoutMs: 15000 };\n` +
      `export const screenshotsDir = "shots-${name}";\n${body}`,
  );
  return path;
};

before(() => {
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-app", private: true, type: "module" }));
  const pack = sh(npm, ["pack", pkgDir, "--pack-destination", root, "--silent"], root);
  assert.equal(pack.status, 0, pack.stderr);
  const tarball = join(root, pack.stdout.trim().split(/\r?\n/).pop());
  const install = sh(npm, ["install", tarball, "--no-audit", "--no-fund"], app);
  assert.equal(install.status, 0, install.stderr);
});

const bin = () => join(app, "node_modules", ".bin", "browser-checks");

describe("browser-checks, installed from a packed tarball and run through .bin", () => {
  it("exits 0 when every check passes and writes screenshots", () => {
    const file = checksFile("pass.mjs", `export const checks = [{ name: "home", run: async ({ open, shot }) => { await open(); await shot("home"); } }];`);
    const result = sh(bin(), [file], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS {2}home/);
    assert.equal(existsSync(join(app, "shots-pass.mjs")), true);
  });

  it("exits 1 when a check fails, and later checks still run", () => {
    const file = checksFile("fail.mjs", `export const checks = [
      { name: "bad", run: async () => { throw new Error("nope"); } },
      { name: "good", run: async ({ open }) => { await open(); } }];`);
    const result = sh(bin(), [file], app);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /FAIL {2}bad/);
    assert.match(result.stdout, /PASS {2}good/);
  });

  it("--only runs one check", () => {
    const file = checksFile("only.mjs", `export const checks = [
      { name: "bad", run: async () => { throw new Error("nope"); } },
      { name: "good", run: async ({ open }) => { await open(); } }];`);
    const result = sh(bin(), [file, "--only", "good"], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /bad/);
  });

  it("exits 2 for no arguments, a missing file, duplicate names, an unmatched --only and a server that exits", () => {
    assert.equal(sh(bin(), [], app).status, 2);
    assert.equal(sh(bin(), [join(app, "missing.mjs")], app).status, 2);
    const dup = checksFile("dup.mjs", `export const checks = [{ name: "a", run: async () => {} }, { name: "a", run: async () => {} }];`);
    assert.equal(sh(bin(), [dup], app).status, 2);
    const ok = checksFile("ok.mjs", `export const checks = [{ name: "a", run: async () => {} }];`);
    assert.equal(sh(bin(), [ok, "--only", "zzz"], app).status, 2);
    const early = join(app, "early.mjs");
    writeFileSync(early, `export const server = { command: process.execPath, args: [${JSON.stringify(fixturePath)}], env: { FIXTURE_MODE: "exit" } };\nexport const checks = [{ name: "a", run: async () => {} }];`);
    const result = sh(bin(), [early], app);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /boom on startup/);
  });

  it("runs when started through a symlink to cli.mjs", (t) => {
    const link = join(root, "cli-link.mjs");
    try {
      symlinkSync(join(pkgDir, "cli.mjs"), link, "file");
    } catch (error) {
      if (error.code === "EPERM" && process.platform === "win32") return t.skip("symlinks need developer mode on Windows");
      throw error;
    }
    const result = spawnSync(process.execPath, [link], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage/);
  });
});
