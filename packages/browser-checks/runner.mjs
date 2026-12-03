// Run named checks, in order, in a real Chrome against one or more targets.
import { mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { inspect } from "node:util";
import { chromium } from "playwright-core";
import { BrowserLaunchError, CheckTimeoutError, StrayError, UsageError } from "./errors.mjs";
import { beginSession, register, stopAll } from "./lifecycle.mjs";
import { startServer } from "./server.mjs";

const MESSAGE_LINES = 14;
const DEFAULT_CHECK_TIMEOUT_MS = 60000;

/**
 * @typedef {object} CheckContext
 * @property {string} target  Name of the target the check runs against.
 * @property {string} url  Front page of the target, always ending in "/".
 * @property {(path?: string, options?: object) => Promise<import("playwright-core").Page>} open
 *   Open a page in a fresh browser context. `path` resolves against `url`, so "items/1" stays under a path prefix
 *   and "/x" goes to the origin root. It throws when the page answers 4xx or 5xx, unless `options.expectOk` is false.
 *   The other `options` are Playwright context options (viewport, reducedMotion...).
 * @property {(name: string, page?: import("playwright-core").Page) => Promise<string>} shot
 *   Screenshot `page` (default: the last page opened) to `<screenshotsDir>/<target>/<check>/<name>.png`. Retries once.
 *   Using a name twice in one check throws instead of overwriting.
 * @property {(page?: import("playwright-core").Page) => {console: string[], page: string[], all: string[]}} errors
 *   Console errors and uncaught page errors seen so far on a page opened by `open` (default: the last one).
 * @property {(page?: import("playwright-core").Page) => void} assertNoErrors
 * @property {import("playwright-core").Browser} browser
 *
 * @typedef {object} Check
 * @property {string} name
 * @property {(context: CheckContext) => Promise<void>} run  Throw to fail.
 * @property {number} [timeoutMs]  Fail the check after this long. Default: the run's `checkTimeoutMs`.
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
 * @property {string | string[]} [only]  Run only the checks with these names. Every name must match a check.
 * @property {number} [checkTimeoutMs]  Default 60000.
 * @property {string} [chromePath]  Default: CHROME_PATH, else the installed Chrome channel.
 * @property {string[]} [launchArgs]
 * @property {(line: string) => void} [log]  Default console.log.
 *
 * @typedef {object} CheckResult
 * @property {string} target
 * @property {string} name
 * @property {boolean} ok
 * @property {string} [error]
 * @property {number} durationMs
 * @property {string[]} screenshots
 */

/** A name made safe to be one path segment: no separators, never "." or "..", never empty. */
const slug = (name) => {
  const safe = String(name).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return safe === "" ? "_" : safe;
};

function distinctSlugs(names, what) {
  const seen = new Map();
  for (const name of names) {
    const key = slug(name);
    if (seen.has(key) && seen.get(key) !== name) {
      throw new UsageError(`${what} names ${JSON.stringify(seen.get(key))} and ${JSON.stringify(name)} collide once made safe for a file name (${key})`);
    }
    seen.set(key, name);
  }
}

const describeThrown = (value) => {
  if (value instanceof Error) return value.message || value.name;
  return `the check threw ${inspect(value)}, which is not an Error`;
};

function positive(value, what) {
  if (typeof value !== "number" || !(value > 0) || !Number.isFinite(value)) throw new UsageError(`${what} must be a positive number of milliseconds, got ${inspect(value)}`);
  return value;
}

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
  distinctSlugs(resolved.map((target) => target.name), "target");
  return { named, targets: resolved };
}

