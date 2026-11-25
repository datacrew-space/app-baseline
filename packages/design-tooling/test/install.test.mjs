// The package installs into a clean app and its commands run from there (packed tarball, not the source tree).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const root = mkdtempSync(join(tmpdir(), "design-tooling-install-"));
const app = join(root, "app");
let bin;

const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
const run = (name, args) => sh(join(bin, name), args, app);

before(() => {
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-app", private: true, type: "module" }));
  const pack = sh(npm, ["pack", pkgDir, "--pack-destination", root, "--silent"], root);
  assert.equal(pack.status, 0, pack.stderr);
  const tarball = join(root, pack.stdout.trim().split(/\r?\n/).pop());
  const install = sh(npm, ["install", tarball, "--no-audit", "--no-fund"], app);
  assert.equal(install.status, 0, install.stderr);
  bin = join(app, "node_modules", ".bin");
});
after(() => rmSync(root, { recursive: true, force: true }));

describe("installed into a clean app", () => {
  for (const name of ["design-lint", "design-propose", "design-assets", "design-compare"]) {
    it(`${name} --help exits 0`, () => {
      const result = run(name, ["--help"]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Usage/);
    });
  }

  it("design-tokens-to-css writes CSS variables from the bundled template", () => {
    const template = join(app, "node_modules", "@datacrew-space", "design-tooling", "templates", "tokens.json");
    const out = join(app, "tokens.css");
    const result = run("design-tokens-to-css", [template, "--out", out]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(out, "utf8"), /:root \{\n\s+--ds-color-surface: #fbf8f4;/);
  });

  it("design-capture reads a local page, design-compare finds no difference, design-propose drafts tokens", () => {
    writeFileSync(join(app, "page.html"), "<html><body style='color:#123456'><p>hi</p></body></html>");
    for (const out of ["a.json", "b.json"]) {
      const captured = run("design-capture", ["--fixture", join(app, "page.html"), "--out", join(app, out)]);
      assert.equal(captured.status, 0, captured.stderr);
    }
    const compared = run("design-compare", [join(app, "a.json"), join(app, "b.json"), "--fail-on-difference"]);
    assert.equal(compared.status, 0, compared.stdout + compared.stderr);
    const proposed = run("design-propose", [join(app, "a.json"), "--out", join(app, "draft.tokens.json")]);
    assert.equal(proposed.status, 0, proposed.stderr);
  });

  it("design-lint exits 1 and names the breach for a hard-coded colour", () => {
    mkdirSync(join(app, "src", "components"), { recursive: true });
    writeFileSync(join(app, "src", "components", "components.css"), ".a { color: red; }\n");
    const result = run("design-lint", ["--css", "src/components/components.css", "--src", "src", "--prefix", "--ds-"]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /components\.css:1: colour/);
  });

  it("design-assets makes a picture through the offline fake service", () => {
    mkdirSync(join(app, "assets"), { recursive: true });
    const manifest = { assets: [{ id: "plate-one", purpose: "test", width: 64, height: 64, prompt: "x", seed: 1, checkpoint: "c.safetensors", output: "art/plate-one.png", tone: "duotone" }] };
    writeFileSync(join(app, "assets", "assets.json"), JSON.stringify(manifest));
    const result = run("design-assets", ["assets/assets.json", "--service", "fake"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});
