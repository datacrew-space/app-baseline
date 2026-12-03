// Run named checks, in order, in a real Chrome against one or more targets.
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium } from "playwright-core";
import { BrowserLaunchError, UsageError } from "./errors.mjs";
import { startServer } from "./server.mjs";

const SAFE = /[^A-Za-z0-9._-]+/g;
const MESSAGE_LINES = 14;

/**
 * @typedef {object} CheckContext
 * @property {string} target  Name of the target the check runs against.
 * @property {string} url  Front page of the target.
 * @property {(path?: string, options?: object) => Promise<import("playwright-core").Page>} open
 *   Open a page in a fresh browser context. `path` resolves against `url`, so "station/1" stays under a path
 *   prefix and "/x" goes to the origin root. `options` are Playwright context options (viewport, reducedMotion...).
 * @property {(name: string, page?: import("playwright-core").Page) => Promise<string>} shot
 *   Screenshot `page` (default: the last page opened) to `<screenshotsDir>/<target>/<name>.png`. Retries once.
 * @property {(page?: import("playwright-core").Page) => {console: string[], page: string[], all: string[]}} errors
 *   Console errors and uncaught page errors seen so far on `page` (default: the last page opened).
 * @property {(page?: import("playwright-core").Page) => void} assertNoErrors
 * @property {import("playwright-core").Browser} browser
 *
 * @typedef {object} Check
 * @property {string} name
 * @property {(context: CheckContext) => Promise<void>} run  Throw to fail.
 *
 * @typedef {object} Target
 * @property {string} name
 * @property {string} [server]  Key in `servers`. Default: the only server.
 * @property {string} [path]  Resolved against the server's URL, e.g. "/base/" for the app under a prefix.
 *
 * @typedef {object} RunOptions
 * @property {import("./server.mjs").ServerOptions} [server]  One server; the target is named "default".
 * @property {Record<string, import("./server.mjs").ServerOptions>} [servers]
 * @property {Target[]} [targets]
 * @property {Check[]} checks
 * @property {string} [screenshotsDir]  Default "screenshots".
 * @property {string | string[]} [only]  Run only the checks with these names.
 * @property {string} [chromePath]  Default: CHROME_PATH, else the installed Chrome channel.
 * @property {string[]} [launchArgs]
 * @property {(line: string) => void} [log]  Default console.log.
 * @property {boolean} [handleSignals]  Close everything on SIGINT and exit 130. Default true.
 *
 * @typedef {object} CheckResult
 * @property {string} target
 * @property {string} name
 * @property {boolean} ok
 * @property {string} [error]
 * @property {number} durationMs
 * @property {string[]} screenshots
 */

function plan({ server, servers, targets }) {
  if (server && servers) throw new UsageError("give `server` or `servers`, not both");
  const named = servers ?? (server ? { default: server } : undefined);
  if (!named || Object.keys(named).length === 0) throw new UsageError("no server given: set `server` or `servers`");
  const keys = Object.keys(named);
  const list = targets ?? keys.map((key) => ({ name: key, server: key }));
  if (list.length === 0) throw new UsageError("`targets` is empty");
  const seen = new Set();
  const resolved = list.map((target) => {
    if (typeof target?.name !== "string" || target.name === "") throw new UsageError("every target needs a name");
    if (seen.has(target.name)) throw new UsageError(`duplicate target name: ${target.name}`);
    seen.add(target.name);
    const key = target.server ?? (keys.length === 1 ? keys[0] : undefined);
    if (!(key in named)) throw new UsageError(`target ${target.name} names unknown server ${JSON.stringify(key)} (have: ${keys.join(", ")})`);
    return { name: target.name, server: key, path: target.path };
  });
  return { named, targets: resolved };
}

function selectChecks(checks, only) {
  if (!Array.isArray(checks) || checks.length === 0) throw new UsageError("no checks to run");
  const names = new Set();
  for (const check of checks) {
    if (typeof check?.name !== "string" || check.name === "") throw new UsageError("every check needs a name");
    if (typeof check.run !== "function") throw new UsageError(`check ${check.name} has no run function`);
    if (names.has(check.name)) throw new UsageError(`duplicate check name: ${check.name}`);
    names.add(check.name);
  }
  if (only === undefined) return checks;
  const wanted = [only].flat();
  const picked = checks.filter((check) => wanted.includes(check.name));
  if (picked.length === 0) throw new UsageError(`--only ${wanted.join(", ")} matches no check (have: ${[...names].join(", ")})`);
  return picked;
}

