// @vitest-environment node
// The packed tarball in a small Next.js 16 and Tailwind 4 app: a server page and layout, and the "use client"
// link wrapper the README shows. Run with `npm run test:next` (it installs Next from the registry, so it is not
// part of `npm test`). The negative case builds the setup the README warns against and expects it to fail.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const fixture = fileURLToPath(new URL("./fixture/", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const root = mkdtempSync(join(tmpdir(), "ui-kit-next-"));
const app = join(root, "app");

const sh = (cmd: string, args: string[], cwd: string) => spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
const build = () => {
  rmSync(join(app, ".next"), { recursive: true, force: true });
  const result = sh(npm, ["run", "build"], app);
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
};

beforeAll(() => {
  cpSync(fixture, app, { recursive: true });
  const pack = sh(npm, ["pack", pkgDir, "--pack-destination", root, "--silent"], root);
  expect(pack.status, pack.stderr).toBe(0);
  const tarball = join(root, pack.stdout.trim().split(/\r?\n/).pop() as string);
  const install = sh(npm, ["install", tarball, "--no-audit", "--no-fund"], app);
  expect(install.status, install.stderr).toBe(0);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Next.js 16 with Tailwind 4", () => {
  it("builds with a server page and layout and the README's client wrapper, and prerenders kit markup", () => {
    const { status, output } = build();
    expect(status, output).toBe(0);
    const html = readFileSync(join(app, ".next", "server", "app", "index.html"), "utf8");
    expect(html).toContain('class="kit-card-link"');
    expect(html).toContain('href="/docs/alpha"');
    expect(html).toContain('data-via="prefix"');
  });

  it("fails when the server layout passes next/link to LinkProvider directly", () => {
    mkdirSync(join(app, "app"), { recursive: true });
    writeFileSync(
      join(app, "app", "layout.tsx"),
      readFileSync(join(app, "app", "layout.direct.txt"), "utf8"),
    );
    const { status, output } = build();
    expect(status, output).not.toBe(0);
    expect(output).toMatch(/Functions cannot be passed directly to Client Components|Only plain objects/);
  });
});
