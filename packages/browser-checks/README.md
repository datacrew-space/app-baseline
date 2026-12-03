# @datacrew-space/browser-checks

Run named checks against your app's own dev server in a real Chrome, and keep screenshots. Plain ESM, Node 22.12 or newer,
one dependency (`playwright-core`). It needs a Chrome install, or `CHROME_PATH` pointing at Chrome or Chromium.

## Command

```
browser-checks <checks-file.mjs> [--only <name>]... [--screenshots <dir>]
```

| Exit | Meaning |
| ---- | ------- |
| 0 | every check passed |
| 1 | a check failed (the later checks still ran), or the run failed outside any check: a stray error after the last check, a server or Chrome that would not stop |
| 2 | usage or setup error: the checks file did not load, a duplicate check name, a `--only` name that matches nothing, the server or Chrome did not start |
| 129, 130, 143 | the command received SIGHUP, SIGINT or SIGTERM; Chrome and the servers were stopped first |

A checks file exports `checks`, a server (`server`, or `servers` plus `targets`), and optionally `screenshotsDir`,
`checkTimeoutMs`, `teardownTimeoutMs`, `chromePath` and `launchArgs`. A relative `cwd` in a server is relative to the checks file's folder.

```js
export const server = { command: "npm", args: ["run", "dev", "--", "--port", "{port}"] };

export const checks = [
  {
    name: "home-renders",
    run: async ({ open, shot, assertNoErrors }) => {
      const page = await open();
      await page.waitForSelector('[data-hydrated="true"]');
      await page.click("button");
      assertNoErrors(page);
      await shot("home", page);
    },
  },
];
```

## Servers

`startServer({ command, args, cwd, env, host, path, readyTimeoutMs, shell })` picks a free port, runs your command with
`PORT` set (always the port picked, whatever `env` says) and `{port}` and `{host}` replaced in `args`, and waits until the
URL answers with a status below 500. A 404 counts as answering; a 5xx does not.

- **Host.** The URL uses `localhost` unless you set `host`. Chrome and Node try both IPv4 and IPv6 for `localhost`, so it
  works for an app that listens on either (the default `next dev` and `vite` included). The port is chosen only if it is
  free on both. An IPv6 literal such as `::1` is put in brackets in the URL.
- **Arguments** reach the program as they are, spaces and shell characters included. No shell is used, except for a
  Windows `.cmd` or `.bat` command (`npm`, `npx`, `pnpm`, `yarn`), which only `cmd.exe` can start, or when you set
  `shell: true`. Then each argument is quoted. `cmd.exe` cannot carry `"` or `%` in an argument, so those raise `UsageError`.
- **Stopping.** `stop()` ends the whole process tree: `taskkill /T` on Windows, the process group on POSIX (SIGTERM, then
  SIGKILL after two seconds, also for children whose leader already exited). On Windows a child whose parent already
  exited cannot be found any more.
- **Failures.** A server that exits before it is ready, or that something else answers for, raises `ServerExitedError`;
  one that never answers in time raises `ServerTimeoutError`. Both carry the tail of the server's output, so keep secrets
  out of what your dev server prints.
- `{ start: async () => ({ url, stop }) }` starts it your own way; the run stops what it returns.
- `startServer` returns a server you own. Pass it as `server` (or in `servers`) and `runChecks` leaves it running.

## Targets

Run the same checks against several targets, for example the app standalone and under a path prefix:

```js
export const servers = { app: { command: "node", args: ["server.mjs", "{port}"] } };
export const targets = [
  { name: "standalone", server: "app" },
  { name: "prefixed", server: "app", path: "/base/" },
];
```

A target's `path` is resolved against the server URL and always ends in `/`, so `open("items/1")` stays under the prefix.
Results and screenshots are labelled by target.

## Check context

`{ target, url, open(path?, options?), shot(name, page?), errors(page?), assertNoErrors(page?), browser }`.

- `open` makes a fresh browser context per page, resolves `path` against the target URL, and throws when the page answers
  4xx or 5xx unless you pass `{ expectOk: false }`. Other options are Playwright context options. Every context is closed
  when the check ends, whether it passed, failed or timed out.
- `errors(page)` returns the console errors and uncaught page errors seen on a page that `open` made (a missing
  `/favicon.ico` is not counted). It raises `UsageError` for any other page.
