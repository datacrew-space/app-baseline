import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const fixturePath = join(pkgDir, "test", "fixtures", "server.mjs");

/** A server spec that runs the fixture on the port startServer picks. */
export const fixture = (env = {}) => ({
  command: process.execPath,
  args: [fixturePath, "--port", "{port}"],
  env,
  readyTimeoutMs: 15000,
});

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
};
