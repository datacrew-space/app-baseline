// Who owns the processes the harness starts, and every way a run can end.
//
// A Session belongs to one runChecks call. It owns the servers it started and its Chrome, the stray errors that
// reach it, and its final outcome (`failures`). A server the caller made with startServer is "loose": no session owns
// it and only the caller (or a signal, or the process exiting) stops it.
//
// The process-wide handlers (SIGINT, SIGTERM, SIGHUP, unhandledRejection, uncaughtException, beforeExit, exit) are
// installed while at least one session, guard or loose server is open, and removed after. Only they may touch
// everything: a signal or the exit stops every resource; a stray error goes to the session it came from (found with
// AsyncLocalStorage) or, when that is unknown, to every open session. Nothing else in the package installs one.
import { AsyncLocalStorage } from "node:async_hooks";
import { inspect } from "node:util";
import { StrayError, TeardownError } from "./errors.mjs";

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const FORCE_EXIT_MS = 10000;
const SETTLE_MS = 25;

/** Default time limit for one stop or close, and for waiting for a launch that was abandoned. */
export const DEFAULT_TEARDOWN_MS = 10000;

/**
 * @typedef {object} Resource
 * @property {string} name
 * @property {() => Promise<void>} stop  Graceful, idempotent.
 * @property {() => void} killSync  Last resort: kill by process id. Used when stop times out and when the process exits.
 *
 * @typedef {object} Owner
 * @property {(resource: Resource) => () => void} register  Returns the function that releases it.
 * @property {boolean} closed  True once the owner stopped everything and will stop a late arrival at once.
 */

const sessions = new Set();
const guards = new Set();
const loose = new Set();
const attribution = new AsyncLocalStorage();
let installed = false;
let shuttingDown;
let naturalEnd = false;

const write = (text) => process.stderr.write(`browser-checks: ${text}\n`);
export const describe = (error) => (error instanceof Error ? error.stack ?? error.message : inspect(error));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `action` with a time limit. Never rejects: resolves to the error when the action throws (also synchronously),
 * rejects or runs out of time, and to undefined when it finished.
 */
export async function limited(action, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TeardownError(`${what} did not finish within ${ms} ms`)), ms);
  });
  try {
    await Promise.race([(async () => action())(), timeout]);
    return undefined;
  } catch (error) {
    return error;
  } finally {
    clearTimeout(timer);
  }
}

/** Let the macrotasks that deliver unhandled rejections and short timers run while the caller still owns them. */
export async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await sleep(SETTLE_MS);
}

const allResources = () => [...loose, ...[...sessions].flatMap((session) => [...session.resources])];

function killQuietly(resource) {
  try {
    resource.killSync();
  } catch (error) {
    write(`could not kill ${resource.name}: ${describe(error)}`);
  }
}

function killAllSync() {
  for (const resource of allResources()) killQuietly(resource);
}

function shutdown(code, reason) {
  if (shuttingDown) {
    // A second signal means "now".
    killAllSync();
    process.exit(code);
  }
  const resources = allResources();
  write(`${reason}; stopping ${resources.length} process(es)`);
  process.exitCode = code;
  shuttingDown = (async () => {
    const timer = setTimeout(() => {
      killAllSync();
      process.exit(code);
    }, FORCE_EXIT_MS);
    await Promise.all(
      resources.map(async (resource) => {
        const error = await limited(() => resource.stop(), FORCE_EXIT_MS, `stopping ${resource.name}`);
        if (error) {
          write(`${resource.name}: ${describe(error)}`);
          killQuietly(resource);
        }
      }),
    );
    clearTimeout(timer);
    process.exit(code);
  })();
}

const onSignal = (signal) => shutdown(SIGNALS[signal], `received ${signal}`);

function onStray(kind, error) {
  const store = attribution.getStore();
  // A stray that carries its run belongs to that run alone. One that does not (a timer created before the run, or a
  // Node that lost the context) goes to every open session: never swallowed, at the price of failing an innocent run.
  const targets = store ? (sessions.has(store.session) ? [store.session] : []) : [...sessions];
  if (targets.length > 0) {
    for (const session of targets) session.receive(kind, error, store?.check);
    return;
  }
  const text = `${kind}${store ? " from a run that had already finished" : ""}: ${describe(error)}`;
  write(text);
  if (guards.size > 0 || sessions.size > 0) {
    for (const guard of guards) guard.failures.push(text);
    process.exitCode = 1;
    return;
  }
  shutdown(1, kind);
}

const onUnhandledRejection = (reason) => onStray("unhandled rejection", reason);
const onUncaughtException = (error) => onStray("uncaught exception", error);
const onBeforeExit = () => {
  naturalEnd = true;
};

function onExit(code) {
  killAllSync();
  // One message is enough: the open run knows more about where the process was than the guard does.
  if (sessions.size > 0) for (const session of sessions) session.exited(code);
  else for (const guard of guards) guard.exited(code);
}

/** Say that process.exit was called mid-run, and never let that be a pass. */
function reportExit(code, doing) {
  if (shuttingDown) return;
  write(`process.exit(${code}) was called while ${doing}`);
  if (code === 0) process.exitCode = 1;
}

function sync() {
  const wanted = sessions.size > 0 || guards.size > 0 || loose.size > 0;
  if (wanted === installed) return;
  installed = wanted;
  const method = wanted ? "on" : "off";
  if (wanted) naturalEnd = false;
  for (const signal of Object.keys(SIGNALS)) process[method](signal, onSignal);
  process[method]("unhandledRejection", onUnhandledRejection);
  process[method]("uncaughtException", onUncaughtException);
  process[method]("beforeExit", onBeforeExit);
  process[method]("exit", onExit);
}

