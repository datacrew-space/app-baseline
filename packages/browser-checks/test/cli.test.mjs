// The command: exit codes, --only, and a packed install run through node_modules/.bin.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fixturePath, installPackage, pkgDir, sh } from "./helpers.mjs";

const root = mkdtempSync(join(tmpdir(), "browser-checks-cli-"));
after(() => rmSync(root, { recursive: true, force: true }));
let app;
let bin;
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
  ({ app, bin } = installPackage(root));
});

describe("browser-checks, installed from a packed tarball and run through .bin", () => {
  it("exits 0 when every check passes and writes screenshots", () => {
    const file = checksFile("pass.mjs", `export const checks = [{ name: "home", run: async ({ open, shot }) => { await open(); await shot("home"); } }];`);
    const result = sh(bin, [file], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS {2}home/);
    assert.equal(existsSync(join(app, "shots-pass.mjs")), true);
  });

  it("exits 1 when a check fails, and later checks still run", () => {
    const file = checksFile("fail.mjs", `export const checks = [
      { name: "bad", run: async () => { throw new Error("nope"); } },
      { name: "good", run: async ({ open }) => { await open(); } }];`);
    const result = sh(bin, [file], app);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /FAIL {2}bad/);
    assert.match(result.stdout, /PASS {2}good/);
  });

  it("--only runs one check", () => {
    const file = checksFile("only.mjs", `export const checks = [
      { name: "bad", run: async () => { throw new Error("nope"); } },
      { name: "good", run: async ({ open }) => { await open(); } }];`);
    const result = sh(bin, [file, "--only", "good"], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /bad/);
  });

  it("exits 2 for no arguments, a missing file, duplicate names, an unmatched --only and a server that exits", () => {
    assert.equal(sh(bin, [], app).status, 2);
    assert.equal(sh(bin, [join(app, "missing.mjs")], app).status, 2);
    const dup = checksFile("dup.mjs", `export const checks = [{ name: "a", run: async () => {} }, { name: "a", run: async () => {} }];`);
    assert.equal(sh(bin, [dup], app).status, 2);
    const ok = checksFile("ok.mjs", `export const checks = [{ name: "a", run: async () => {} }];`);
    assert.equal(sh(bin, [ok, "--only", "zzz"], app).status, 2);
    const early = join(app, "early.mjs");
    writeFileSync(early, `export const server = { command: process.execPath, args: [${JSON.stringify(fixturePath)}], env: { FIXTURE_MODE: "exit" } };\nexport const checks = [{ name: "a", run: async () => {} }];`);
    const result = sh(bin, [early], app);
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

  it("resolves a relative server cwd against the checks file's folder, not the process cwd", () => {
    mkdirSync(join(app, "sub", "srv"), { recursive: true });
    copyFileSync(fixturePath, join(app, "sub", "srv", "app.mjs"));
    const file = join(app, "sub", "cwd.mjs");
    writeFileSync(file, `export const server = { command: process.execPath, args: ["app.mjs", "--port", "{port}"], cwd: "./srv", readyTimeoutMs: 15000 };
export const screenshotsDir = "shots-cwd";
export const checks = [{ name: "home", run: async ({ open }) => { await open(); } }];`);
    const result = sh(bin, [file], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS {2}home/);
  });

  it("runs an app whose command is npm, with no shell option, and stops it", () => {
    const dir = join(app, "npm-app");
    mkdirSync(dir, { recursive: true });
    copyFileSync(fixturePath, join(dir, "app.mjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "npm-app", private: true, scripts: { serve: "node app.mjs" } }));
    const file = join(app, "npm.mjs");
    writeFileSync(file, `export const server = { command: "npm", args: ["run", "serve", "--silent", "--", "--port", "{port}", "--label", "two words & more"], cwd: "./npm-app", readyTimeoutMs: 30000 };
export const screenshotsDir = "shots-npm";
export const checks = [{ name: "home", run: async ({ open, shot }) => { const page = await open("label"); if ((await page.locator("h1").innerText()) !== "two words & more") throw new Error("the argument arrived as " + (await page.locator("h1").innerText())); await shot("home", page); } }];`);
    const result = sh(bin, [file], app);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS {2}home/);
  });

  it("exits 2 with a clear message for a CHROME_PATH that is not a browser", () => {
    const file = checksFile("chrome.mjs", `export const checks = [{ name: "a", run: async () => {} }];`);
    const result = spawnSync(bin, [file], { cwd: app, encoding: "utf8", shell: process.platform === "win32", env: { ...process.env, CHROME_PATH: join(app, "no-such-chrome") } });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /could not launch Chrome/);
    assert.match(result.stderr, /no-such-chrome/);
  });

  it("exits 2 and prints the error when the checks file cannot be loaded", () => {
    const syntax = join(app, "syntax.mjs");
    writeFileSync(syntax, "export const checks = [;\n");
    const syntaxResult = sh(bin, [syntax], app);
    assert.equal(syntaxResult.status, 2, syntaxResult.stdout + syntaxResult.stderr);
    assert.match(syntaxResult.stderr, /could not load/);
    assert.match(syntaxResult.stderr, /SyntaxError/);

    const imports = join(app, "imports.mjs");
    writeFileSync(imports, 'import "./does-not-exist.mjs";\nexport const checks = [];\n');
    const importResult = sh(bin, [imports], app);
    assert.equal(importResult.status, 2, importResult.stdout + importResult.stderr);
    assert.match(importResult.stderr, /does-not-exist/);

    const throws = join(app, "throws.mjs");
    writeFileSync(throws, 'throw new Error("config exploded");\n');
    const throwResult = sh(bin, [throws], app);
    assert.equal(throwResult.status, 2, throwResult.stdout + throwResult.stderr);
    assert.match(throwResult.stderr, /config exploded/);
  });

  it("exits 2 when one --only name matches nothing, even if another does", () => {
    const file = checksFile("partial.mjs", `export const checks = [{ name: "good", run: async () => {} }];`);
    const result = sh(bin, [file, "--only", "good", "--only", "nope"], app);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /nope/);
  });
});
