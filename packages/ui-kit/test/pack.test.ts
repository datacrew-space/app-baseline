// @vitest-environment node
// The packed tarball installs into a clean app and its compiled JS runs there. No browser is involved.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { needsClient } from "./source-rules.js";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const root = mkdtempSync(join(tmpdir(), "ui-kit-pack-"));
const app = join(root, "app");
const installed = () => join(app, "node_modules", "@datacrew-space", "ui-kit");

const sh = (cmd: string, args: string[], cwd: string) => spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });

const SMOKE = `
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { Button, Card, Icon, IconShape, LinkProvider, Navigation } from "@datacrew-space/ui-kit";

const Prefixed = ({ href, ...rest }) => createElement("a", { ...rest, href, "data-via": "host" });
const page = renderToStaticMarkup(
  createElement(LinkProvider, { component: Prefixed },
    createElement(Card, { title: "Alpha", href: "/alpha", media: createElement(IconShape, { path: "M4 4h16v16H4z" }), action: createElement(Button, null, "Open") }),
    createElement(Navigation, { brand: "Brand", brandHref: "/", items: [{ label: "Home", href: "/home", icon: createElement(Icon, { name: "home" }), current: true }] }),
  ),
);
const plain = renderToStaticMarkup(createElement(Card, { title: "Beta", href: "/beta" }));
console.log(JSON.stringify({ page, plain, css: import.meta.resolve("@datacrew-space/ui-kit/components.css") }));
`;

beforeAll(() => {
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-app", private: true, type: "module" }));
  const pack = sh(npm, ["pack", pkgDir, "--pack-destination", root, "--silent"], root);
  expect(pack.status, pack.stderr).toBe(0);
  const tarball = join(root, pack.stdout.trim().split(/\r?\n/).pop() as string);
  const install = sh(npm, ["install", tarball, "react@^19", "react-dom@^19", "--no-audit", "--no-fund"], app);
  expect(install.status, install.stderr).toBe(0);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("installed into a clean app", () => {
  it("ships compiled JS, declarations, the stylesheet and the example tokens, and no source", () => {
    const dir = installed();
    for (const file of ["dist/index.js", "dist/index.d.ts", "dist/components.css", "templates/tokens.json", "README.md"]) {
      expect(existsSync(join(dir, file)), file).toBe(true);
    }
    expect(existsSync(join(dir, "src"))).toBe(false);
  });

  it("the compiled JS imports no stylesheet", () => {
    const dist = join(installed(), "dist");
    const js = [dist, join(dist, "components")].flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith(".js")).map((name) => join(dir, name)));
    expect(js.length).toBeGreaterThan(10);
    for (const file of js) expect(readFileSync(file, "utf8"), file).not.toMatch(/\.css["']/);
  });

  it('keeps "use client" first in the compiled module of every source that needs it', () => {
    const src = join(pkgDir, "src", "components");
    const needing = readdirSync(src)
      .filter((name) => name.endsWith(".tsx") && needsClient(readFileSync(join(src, name), "utf8")))
      .map((name) => name.replace(/\.tsx$/, ".js"));
    expect(needing.length).toBeGreaterThan(4);
    for (const name of needing) {
      expect(readFileSync(join(installed(), "dist", "components", name), "utf8").trimStart(), name).toMatch(/^["']use client["'];?/);
    }
  });

  it("renders from compiled JS, sending every anchor through the host's link component", () => {
    writeFileSync(join(app, "smoke.mjs"), SMOKE);
    const run = spawnSync(process.execPath, ["smoke.mjs"], { cwd: app, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const { page, plain, css } = JSON.parse(run.stdout.trim().split(/\r?\n/).pop() as string);
    const anchors = page.match(/<a [^>]*>/g) as string[];
    expect(anchors).toHaveLength(3);
    for (const anchor of anchors) expect(anchor).toContain('data-via="host"');
    expect(anchors.map((anchor) => anchor.match(/href="([^"]*)"/)?.[1])).toEqual(["/alpha", "/", "/home"]);
    expect(plain).toContain('<a class="kit-card-link" href="/beta">');
    expect(css).toMatch(/components\.css$/);
  });
});
