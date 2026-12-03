import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { StarterPage } from "@app/pages";
import { runChecks } from "@datacrew-space/browser-checks";
import { describe, expect, it } from "vitest";
import { checks } from "../checks/app.mjs";

/** A server that answers with the page's server-rendered HTML and no scripts, so the page can never hydrate. */
function serveWithoutScripts() {
  const html = `<!doctype html><html lang="en"><body>${renderToString(createElement(StarterPage))}</body></html>`;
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

describe("the browser checks", () => {
  it("fail on a page that is not hydrated", { timeout: 60_000 }, async () => {
    const screenshots = mkdtempSync(join(tmpdir(), "checks-"));
    try {
      const results = await runChecks({ server: serveWithoutScripts(), checks, only: "page-hydrates", screenshotsDir: screenshots });
      expect(results).toHaveLength(1);
      expect(results[0].ok).toBe(false);
      expect(String(results[0].error)).toContain("did not hydrate");
    } finally {
      rmSync(screenshots, { recursive: true, force: true });
    }
  });
});
