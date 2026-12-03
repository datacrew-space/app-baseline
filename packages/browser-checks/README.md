# @datacrew-space/browser-checks

Run named checks against your app's own dev server in a real Chrome, and keep screenshots. Plain ESM, Node 22.12 or newer,
one dependency (`playwright-core`). It needs a Chrome install, or `CHROME_PATH` pointing at Chrome or Chromium.

## Command

```
browser-checks <checks-file.mjs> [--only <name>]... [--screenshots <dir>]
```

Exit 0 when every check passes, 1 when any check fails (later checks still run), 2 for a usage or setup error
(bad file, duplicate check name, `--only` matching nothing, server or Chrome did not start).

A checks file exports `checks`, a server (`server`, or `servers` plus `targets`) and optionally `screenshotsDir`:

```js
export const server = { command: "npm", args: ["run", "dev", "--", "--port", "{port}"], shell: true };

export const checks = [
  {
    name: "home-renders",
    run: async ({ open, shot, assertNoErrors }) => {
      const page = await open();
      await page.getByRole("heading").first().waitFor();
      assertNoErrors(page);
      await shot("home", page);
    },
  },
];
```

## Servers

`startServer({ command, args, cwd, env, path, readyTimeoutMs, shell })` picks a free port on 127.0.0.1, runs your command
with `PORT` set and `{port}` replaced in `args`, and waits until the URL answers. `stop()` kills the whole process tree.
A server that exits early or never answers raises `ServerExitedError` or `ServerTimeoutError` with the tail of its output.
`{ start: async () => ({ url, stop }) }` starts it your own way.

## Targets

Run the same checks against several targets, for example the app standalone and under a path prefix:

```js
export const servers = { app: { command: "node", args: ["server.mjs", "{port}"] } };
export const targets = [
  { name: "standalone", server: "app" },
  { name: "prefixed", server: "app", path: "/base/" },
];
```

Results and screenshots are labelled by target (`screenshots/<target>/<name>.png`).

## Check context

`{ target, url, open(path?, contextOptions?), shot(name, page?), errors(page?), assertNoErrors(page?), browser }`.
`open` makes a fresh browser context per page and resolves `path` against the target URL. `errors` returns the console
errors and uncaught page errors seen on a page. A failed screenshot is retried once.

## API

`runChecks({ server | servers, targets, checks, screenshotsDir, only, chromePath, launchArgs, log, handleSignals })`
resolves `[{ target, name, ok, error, durationMs, screenshots }]`. It throws `UsageError`, `ServerStartError` or
`BrowserLaunchError` (all `BrowserChecksError`) for setup problems, and always closes Chrome and the servers, including
on SIGINT.
