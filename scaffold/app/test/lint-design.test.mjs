import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "lint-design.mjs");
const scratch = [];
const lint = (src, entry = script) => spawnSync(process.execPath, [entry, "--src", src], { encoding: "utf8" });
const planted = () => {
  const src = mkdtempSync(join(tmpdir(), "pages-"));
  scratch.push(src);
  cpSync(join(root, "packages", "pages", "src"), src, { recursive: true });
  return src;
};
const append = (src, name, text) => {
  const file = join(src, "components", name);
  writeFileSync(file, `${readFileSync(file, "utf8")}\n${text}\n`);
};
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("design lint on the pages package", () => {
  it("passes on the pages as they are", () => {
    const result = lint(join(root, "packages", "pages", "src"));
    expect(result.status, result.stderr).toBe(0);
  });

  it("fails on a planted style attribute in a page", () => {
    const src = planted();
    append(src, "StarterPage.tsx", 'export const Planted = () => <p style={{ color: "#ff00aa" }}>x</p>;');
    const result = lint(src);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/components\/StarterPage\.tsx:\d+ class-or-style-attribute/);
  });

  it("fails on a planted className in a page under components/", () => {
    const src = planted();
    append(src, "StarterPage.tsx", 'export const Planted = () => <p className="text-red-500">x</p>;');
    const result = lint(src);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/components\/StarterPage\.tsx:\d+ class-or-style-attribute className=/);
  });

  it("fails on a planted className when started through a symlink or junction", () => {
    const src = planted();
    append(src, "StarterPage.tsx", 'export const Planted = () => <p className="text-red-500">x</p>;');
    const link = join(mkdtempSync(join(tmpdir(), "link-")), "app");
    scratch.push(join(link, ".."));
    symlinkSync(root, link, "junction");
    try {
      const result = lint(src, join(link, "scripts", "lint-design.mjs"));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("class-or-style-attribute");
    } finally {
      unlinkSync(link); // remove the link itself, never the app it points at, before the folder is cleaned up
    }
  });
});
