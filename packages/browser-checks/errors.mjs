/** Base class for failures of the harness itself (setup, usage), as opposed to a failing check. */
export class BrowserChecksError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The caller gave the harness something it cannot run: no checks, a duplicate name, an unknown server. */
export class UsageError extends BrowserChecksError {}

/** The app's server could not be brought up. */
export class ServerStartError extends BrowserChecksError {}

/** The server process ended before it answered. */
export class ServerExitedError extends ServerStartError {}

/** The server process kept running but its URL never answered within the timeout. */
export class ServerTimeoutError extends ServerStartError {}

/** Chrome could not be launched. */
export class BrowserLaunchError extends BrowserChecksError {}

/** A check ran longer than its timeout. */
export class CheckTimeoutError extends BrowserChecksError {}

/** An unhandled rejection or uncaught exception, attributed to the check that was running. */
export class StrayError extends BrowserChecksError {}

/** The checks file could not be loaded. */
export class ChecksFileError extends BrowserChecksError {}

/** A stop or close failed or ran out of time. The resource was killed by its process id when that was possible. */
export class TeardownError extends BrowserChecksError {}

/**
 * The run ended with a problem that belongs to no check: a stray error after the last check or during teardown, a
 * resource that would not stop, or a stray error while setting up. `results` holds what the checks reported before that.
 */
export class RunFailedError extends BrowserChecksError {
  /**
   * @param {string} message
   * @param {{ results: import("./runner.mjs").CheckResult[], failures: Error[], cause?: unknown }} details
   */
  constructor(message, { results, failures, cause }) {
    super(message, cause === undefined ? undefined : { cause });
    this.results = results;
    this.failures = failures;
  }
}
