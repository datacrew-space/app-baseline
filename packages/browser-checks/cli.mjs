#!/usr/bin/env node
// browser-checks <checks-file.mjs> [--only name]... [--screenshots dir]
// Exit 0: every check passed. 1: a check failed. 2: usage or setup error (bad file, server or Chrome did not start).
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { BrowserChecksError, ChecksFileError } from "./errors.mjs";
import { isMain } from "./is-main.mjs";
import { runChecks } from "./runner.mjs";

const USAGE = `Usage: browser-checks <checks-file.mjs> [--only <name>]... [--screenshots <dir>]

The checks file exports: checks (required), server or servers (+ targets), and optionally screenshotsDir,
checkTimeoutMs, chromePath and launchArgs.
Exit codes: 0 all checks passed, 1 a check failed, 2 usage or setup error.`;

/** A relative `cwd` in a checks file means "next to the checks file", whatever folder the command runs in. */
function anchorCwd(server, folder) {
  if (!server || typeof server.cwd !== "string") return server;
  return { ...server, cwd: resolve(folder, server.cwd) };
}

export async function main(argv, { out = console.log, err = console.error } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { only: { type: "string", multiple: true }, screenshots: { type: "string" }, help: { type: "boolean", short: "h" } } });
  } catch (error) {
    err(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help) {
    out(USAGE);
    return 0;
  }
  if (parsed.positionals.length !== 1) {
    err(USAGE);
    return 2;
  }
  try {
    const file = resolve(parsed.positionals[0]);
    let spec;
    try {
      spec = await import(pathToFileURL(file).href);
    } catch (error) {
      throw new ChecksFileError(existsSync(file) ? `could not load ${file}: ${error.stack ?? error}` : `checks file not found: ${file}`, { cause: error });
    }
    const results = await runChecks({
      server: anchorCwd(spec.server, dirname(file)),
      servers: spec.servers && Object.fromEntries(Object.entries(spec.servers).map(([key, server]) => [key, anchorCwd(server, dirname(file))])),
      targets: spec.targets,
      checks: spec.checks,
      screenshotsDir: parsed.values.screenshots ?? spec.screenshotsDir,
      only: parsed.values.only,
      checkTimeoutMs: spec.checkTimeoutMs,
      chromePath: spec.chromePath,
      launchArgs: spec.launchArgs,
      log: out,
    });
    const failed = results.filter((result) => !result.ok).length;
    out(`${results.length - failed} passed, ${failed} failed`);
    return failed > 0 ? 1 : 0;
  } catch (error) {
    if (error instanceof BrowserChecksError) {
      err(`browser-checks: ${error.message}`);
      return 2;
    }
    // Anything else is a bug in the harness or in the checks file's own code; exit 2, never 1, which means "a check failed".
    err(`browser-checks: unexpected ${error?.stack ?? error}`);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