/** The owner of servers made by the caller's own startServer: nobody stops them but the caller, a signal or the exit. */
export const looseOwner = {
  closed: false,
  register(resource) {
    loose.add(resource);
    sync();
    return () => {
      loose.delete(resource);
      sync();
    };
  },
};

/**
 * Holds the handlers for a whole command, so a stray error or process.exit outside any run (while a checks file loads,
 * or from a timer after the run) is still reported and still exits non-zero.
 */
class Guard {
  failures = [];

  constructor(phase) {
    this.phase = phase;
    this.finished = false;
  }

  exited(code) {
    // The loop running dry emits beforeExit first; an explicit process.exit does not.
    if (this.finished && naturalEnd) return;
    reportExit(code, this.phase);
  }

  release() {
    guards.delete(this);
    sync();
  }
}

export function guardProcess(phase) {
  const guard = new Guard(phase);
  guards.add(guard);
  sync();
  return guard;
}

/**
 * End the process with the exit code it has by then, when it is still alive after `ms`: something a check or a server
 * left running must not hang the command. A process with nothing left to do ends by itself, sooner.
 */
export function endWithin(guard, ms) {
  setTimeout(() => {
    // A signal is stopping everything, with its own limit.
    if (shuttingDown) return;
    write(`something the checks file started is still running ${ms} ms after the run; ending the process`);
    guard.release();
    killAllSync();
    process.exit();
  }, ms).unref();
}

/** One run's resources, strays and outcome. */
export class Session {
  /** @type {Set<Resource>} */
  resources = new Set();
  /** Problems that belong to no check. They make the run fail. @type {Error[]} */
  failures = [];
  /** The check that is running, or whose outcome is not settled yet: `{ label, strays, interrupt }`. */
  current = undefined;
  phase = "the run was being set up";
  #pending = new Set();
  #stopped = false;
  #abort;
  /** Rejects with the first stray error that belongs to no check, so a wait in setup can end. */
  aborted = new Promise((_, reject) => {
    this.#abort = reject;
  });

  constructor({ teardownTimeoutMs = DEFAULT_TEARDOWN_MS } = {}) {
    this.teardownTimeoutMs = teardownTimeoutMs;
    this.aborted.catch(() => {});
  }

  /** True once teardown began: a resource that turns up now is stopped at once. */
  get closed() {
    return this.#stopped;
  }

  /** @param {Resource} resource */
  register(resource) {
    if (this.#stopped) {
      this.#stopLate(resource);
      return () => {};
    }
    this.resources.add(resource);
    return () => {
      this.resources.delete(resource);
    };
  }

  async #stopLate(resource) {
    const error = await limited(() => resource.stop(), this.teardownTimeoutMs, `stopping ${resource.name}`);
    if (!error) return;
    killQuietly(resource);
    write(`${resource.name}, which turned up after the run ended: ${describe(error)}`);
  }

  /** Wait for `promise` unless the run is aborted first. Teardown still waits for it, within a time limit. */
  guard(promise) {
    this.#pending.add(promise);
    const forget = () => this.#pending.delete(promise);
    promise.then(forget, forget);
    return Promise.race([promise, this.aborted]);
  }

  /** A stray error reached this session. `check` is the check it was raised under (undefined: not known). */
  receive(kind, error, check) {
    const text = `${kind}: ${describe(error)}`;
    const running = this.current;
    if (running && (check === undefined || check === running)) {
      const failure = new StrayError(text);
      running.strays.push(failure);
      running.interrupt(failure);
      return;
    }
    const where = check ? ` (raised by check ${check.label}, which had already finished)` : "";
    const failure = new StrayError(`${text}${where}`);
    this.failures.push(failure);
    this.#abort(failure);
  }

  exited(code) {
    reportExit(code, this.current ? `check ${this.current.label} ran` : this.phase);
  }

  /** Record a problem that belongs to no check. */
  fail(error) {
    this.failures.push(error);
  }

  beginCheck(label, interrupt) {
    this.current = { label, strays: [], interrupt };
    return this.current;
  }

  endCheck() {
    this.current = undefined;
  }

  /** Run `fn` so that errors it leaves behind are attributed to `check` (null: to the run, not to a check). */
  attribute(check, fn) {
    return attribution.run({ session: this, check }, fn);
  }

  /** Close something that belongs to a check; a failure or a timeout makes the run fail. */
  async closeWithLimit(action, what) {
    const error = await limited(action, this.teardownTimeoutMs, what);
    if (error) this.fail(new TeardownError(`${what} failed: ${describe(error)}`, { cause: error }));
  }

  /**
   * Stop everything this session started, every resource attempted, each with a time limit. A resource that fails or
   * does not stop in time is killed by its process id, and the failure makes the run fail.
   */
  async teardown() {
    this.phase = "the run was being torn down";
    // Something may still be launching because setup was abandoned; it registers itself when it arrives.
    const waiting = await limited(() => Promise.allSettled([...this.#pending]), this.teardownTimeoutMs, "waiting for a launch that was abandoned");
    if (waiting) this.fail(waiting);
    this.#stopped = true;
    await Promise.all(
      [...this.resources].map(async (resource) => {
        const error = await limited(() => resource.stop(), this.teardownTimeoutMs, `stopping ${resource.name}`);
        if (!error) return;
        killQuietly(resource);
        this.resources.delete(resource);
        this.fail(new TeardownError(`stopping ${resource.name} failed: ${describe(error)}`, { cause: error }));
      }),
    );
  }

  /** Let stray errors from teardown arrive while the handlers are still on, then take the handlers off. */
  async finish() {
    await settle();
    sessions.delete(this);
    sync();
  }
}

/** Open a session: the handlers are on from now until `finish()`. */
export function openSession(options) {
  const session = new Session(options);
  sessions.add(session);
  sync();
  return session;
}
