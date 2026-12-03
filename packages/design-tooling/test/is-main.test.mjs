// isMain is false, not a crash, when argv[1] is not an existing path; any other failure still propagates.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain } from "../is-main.mjs";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");

it("importing lint.mjs with an argv[1] that does not exist does not throw", () => {
  const script = `import(${JSON.stringify(pathToFileURL(join(pkgDir, "lint.mjs")).href)})`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, "nosuchfile"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

function withArgv1(value, fn) {
  const original = process.argv[1];
  process.argv[1] = value;
  try {
    return fn();
  } finally {
    process.argv[1] = original;
  }
}

it("isMain returns false when argv[1] does not exist", () => {
  assert.equal(withArgv1(join(pkgDir, "nosuchfile"), () => isMain(import.meta.url)), false);
});

it("isMain still throws a non-ENOENT error from realpathSync", () => {
  assert.throws(() => withArgv1("bad\0path", () => isMain(import.meta.url)), (error) => error.code !== "ENOENT" && error.code === "ERR_INVALID_ARG_VALUE");
});
