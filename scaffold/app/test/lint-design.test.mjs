import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "lint-design.mjs");
const scratch = [];
const lint = (src) => spawnSync(process.execPath, [script, "--src", src], { encoding: "utf8" });
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("design lint on the pages package", () => {
  it("passes on the pages as they are", () => {
    const result = lint(join(root, "packages", "pages", "src"));
    expect(result.status, result.stderr).toBe(0);
  });

  it("fails on a planted hex colour in a page", () => {
    const src = mkdtempSync(join(tmpdir(), "pages-"));
    scratch.push(src);
    cpSync(join(root, "packages", "pages", "src"), src, { recursive: true });
    const file = join(src, "components", "StarterPage.tsx");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nexport const Planted = () => <p style={{ color: "#ff00aa" }}>x</p>;\n`);
    const result = lint(src);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/components\/StarterPage\.tsx:\d+ style-attribute/);
  });
});
