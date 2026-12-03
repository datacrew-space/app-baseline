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
| 1 | a check failed (the later checks still ran) |
| 2 | usage or setup error: the checks file did not load, a duplicate check name, a `--only` name that matches nothing, the server or Chrome did not start |
| 129, 130, 143 | the command received SIGHUP, SIGINT or SIGTERM; Chrome and the servers were stopped first |

A checks file exports `checks`, a server (`server`, or `servers` plus `targets`), and optionally `screenshotsDir`,
`checkTimeoutMs`, `chromePath` and `launchArgs`. A relative `cwd` in a server is relative to the checks file's folder.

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
- `{ start: async () => ({ url, stop }) }` starts it your own way.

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
  overwriting. Two targets or checks whose names become the same file name once made safe are refused. A later run
  overwrites the files of the earlier run.

## Failures, timeouts, and how a run ends

- A check fails if it throws anything, including `undefined`, `0` or an empty string.
- A check that runs longer than its timeout (`timeoutMs` on the check, else `checkTimeoutMs` on the run, else 60 seconds)
  fails by name, its pages are closed, and the next check runs. JavaScript that never yields (a tight loop) cannot be
  interrupted.
- An unhandled rejection or uncaught exception while a check runs fails that check by name; later checks still run.
- `process.exit()` inside a check cannot exit 0: the process exits non-zero, and Chrome and the servers are killed.
- SIGINT, SIGTERM and SIGHUP stop Chrome and every server (also one that is still starting), then exit 130, 143 or 129.
  A second signal kills at once.

One module (`lifecycle.mjs`) owns all of this: a process is registered the moment it is spawned and nothing else in the
package installs a process handler. Windows has no SIGTERM or SIGHUP delivery to a child, so those paths are tested on
Linux only.

## API

`runChecks({ server | servers, targets, checks, screenshotsDir, only, checkTimeoutMs, chromePath, launchArgs, log })`
resolves `[{ target, name, ok, error, durationMs, screenshots }]`. It throws `UsageError`, `ServerStartError` or
`BrowserLaunchError` (all `BrowserChecksError`) for setup problems. `only` takes a name or a list; every name must match
a check.

## Tests

`npm test` runs the package's own tests against a small fixture server in real Chrome. `npm run test:apps` installs Next 16
and Vite 8 from the registry and runs real `next dev`, `next start` and `vite` with their default commands, at the root and
under a base path.
