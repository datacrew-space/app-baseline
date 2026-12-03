// Runs one check that opens a page and then waits forever. The test sends SIGINT and looks at what is left.
// Env: FIXTURE_PIDS (where the fixture server writes its pids), READY (file written once the page is open),
// MARKER (an extra Chrome argument so the test can find Chrome's processes).
import { writeFileSync } from "node:fs";
import { runChecks } from "../../index.mjs";
import { fixturePath } from "../helpers.mjs";

await runChecks({
  server: { command: process.execPath, args: [fixturePath, "--port", "{port}"], env: { FIXTURE_MODE: "tree", FIXTURE_PIDS: process.env.FIXTURE_PIDS } },
  launchArgs: [`--browser-checks-marker=${process.env.MARKER}`],
  screenshotsDir: process.env.SHOTS,
  checks: [
    {
      name: "waits",
      run: async ({ open }) => {
        await open();
        writeFileSync(process.env.READY, "ready");
        await new Promise(() => {});
      },
    },
  ],
});
