// Launch Chrome and learn its process id, so it can be killed by that id when closing it fails.
import { chromium } from "playwright-core";
import { BrowserLaunchError } from "./errors.mjs";
import { killTreeSync } from "./process-tree.mjs";

/**
 * The resource that owns a launched Chrome. `getPid` returns its process id, or undefined while that is not known yet.
 * @param {{ close(): Promise<void> }} browser
 * @param {() => (number | undefined)} getPid
 * @returns {import("./lifecycle.mjs").Resource}
 */
export function chromeResource(browser, getPid) {
  return { name: "Chrome", stop: () => browser.close(), killSync: () => killTreeSync(getPid()) };
}

/** The process id of the browser process, from Chrome itself. */
async function browserPid(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const main = processInfo.find((info) => info.type === "browser");
  if (!main) throw new Error("Chrome did not report its browser process");
  return main.id;
}

/**
 * Launch headless Chrome for `owner`. It is registered as soon as Playwright hands it over. When the owner has closed by
 * then, Chrome is stopped at once and this rejects. Until then Playwright kills it when the process exits.
 *
 * `launch`, not `launchServer` with `connect`: over a connection Playwright swallows an error thrown in a page event
 * handler, so a failing check passes, and downloads and videos have no local path.
 * @param {{ chromePath?: string, launchArgs?: string[] }} options
 * @param {import("./lifecycle.mjs").Owner} owner
 * @returns {Promise<import("playwright-core").Browser>}
 */
export async function launchChrome({ chromePath, launchArgs = [] }, owner) {
  let browser;
  try {
    browser = await chromium.launch({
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
  let pid;
  owner.register(chromeResource(browser, () => pid));
  if (owner.closed) throw new BrowserLaunchError("the run ended while Chrome was launching; it was stopped");
  try {
    pid = await browserPid(browser);
  } catch (error) {
    throw new BrowserLaunchError(`could not read the process id of the Chrome that was launched: ${error.message}`, { cause: error });
  }
  return browser;
}
