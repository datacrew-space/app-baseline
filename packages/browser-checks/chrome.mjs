// Launch Chrome as a browser server we hold the process of, so it can be killed by its own pid when closing it fails.
import { chromium } from "playwright-core";
import { BrowserLaunchError } from "./errors.mjs";
import { killTreeSync } from "./process-tree.mjs";

/**
 * The resource that owns a launched Chrome. `getBrowser` returns the connected Browser, or undefined before it connected.
 * `stop` closes the browser, then the server; `killSync` kills the process tree by pid.
 * @param {{ process(): { pid?: number }, close(): Promise<void> }} server
 * @param {() => ({ close(): Promise<void> } | undefined)} getBrowser
 * @returns {import("./lifecycle.mjs").Resource}
 */
export function chromeResource(server, getBrowser) {
  return {
    name: "Chrome",
    stop: async () => {
      try {
        await getBrowser()?.close();
      } finally {
        await server.close();
      }
    },
    killSync: () => killTreeSync(server.process().pid),
  };
}

/**
 * Launch headless Chrome for `owner` and connect to it. The process is registered the moment it exists. When the owner
 * has closed by then, Chrome is stopped at once and this rejects.
 * @param {{ chromePath?: string, launchArgs?: string[] }} options
 * @param {import("./lifecycle.mjs").Owner} owner
 * @returns {Promise<import("playwright-core").Browser>}
 */
export async function launchChrome({ chromePath, launchArgs = [] }, owner) {
  let server;
  try {
    server = await chromium.launchServer({
      headless: true,
      ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }),
      // This package owns the signals (see lifecycle.mjs); Playwright's own handlers would exit before the servers stop.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      args: ["--autoplay-policy=no-user-gesture-required", ...launchArgs],
    });
  } catch (error) {
    throw new BrowserLaunchError(`could not launch Chrome${chromePath ? ` from ${chromePath}` : ""} (set CHROME_PATH to a Chrome or Chromium executable): ${error.message}`, { cause: error });
  }
  let browser;
  owner.register(chromeResource(server, () => browser));
  if (owner.closed) throw new BrowserLaunchError("the run ended while Chrome was launching; it was stopped");
  try {
    browser = await chromium.connect(server.wsEndpoint());
  } catch (error) {
    throw new BrowserLaunchError(`could not connect to the Chrome that was launched: ${error.message}`, { cause: error });
  }
  return browser;
}
