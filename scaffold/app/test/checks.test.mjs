import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { StarterPage } from "@app/pages";
import { runChecks } from "@datacrew-space/browser-checks";
import { tokensToCss } from "@datacrew-space/design-tooling/tokens-to-css.mjs";
import { describe, expect, it } from "vitest";
import { checks } from "../checks/app.mjs";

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

async function run(server, only) {
  const screenshots = mkdtempSync(join(tmpdir(), "checks-"));
  try {
    const results = await runChecks({ server, checks, only, screenshotsDir: screenshots });
    expect(results).toHaveLength(1);
    return results[0];
  } finally {
    rmSync(screenshots, { recursive: true, force: true });
  }
}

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
});