function selectChecks(checks, only, defaultTimeoutMs) {
  if (!Array.isArray(checks) || checks.length === 0) throw new UsageError("no checks to run");
  const names = new Set();
  for (const check of checks) {
    if (typeof check?.name !== "string" || check.name === "") throw new UsageError("every check needs a name");
    if (typeof check.run !== "function") throw new UsageError(`check ${check.name} has no run function`);
    if (names.has(check.name)) throw new UsageError(`duplicate check name: ${check.name}`);
    if (check.timeoutMs !== undefined) positive(check.timeoutMs, `check ${check.name} timeoutMs`);
    names.add(check.name);
  }
  distinctSlugs(checks.map((check) => check.name), "check");
  positive(defaultTimeoutMs, "checkTimeoutMs");
  if (only === undefined) return checks;
  const wanted = [only].flat();
  const unmatched = wanted.filter((name) => !names.has(name));
  if (unmatched.length > 0) throw new UsageError(`--only ${unmatched.join(", ")} matches no check (have: ${[...names].join(", ")})`);
  return checks.filter((check) => wanted.includes(check.name));
}

/**
 * Run the checks. Resolves a result per target and check; a failing check is a result, not an exception.
 * Throws a BrowserChecksError for a usage problem, a server that does not start or a Chrome that does not launch.
 * Chrome and the servers are stopped however the run ends: normally, by a signal, by process.exit, or by a stray error.
 * @param {RunOptions} options
 * @returns {Promise<CheckResult[]>}
 */
export async function runChecks(options) {
  const { checks, screenshotsDir = "screenshots", only, checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS, chromePath = process.env.CHROME_PATH, launchArgs = [], log = console.log } = options;
  const { named, targets } = plan(options);
  const selected = selectChecks(checks, only, checkTimeoutMs);

  let failRunning;
  let runningLabel;
  let finished = false;
  let abortSetup;
  const setupAborted = new Promise((_, reject) => {
    abortSetup = reject;
  });
  setupAborted.catch(() => {});
  const endSession = beginSession({
    onStray: (kind, error) => {
      const failure = new StrayError(`${kind}: ${error instanceof Error ? error.stack ?? error.message : inspect(error)}`);
      if (failRunning) failRunning(failure);
      else {
        process.stderr.write(`browser-checks: ${failure.message}\n`);
        abortSetup(failure);
      }
    },
    onExit: (code, shuttingDown) => {
      if (finished || shuttingDown) return;
      process.stderr.write(`browser-checks: process.exit(${code}) was called while ${runningLabel ? `check ${runningLabel} ran` : "the run was being set up or torn down"}\n`);
      if (code === 0) process.exitCode = 1;
    },
  });

  try {
    const handles = {};
    for (const key of Object.keys(named)) {
      const pending = startServer(named[key]);
      pending.catch(() => {});
      handles[key] = await Promise.race([pending, setupAborted]);
    }
    let browser;
    try {
      const launching = chromium.launch({
        headless: true,
        ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }),
        // This package owns the signals (see lifecycle.mjs); Playwright's own handlers would exit before the servers stop.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        args: ["--autoplay-policy=no-user-gesture-required", ...launchArgs],
      });
      launching.catch(() => {});
      browser = await Promise.race([launching, setupAborted]);
    } catch (error) {
      if (error instanceof StrayError) throw error;
      throw new BrowserLaunchError(`could not launch Chrome${chromePath ? ` from ${chromePath}` : ""} (set CHROME_PATH to a Chrome or Chromium executable): ${error.message}`, { cause: error });
    }
    register({ name: "chrome", stop: () => browser.close(), killSync: () => {} });

    const results = [];
    const multiple = targets.length > 1;
    for (const target of targets) {
      const base = new URL(target.path ?? "", handles[target.server].url);
      if (!base.pathname.endsWith("/")) base.pathname += "/";
      for (const check of selected) {
        runningLabel = multiple ? `${target.name}/${check.name}` : check.name;
        const run = (fail) => {
          failRunning = fail;
        };
        results.push(
          await runOne({
            browser,
            check,
            target: target.name,
            base: base.href,
            shotsDir: join(screenshotsDir, slug(target.name), slug(check.name)),
            screenshotsRoot: screenshotsDir,
            label: runningLabel,
            timeoutMs: check.timeoutMs ?? checkTimeoutMs,
            setFail: run,
            log,
          }),
        );
        failRunning = undefined;
        runningLabel = undefined;
      }
    }
    return results;
  } finally {
    await stopAll();
    finished = true;
    endSession();
  }
}