const slug = (name) => name.replace(SAFE, "-");

/**
 * Run the checks. Resolves a result per target and check; a failing check is a result, not an exception.
 * Throws a BrowserChecksError for a usage problem, a server that does not start or a Chrome that does not launch.
 * @param {RunOptions} options
 * @returns {Promise<CheckResult[]>}
 */
export async function runChecks(options) {
  const { checks, screenshotsDir = "screenshots", only, chromePath = process.env.CHROME_PATH, launchArgs = [], log = console.log, handleSignals = true } = options;
  const { named, targets } = plan(options);
  const selected = selectChecks(checks, only);

  const started = [];
  let browser;
  let closing;
  const cleanup = () => {
    closing ??= (async () => {
      await browser?.close().catch(() => {});
      await Promise.allSettled(started.map((server) => server.stop()));
    })();
    return closing;
  };
  const onSignal = () => {
    cleanup().finally(() => process.exit(130));
  };
  if (handleSignals) process.on("SIGINT", onSignal);

  try {
    const handles = {};
    for (const key of Object.keys(named)) {
      handles[key] = await startServer(named[key]);
      started.push(handles[key]);
    }
    try {
      browser = await chromium.launch({
        headless: true,
        // Playwright would exit on SIGINT as soon as Chrome is closed, before the servers are stopped; this module does both.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }),
        args: ["--autoplay-policy=no-user-gesture-required", ...launchArgs],
      });
    } catch (error) {
      throw new BrowserLaunchError(`could not launch Chrome${chromePath ? ` from ${chromePath}` : ""} (set CHROME_PATH to a Chrome or Chromium executable): ${error.message}`, { cause: error });
    }

    const results = [];
    const multiple = targets.length > 1;
    for (const target of targets) {
      const base = new URL(target.path ?? "", handles[target.server].url).href;
      const shotsDir = join(screenshotsDir, slug(target.name));
      mkdirSync(shotsDir, { recursive: true });
      for (const check of selected) {
        results.push(await runOne({ browser, check, target: target.name, base, shotsDir, label: multiple ? `${target.name}/${check.name}` : check.name, log }));
      }
    }
    return results;
  } finally {
    if (handleSignals) process.off("SIGINT", onSignal);
    await cleanup();
  }
}

async function runOne({ browser, check, target, base, shotsDir, label, log }) {
  const started = Date.now();
  const contexts = [];
  const seen = new WeakMap();
  const screenshots = [];
  let last;

  const open = async (path = "", contextOptions = {}) => {
    const context = await browser.newContext(contextOptions);
    contexts.push(context);
    const page = await context.newPage();
    const errors = { console: [], page: [] };
    seen.set(page, errors);
    page.on("console", (message) => {
      if (message.type() === "error") errors.console.push(message.text());
    });
    page.on("pageerror", (error) => errors.page.push(error.message));
    last = page;
    await page.goto(new URL(path, base).href, { waitUntil: "load" });
    return page;
  };
  const current = (page) => {
    const found = page ?? last;
    if (!found) throw new UsageError(`check ${check.name} used a page before opening one`);
    return found;
  };
  const errors = (page) => {
    const found = seen.get(current(page));
    return { console: [...found.console], page: [...found.page], all: [...found.console, ...found.page] };
  };
  const shot = async (name, page) => {
    const target = current(page);
    const path = join(shotsDir, `${slug(basename(name, ".png"))}.png`);
    // Headless Chrome on Windows now and then fails one captureScreenshot call; a second try succeeds.
    await target.screenshot({ path }).catch(() => target.screenshot({ path }));
    screenshots.push(path);
    return path;
  };
  const assertNoErrors = (page) => {
    const { all } = errors(page);
    if (all.length > 0) throw new Error(`the page logged ${all.length} error(s):\n${all.join("\n")}`);
  };

  let failure;
  try {
    await check.run({ target, url: base, open, shot, errors, assertNoErrors, browser });
  } catch (error) {
    failure = error;
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
  const result = { target, name: check.name, ok: !failure, durationMs: Date.now() - started, screenshots };
  if (failure) {
    result.error = String(failure?.message ?? failure);
    log(`FAIL  ${label}\n      ${result.error.split("\n").slice(0, MESSAGE_LINES).join("\n      ")}`);
  } else {
    log(`PASS  ${label}`);
  }
  return result;
}
