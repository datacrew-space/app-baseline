// The harness against real dev servers, with their default commands: `next dev`, `next start` (Next 16) and `vite`
// (Vite 8), at the root and under a path prefix. Each check clicks a button that only works once the page is
// hydrated, and asserts the page logged no errors. Run with `npm run test:apps`: it installs from the registry, so
// it is not part of `npm test`.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runChecks } from "../index.mjs";
import { sh } from "../test/helpers.mjs";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "browser-checks-apps-"));
const dirs = { next: join(root, "next"), vite: join(root, "vite") };
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const BASE = "/sub";

const install = (dir) => {
  const result = sh(npm, ["install", "--no-audit", "--no-fund"], dir);
  assert.equal(result.status, 0, result.stderr);
};
const build = (env) => {
  const result = sh(npm, ["run", "build"], dirs.next, env);
  assert.equal(result.status, 0, `${result.stdout}
${result.stderr}`);
};

before(() => {
  cpSync(fixtures, root, { recursive: true });
  install(dirs.next);
  install(dirs.vite);
  build({ NEXT_DIST: ".next-root" });
  build({ NEXT_DIST: ".next-sub", BASE_PATH: BASE });
});
after(() => rmSync(root, { recursive: true, force: true }));

const checks = [
  {
    name: "hydrated-click",
    timeoutMs: 120000,
    run: async ({ open, shot, assertNoErrors }) => {
      const page = await open();
      await page.waitForSelector('#inc[data-hydrated="true"]', { timeout: 60000 });
      await page.click("#inc");
      await page.waitForFunction(() => document.querySelector("#count").textContent === "count: 1");
      assertNoErrors(page);
      await shot("after-click", page);
    },
  },
];

const cases = [
  { name: "next dev", dir: "next", args: ["run", "dev"], env: { NEXT_DIST: ".next-dev" } },
  { name: "next start", dir: "next", args: ["run", "start"], env: { NEXT_DIST: ".next-root" } },
  { name: "vite", dir: "vite", args: ["run", "dev"], env: {}, extra: ["--strictPort"] },
];
const variants = [
  { label: "at the root", path: "/", env: {}, extra: [] },
  { label: `under ${BASE}`, path: `${BASE}/`, env: { BASE_PATH: BASE }, extra: [] },
];

describe("real apps", () => {
  for (const app of cases) {
    for (const variant of variants) {
      it(`${app.name} ${variant.label}: a hydrated click works and the page logs no errors`, async () => {
        const prefixed = variant.path !== "/";
        const env = { ...app.env, ...variant.env };
        if (app.name === "next dev" && prefixed) env.NEXT_DIST = ".next-dev-sub";
        if (app.name === "next start" && prefixed) env.NEXT_DIST = ".next-sub";
        const viteBase = app.dir === "vite" && prefixed ? ["--base", `${BASE}/`] : [];
        const results = await runChecks({
          server: { command: "npm", args: [...app.args, "--", "--port", "{port}", ...(app.extra ?? []), ...viteBase], cwd: dirs[app.dir], env, readyTimeoutMs: 180000 },
          targets: [{ name: "app", path: variant.path }],
          checks,
          screenshotsDir: join(root, "shots", app.name.replace(" ", "-"), prefixed ? "prefixed" : "root"),
          log: () => {},
        });
        assert.deepEqual(results.map((r) => [r.name, r.ok, r.error]), [["hydrated-click", true, undefined]]);
      });
    }
  }
});
