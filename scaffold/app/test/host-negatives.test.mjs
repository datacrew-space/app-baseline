// The two ways a host goes wrong, proved on a real build: a copy of `host` is changed, built with next, served, and the
// browser checks run on it. The copy sits next to `host` (so `../../web/app/tokens.css` and node_modules resolve the
// same way) and is removed afterwards.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runChecks } from "@datacrew-space/browser-checks";
import { afterEach, describe, expect, it } from "vitest";
import { checks } from "../checks/app.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = fileURLToPath(import.meta.resolve("next/dist/bin/next"));
const SKIPPED = new Set([".next", "node_modules", "next-env.d.ts", "tsconfig.tsbuildinfo"]);
const BUILD_TIMEOUT_MS = 240_000;

const copies = [];
afterEach(() => {
  for (const copy of copies.splice(0)) rmSync(copy, { recursive: true, force: true });
});

/** A built copy of `host` with `change(dir)` applied, as a server for runChecks. */
function brokenHost(name, change) {
  const dir = join(root, `host-negative-${name}`);
  copies.push(dir);
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(root, "host"), dir, { recursive: true, filter: (source) => !SKIPPED.has(source.split(/[\/]/).at(-1)) });
  change(dir);
  const build = spawnSync(process.execPath, [nextBin, "build"], { cwd: dir, encoding: "utf8" });
  if (build.status !== 0) throw new Error(`next build of the changed host failed:\n${build.stdout}\n${build.stderr}`);
  return { command: process.execPath, args: [nextBin, "start", "--port", "{port}"], cwd: dir, path: "/app" };
}

async function runOnly(server, only) {
  const screenshots = mkdtempSync(join(tmpdir(), "host-negative-"));
  try {
    const results = await runChecks({ server, checks, only, screenshotsDir: screenshots });
    expect(results).toHaveLength(1);
    return results[0];
  } finally {
    rmSync(screenshots, { recursive: true, force: true });
  }
}

describe("a host that is set up wrongly", () => {
  it("fails the links check when the mounted routes have no link wrapper", { timeout: BUILD_TIMEOUT_MS }, async () => {
    const server = brokenHost("no-wrapper", (dir) => {
      writeFileSync(
        join(dir, "app", "app", "layout.tsx"),
        "export default function MountedLayout({ children }: { children: React.ReactNode }) {\n  return children;\n}\n",
      );
    });
    const result = await runOnly(server, "links-stay-in-app");
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("the home link led to /, not to this app's own path /app");
  });

  it("fails the token check when the host does not import the tokens", { timeout: BUILD_TIMEOUT_MS }, async () => {
    const server = brokenHost("no-tokens", (dir) => {
      const css = join(dir, "app", "globals.css");
      const without = readFileSync(css, "utf8")
        .split("\n")
        .filter((line) => !line.includes("tokens.css"))
        .join("\n");
      expect(without).not.toContain("tokens.css");
      writeFileSync(css, without);
    });
    const result = await runOnly(server, "tokens-restyle");
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("tokens.json gives");
  });
});
