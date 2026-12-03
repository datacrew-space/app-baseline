// Killing a process and what it started, by its own pid. Used for servers and for Chrome.
import { spawnSync } from "node:child_process";

const IS_WINDOWS = process.platform === "win32";

/** Send a signal to a POSIX process group. A group that is already gone is fine. */
export function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** Kill a process and everything it started, now. Safe when parts of it are already gone. */
export function killTreeSync(pid) {
  if (pid === undefined) return;
  if (IS_WINDOWS) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    signalGroup(pid, "SIGKILL");
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}
