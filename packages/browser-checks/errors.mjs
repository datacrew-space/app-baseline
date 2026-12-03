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
