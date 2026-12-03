import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { StarterPage } from "@app/pages";
import { runChecks } from "@datacrew-space/browser-checks";
import { tokensToCss } from "@datacrew-space/design-tooling/tokens-to-css.mjs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { checks, tokensRestyle } from "../checks/app.mjs";

const tokens = JSON.parse(readFileSync(new URL("../tokens.json", import.meta.url), "utf8"));
const kitCss = readFileSync(fileURLToPath(import.meta.resolve("@datacrew-space/ui-kit/components.css")), "utf8");

/** A server that answers with the page's server-rendered HTML, the kit's stylesheet and `css`, and no scripts. */
function serve({ css = "" } = {}) {
  const body = renderToString(createElement(StarterPage));
  const html = `<!doctype html><html lang="en"><head><style>${kitCss}\n${css}</style></head><body>${body}</body></html>`;
  return {
    start: () =>
      new Promise((resolve) => {
        const server = createServer((_request, response) => response.setHeader("content-type", "text/html").end(html));
        server.listen(0, "127.0.0.1", () => {
          const url = `http://127.0.0.1:${server.address().port}/`;
          resolve({ url, stop: () => new Promise((done) => server.close(done)) });
        });
      }),
  };
}

async function run(server, only, list = checks) {
  const screenshots = mkdtempSync(join(tmpdir(), "checks-"));
  try {
    const results = await runChecks({ server, checks: list, only, screenshotsDir: screenshots });
    expect(results).toHaveLength(1);
    return results[0];
  } finally {
    rmSync(screenshots, { recursive: true, force: true });
  }
}

// The first Chrome start on a fresh CI machine has taken over a minute; later ones take about a second. Start it once
// here, with its own limit, so that no test's limit pays for it.
beforeAll(async () => {
  await run(serve({ css: tokensToCss(tokens) }), "tokens-restyle");
}, 180_000);

describe("the browser checks", () => {
  it("fail on a page that is not hydrated", { timeout: 60_000 }, async () => {
    const result = await run(serve({ css: tokensToCss(tokens) }), "page-hydrates");
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("did not hydrate");
  });

  it("pass the token swap on a page that loads its tokens", { timeout: 60_000 }, async () => {
    const result = await run(serve({ css: tokensToCss(tokens) }), "tokens-restyle");
    expect(result.ok, String(result.error)).toBe(true);
  });

  it("fail the token swap on a page with no tokens loaded", { timeout: 60_000 }, async () => {
    const result = await run(serve(), "tokens-restyle");
    expect(result.ok).toBe(false);
    expect(String(result.error)).toContain("tokens.json gives");
  });

  describe("with a surface in oklch, which Tailwind 4 users write", () => {
    const withSurface = (value) => {
      const set = structuredClone(tokens);
      set.color.surface.$value = value;
      return set;
    };
    const oklch = withSurface("oklch(0.3 0.05 250)");

    it("pass the token swap when the page shows that colour", { timeout: 60_000 }, async () => {
      const result = await run(serve({ css: tokensToCss(oklch) }), "tokens-restyle", [tokensRestyle(oklch)]);
      expect(result.ok, String(result.error)).toBe(true);
    });

    it("fail the token swap when the page shows a really different oklch colour", { timeout: 60_000 }, async () => {
      const shown = withSurface("oklch(0.8 0.1 90)");
      const result = await run(serve({ css: tokensToCss(shown) }), "tokens-restyle", [tokensRestyle(oklch)]);
      expect(result.ok).toBe(false);
      expect(String(result.error)).toContain("tokens.json gives");
    });
  });
});

// The two ways a host goes wrong, proved on a real build: a copy of `host` is changed, built with next, served, and the
// browser checks run on it. The copy sits next to `host` (so `../../web/app/tokens.css` and node_modules resolve the
// same way) and is removed afterwards. These tests live in this file so that they never run beside the tests above:
// a build running at the same time slows Chrome's start enough to time one of them out.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = fileURLToPath(import.meta.resolve("next/dist/bin/next"));
const SKIPPED = new Set([".next", "node_modules", "next-env.d.ts", "tsconfig.tsbuildinfo"]);
const TEST_TIMEOUT_MS = 240_000;
// spawnSync blocks vitest, so its own test timeout cannot stop a build that hangs.
const BUILD_TIMEOUT_MS = 180_000;

const copies = [];
afterEach(() => {
  for (const copy of copies.splice(0)) rmSync(copy, { recursive: true, force: true });
});

/** A built copy of `host` with `change(dir)` applied, as a server for runChecks. */
function brokenHost(name, change) {
  const dir = join(root, `host-negative-${name}`);
  copies.push(dir);
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(root, "host"), dir, { recursive: true, filter: (source) => !SKIPPED.has(basename(source)) });
  change(dir);
  const build = spawnSync(process.execPath, [nextBin, "build"], { cwd: dir, encoding: "utf8", timeout: BUILD_TIMEOUT_MS });
  if (build.error) throw build.error;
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
  it("fails the links check when the mounted routes have no link wrapper", { timeout: TEST_TIMEOUT_MS }, async () => {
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

  it("fails the token check when the host does not import the tokens", { timeout: TEST_TIMEOUT_MS }, async () => {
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
