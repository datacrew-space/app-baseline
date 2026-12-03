// True when the module at `moduleUrl` is the script node was started with. npm links bins as symlinks on
// Linux and macOS, so process.argv[1] may be the link; compare real paths, not the paths as given.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isMain(moduleUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  let entryPath;
  try {
    entryPath = realpathSync(entry);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  return entryPath === realpathSync(fileURLToPath(moduleUrl));
}
