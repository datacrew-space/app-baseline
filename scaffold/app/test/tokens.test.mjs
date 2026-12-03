import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { COLOURS, firstDifferent } from "../checks/variants.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "tokens.mjs");
const scratch = [];
const copy = () => {
  const dir = mkdtempSync(join(tmpdir(), "tokens-"));
  scratch.push(dir);
  copyFileSync(join(root, "tokens.json"), join(dir, "tokens.json"));
  copyFileSync(join(root, "web", "app", "tokens.css"), join(dir, "tokens.css"));
  return dir;
};
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("tokens.css", () => {
  it("is what tokens.json generates", () => {
    const result = run("--check");
    expect(result.status, result.stderr).toBe(0);
  });

  it("fails the guard when tokens.json changed and the file was not regenerated", async () => {
    const dir = copy();
    const tokens = JSON.parse(readFileSync(join(dir, "tokens.json"), "utf8"));
    tokens.color.accent.$value = await firstDifferent(COLOURS, tokens.color.accent.$value);
    writeFileSync(join(dir, "tokens.json"), JSON.stringify(tokens));
    const result = run("--check", "--tokens", join(dir, "tokens.json"), "--out", join(dir, "tokens.css"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stale");
  });

  it("fails the guard when the file is missing, and passes again once regenerated", () => {
    const dir = copy();
    const args = ["--tokens", join(dir, "tokens.json"), "--out", join(dir, "gone.css")];
    expect(run("--check", ...args).status).toBe(1);
    expect(run(...args).status).toBe(0);
    expect(run("--check", ...args).status).toBe(0);
  });

  it("fails the guard when the script is started through a symlink or junction", () => {
    const dir = copy();
    const link = join(dir, "link");
    writeFileSync(join(dir, "tokens.css"), `${readFileSync(join(dir, "tokens.css"), "utf8")}/* stale */\n`);
    symlinkSync(root, link, "junction");
    try {
      const result = spawnSync(process.execPath, [join(link, "scripts", "tokens.mjs"), "--check", "--tokens", join(dir, "tokens.json"), "--out", join(dir, "tokens.css")], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("stale");
    } finally {
      unlinkSync(link); // remove the link itself, never the app it points at, before the folder is cleaned up
    }
  });
});