- `shot(name)` writes `<screenshotsDir>/<target>/<check>/<name>.png`, retrying once if Chrome fails the capture. Names are
  made safe for a file name and cannot leave `screenshotsDir`. Using a name twice in one check fails the check rather than
  overwriting; names that differ only by letter case count as the same name. Two targets or checks whose names become the same file name once made safe are refused. A later run
  overwrites the files of the earlier run.

## Failures, timeouts, and how a run ends

- A check fails if it throws anything, including `undefined`, `0` or an empty string.
- A check that runs longer than its timeout (`timeoutMs` on the check, else `checkTimeoutMs` on the run, else 60 seconds)
  fails by name, its pages are closed, and the next check runs. JavaScript that never yields (a tight loop) cannot be
  interrupted.
- **Stray errors.** An unhandled rejection or uncaught exception fails the check it belongs to. A check's outcome is decided
  only after its body returned, its pages were closed and a short settling turn passed, so an un-awaited Playwright call
  that closing the page rejects fails that check, not the next one. Errors are matched to their check with
  `AsyncLocalStorage`, so a timer a check started is blamed on that check even when it fires later. A stray error that
  belongs to no check (it fired after the check's outcome, after the last check, during setup or teardown) fails the run:
  the command exits 1 with the error printed, and `runChecks` rejects with `RunFailedError`, which carries `results`.
- **Late timers.** After the last check the run waits 150 ms with its handlers on, and the command keeps them on until the
  process ends. A timer that fires later than that, when nothing else would keep the process alive, cannot be caught by
  anything: Node has ended the process by then. Anything that fires while the process lives is reported, also after the
  results were printed, and turns the exit code into 1.
- **Video.** Recording video (`recordVideo`) needs Playwright's ffmpeg: run `npx playwright-core install ffmpeg` once.
- **Leftover work.** Work still running 2 seconds after the results (a polling loop, an interval, a server that would not
  stop) does not hang the command: it prints a message and ends with the exit code it has by then.
- `process.exit()` while a run is open, while the checks file loads, or from a timer a check left behind cannot exit 0: the
  process exits non-zero with a message, and Chrome and the servers are killed.
- SIGINT, SIGTERM and SIGHUP stop Chrome and every server (also one that is still starting), then exit 130, 143 or 129.
  A second signal kills at once.
- **Stopping has a time limit.** Every stop and close (a server, Chrome, a browser context) runs with a limit
  (`teardownTimeoutMs`, default 10 s). One that throws, rejects or does not finish is printed, makes the run fail, and does not
  keep the others from being stopped; Chrome is killed by its own process id when it does not close. A launch or start that a
  stray error abandoned is waited for within the same limit and stopped when it arrives, later still if it comes later.

**Ownership.** A run owns only what it started: the servers it started from `command` or `start`, and its own Chrome.
Parallel `runChecks` calls do not stop each other's. A server you started with `startServer` (or any `{ url }` or handle
passed as `server`) is yours: `runChecks` uses it and never stops it, so the same handle works in several runs. The
process-wide handlers (signals, `unhandledRejection`, `uncaughtException`, `beforeExit`, `exit`) are installed while any run
or any server of yours is open and removed afterwards. Only they may touch everything: a signal or the process exiting
stops every resource of every run. When a stray error cannot be matched to a run, every open run fails.

One module (`lifecycle.mjs`) owns all of this; nothing else in the package installs a process handler. Windows has no
SIGTERM or SIGHUP delivery to a child, so those paths are tested on Linux only.

## API

`runChecks({ server | servers, targets, checks, screenshotsDir, only, checkTimeoutMs, teardownTimeoutMs, chromePath, launchArgs, log })`
resolves `[{ target, name, ok, error, durationMs, screenshots }]`. It throws `UsageError`, `ServerStartError` or
`BrowserLaunchError` (all `BrowserChecksError`) for setup problems, and `RunFailedError` (with `results` and `failures`) for a
problem outside any check. `only` takes a name or a list; every name must match
a check.

## Tests

`npm test` runs the package's own tests against a small fixture server in real Chrome. `npm run test:apps` installs Next 16
and Vite 8 from the registry and runs real `next dev`, `next start` and `vite` with their default commands, at the root and
under a base path.
