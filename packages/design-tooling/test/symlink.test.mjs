// A bin run through a symlink (what npm creates in node_modules/.bin on Linux and macOS) still runs main().
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = mkdtempSync(join(tmpdir(), "design-tooling-symlink-"));
after(() => rmSync(root, { recursive: true, force: true }));

for (const file of ["lint", "propose", "assets", "compare", "tokens-to-css", "extract"]) {
  it(`${file}.mjs prints its usage when run through a symlink`, (t) => {
    const link = join(root, `${file}-link`);
    try {
      symlinkSync(join(pkgDir, `${file}.mjs`), link, "file");
    } catch (error) {
      if (error.code === "EPERM" && process.platform === "win32") return t.skip("creating a symlink needs developer mode on Windows");
      throw error;
    }
    const result = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" });
    assert.equal(result.stdout.length + result.stderr.length > 0, true, `no output from ${file}`);
  });
}