async function runOne({ browser, check, target, base, shotsDir, screenshotsRoot, label, timeoutMs, setFail, log }) {
  const started = Date.now();
  const contexts = [];
  const seen = new WeakMap();
  const screenshots = [];
  const usedShots = new Set();
  let last;

  const open = async (path = "", openOptions = {}) => {
    const { expectOk = true, ...contextOptions } = openOptions;
    const context = await browser.newContext(contextOptions);
    contexts.push(context);
    const page = await context.newPage();
    const errors = { console: [], page: [] };
    seen.set(page, errors);
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      // The browser asks for /favicon.ico on its own; a page without one is not a page with an error.
      if (message.location().url.endsWith("/favicon.ico")) return;
      errors.console.push(message.text());
    });
    page.on("pageerror", (error) => errors.page.push(error.message));
    last = page;
    const url = new URL(path, base).href;
    const response = await page.goto(url, { waitUntil: "load" });
    if (expectOk && response && response.status() >= 400) throw new Error(`${url} answered ${response.status()} ${response.statusText()}`.trim());
    return page;
  };
  const current = (page) => {
    const found = page ?? last;
    if (!found) throw new UsageError(`check ${check.name} used a page before opening one`);
    return found;
  };
  const errors = (page) => {
    const found = current(page);
    const collected = seen.get(found);
    if (!collected) throw new UsageError(`errors(page): this page was not opened by open() in check ${check.name}`);
    return { console: [...collected.console], page: [...collected.page], all: [...collected.console, ...collected.page] };
  };
  const shot = async (name, page) => {
    const found = current(page);
    const file = join(shotsDir, `${slug(String(name).split(/[\\/]/).pop().replace(/\.png$/i, ""))}.png`);
    if (!resolve(file).startsWith(resolve(screenshotsRoot) + sep)) throw new UsageError(`screenshot ${JSON.stringify(name)} would leave ${screenshotsRoot}`);
    if (usedShots.has(file)) throw new Error(`screenshot name ${JSON.stringify(name)} was already used in check ${check.name}; every screenshot needs its own name`);
    usedShots.add(file);
    mkdirSync(shotsDir, { recursive: true });
    // Headless Chrome on Windows now and then fails one captureScreenshot call; a second try succeeds.
    await found.screenshot({ path: file }).catch(() => found.screenshot({ path: file }));
    screenshots.push(file);
    return file;
  };
  const assertNoErrors = (page) => {
    const { all } = errors(page);
    if (all.length > 0) throw new Error(`the page logged ${all.length} error(s):\n${all.join("\n")}`);
  };

  // `threw` is its own flag: a check may throw undefined, 0 or "", and that is still a failure.
  let threw = false;
  let thrown;
  let timer;
  const interrupted = new Promise((_, reject) => {
    setFail(reject);
    timer = setTimeout(() => reject(new CheckTimeoutError(`check ${check.name} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  interrupted.catch(() => {});
  try {
    await Promise.race([Promise.resolve().then(() => check.run({ target, url: base, open, shot, errors, assertNoErrors, browser })), interrupted]);
  } catch (error) {
    threw = true;
    thrown = error;
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
  const result = { target, name: check.name, ok: !threw, durationMs: Date.now() - started, screenshots };
  if (threw) {
    result.error = describeThrown(thrown);
    log(`FAIL  ${label}\n      ${result.error.split("\n").slice(0, MESSAGE_LINES).join("\n      ")}`);
  } else {
    log(`PASS  ${label}`);
  }
  return result;
}
