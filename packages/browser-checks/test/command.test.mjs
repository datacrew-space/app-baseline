// What the command does with an error thrown in a page event handler, with work left running, and with downloads and videos.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { killTreeSync } from "../process-tree.mjs";
import { runCli, writeChecks } from "./helpers.mjs";

const root = mkdtempSync(join(tmpdir(), "browser-checks-command-"));
after(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const HUNG_MS = 45000;

/** Run the command on a checks file. A command that does not end by itself is killed, by its own pid, and reported as hung. */
async function command(body, extra) {
  const { child, done } = runCli(writeChecks(root, `checks-${(count += 1)}.mjs`, { body, extra }));
  let hung = false;
  const limit = setTimeout(() => {
    hung = true;
    killTreeSync(child.pid);
  }, HUNG_MS);
  const { code, stdout, stderr } = await done;
  clearTimeout(limit);
  assert.equal(hung, false, `the command did not end by itself:\n${stdout}${stderr}`);
  return { code, stdout, stderr, all: stdout + stderr };
}

describe("an error thrown in a page event handler", () => {
  for (const [event, trigger] of Object.entries({
    pageerror: `setTimeout(() => { throw new Error("page-side"); }, 0)`,
    console: `console.log("hello")`,
    response: `void fetch("/label")`,
    request: `void fetch("/label")`,
    dialog: `setTimeout(() => alert("hi"), 0)`,
  })) {
    const guilty = `{ name: "guilty", run: async ({ open }) => {
      const page = await open();
      page.on(${JSON.stringify(event)}, () => { throw new Error("boom-handler"); });
      page.evaluate(() => { ${trigger}; }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } }`;
    it(`${event}: fails that check, also when it is the last one`, async () => {
      const result = await command(`export const checks = [${guilty}];`);
      assert.equal(result.code, 1, result.all);
      assert.match(result.stdout, /FAIL {2}guilty[\s\S]*boom-handler/);
    });
    it(`${event}: does not fail the check after it`, async () => {
      const result = await command(`export const checks = [${guilty}, { name: "innocent", run: async ({ open }) => { await open(); } }];`);
      assert.equal(result.code, 1, result.all);
      assert.match(result.stdout, /FAIL {2}guilty[\s\S]*boom-handler/);
      assert.match(result.stdout, /PASS {2}innocent/);
    });
  }

  it("a handler that does not throw leaves the check passing", async () => {
    const result = await command(`export const checks = [{ name: "fine", run: async ({ open }) => {
      const page = await open();
      const heard = new Promise((resolve) => page.on("console", resolve));
      await page.evaluate(() => console.log("hello"));
      await heard;
    } }];`);
    assert.equal(result.code, 0, result.all);
  });
});

describe("work left running after the results are printed", () => {
  const LEFT = /still running/;

  it("a timed-out check that keeps polling: exits 1", async () => {
    const result = await command(
      `export const checks = [{ name: "poller", run: async ({ url }) => { const loop = () => fetch(url).catch(() => {}).finally(() => setTimeout(loop, 100)); loop(); await new Promise(() => {}); } }];`,
      "export const checkTimeoutMs = 1000;",
    );
    assert.equal(result.code, 1, result.all);
    assert.match(result.stdout, /FAIL {2}poller[\s\S]*0 passed, 1 failed/);
    assert.match(result.stderr, LEFT);
  });

  it("a passing check that leaves an interval: exits 0", async () => {
    const result = await command(`export const checks = [{ name: "ticker", run: async () => { setInterval(() => {}, 1000); } }];`);
    assert.equal(result.code, 0, result.all);
    assert.match(result.stderr, LEFT);
  });

  it("an error from that leftover work, before the command ends it, turns the exit code into 1", async () => {
    const result = await command(`export const checks = [{ name: "late", run: async () => { setInterval(() => {}, 1000); setTimeout(() => { throw new Error("late-boom"); }, 1200); } }];`);
    assert.equal(result.code, 1, result.all);
    assert.match(result.all, /late-boom/);
  });

  it("nothing left running: no message", async () => {
    const result = await command(`export const checks = [{ name: "clean", run: async ({ open }) => { await open(); } }];`);
    assert.equal(result.code, 0, result.all);
    assert.doesNotMatch(result.stderr, LEFT);
  });
});

describe("files Chrome writes", () => {
  it("download.path() works in a check", async () => {
    const result = await command(`import { existsSync } from "node:fs";
export const checks = [{ name: "download", run: async ({ open }) => {
  const page = await open();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.evaluate(() => { const link = document.createElement("a"); link.href = "/label"; link.download = "label.html"; document.body.append(link); link.click(); }),
  ]);
  if (!existsSync(await download.path())) throw new Error("no file");
} }];`);
    assert.equal(result.code, 0, result.all);
  });

  it("video().path() works in a check", async () => {
    const result = await command(`export const checks = [{ name: "video", run: async ({ open }) => {
  const page = await open("", { recordVideo: { dir: ${JSON.stringify(join(root, "videos"))} } });
  if (!(await page.video().path())) throw new Error("no path");
} }];`);
    assert.equal(result.code, 0, result.all);
  });
});
