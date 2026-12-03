// The one owner of every process the harness starts, and of every way the harness can end.
//
// A resource (a server, Chrome) is registered the moment it exists. While anything is registered or a run is
// active, this module listens for SIGINT, SIGTERM and SIGHUP (stop everything, exit 130, 143, 129), for
// unhandledRejection and uncaughtException (fail the running check, or stop everything and exit 1 when none is
// running) and for process 'exit' (kill what is left synchronously, and never let a run that was cut short
// exit 0). Nothing else in the package installs a process handler.
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const FORCE_EXIT_MS = 10000;

/**
 * @typedef {object} Resource
 * @property {string} name
 * @property {() => Promise<void>} stop  Graceful, idempotent.
 * @property {() => void} killSync  Last resort, used when the process is already exiting. Must not throw.
 *
 * @typedef {object} SessionHooks
 * @property {(kind: string, error: unknown) => void} onStray  An unhandled rejection or uncaught exception.
 * @property {(code: number, shuttingDown: boolean) => void} onExit  The process is exiting while the session is still open.
 */

const resources = new Set();
const sessions = new Set();
let installed = false;
let shuttingDown;

const write = (text) => process.stderr.write(`browser-checks: ${text}\n`);
const describe = (error) => (error instanceof Error ? error.stack ?? error.message : String(error));

function killAllSync() {
  for (const resource of resources) resource.killSync();
}

function shutdown(code, reason) {
  if (shuttingDown) {
    // A second signal means "now".
    killAllSync();
    process.exit(code);
  }
  write(`${reason}; stopping ${resources.size} process(es)`);
  process.exitCode = code;
  shuttingDown = (async () => {
    const timer = setTimeout(() => {
      killAllSync();
      process.exit(code);
    }, FORCE_EXIT_MS);
    await Promise.allSettled([...resources].map((resource) => resource.stop()));
    clearTimeout(timer);
    process.exit(code);
  })();
}

const onSignal = (signal) => shutdown(SIGNALS[signal], `received ${signal}`);

function onStray(kind, error) {
  if (sessions.size === 0) {
    write(`${kind}: ${describe(error)}`);
    shutdown(1, kind);
    return;
  }
  for (const session of sessions) session.onStray(kind, error);
}

const onUnhandledRejection = (reason) => onStray("unhandled rejection", reason);
const onUncaughtException = (error) => onStray("uncaught exception", error);

function onExit(code) {
  killAllSync();
  for (const session of sessions) session.onExit(code, Boolean(shuttingDown));
}

function sync() {
  const wanted = resources.size > 0 || sessions.size > 0;
  if (wanted === installed) return;
  installed = wanted;
  const method = wanted ? "on" : "off";
  for (const signal of Object.keys(SIGNALS)) process[method](signal, onSignal);
  process[method]("unhandledRejection", onUnhandledRejection);
  process[method]("uncaughtException", onUncaughtException);
  process[method]("exit", onExit);
}

/** Register a process or browser. Returns the function that releases it once it has been stopped. */
export function register(resource) {
  resources.add(resource);
  sync();
  return () => {
    resources.delete(resource);
    sync();
  };
}

/** Open a run: strays and an early exit are reported to `hooks` while it is open. Returns the closer. */
export function beginSession(hooks) {
  sessions.add(hooks);
  sync();
  return () => {
    sessions.delete(hooks);
    sync();
  };
}

/** Stop every resource registered in this process, in parallel. Never rejects. */
export async function stopAll() {
  await Promise.allSettled([...resources].map((resource) => resource.stop()));
}
