#!/usr/bin/env node
// Produce a design system's images from its asset manifest through an image service, and record
// where each one came from.
//
//   node assets.mjs <assets.json> [--service comfyui|fake] [--base-url URL] [--timeout-seconds N]
//
// Full usage, the manifest schema and the manual live-run steps: docs/assets.md.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import { ComfyuiImageService, DEFAULT_TIMEOUT_MS, KEY_VARIABLE } from "./image-service/comfyui.mjs";
import { ImageServiceError } from "./image-service/errors.mjs";
import { FakeImageService } from "./image-service/fake.mjs";

export class ManifestInvalid extends Error {
  constructor(problems) {
    super(problems.join("\n"));
    this.name = "ManifestInvalid";
    this.problems = problems;
  }
}
export class LockCorrupt extends Error {
  name = "LockCorrupt";
}
export class ImageDecodeError extends Error {
  name = "ImageDecodeError";
}

const REQUIRED = ["id", "purpose", "width", "height", "prompt", "seed", "checkpoint", "output"];
const OPTIONAL = ["negativePrompt", "workflow", "pipeline", "tone"];
// The values comfyui-server documents for GenerateImageRequest.pipeline ("sd" for SD/SDXL, "flux" for FLUX UNETs).
export const PIPELINES = ["sd", "flux"];
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** Check every entry and return them. Throws ManifestInvalid listing each problem with the entry's id. */
export function validateManifest(manifest) {
  const problems = [];
  if (manifest === null || typeof manifest !== "object" || !Array.isArray(manifest.assets) || manifest.assets.length === 0) {
    throw new ManifestInvalid(['The manifest must be an object with a non-empty "assets" array.']);
  }
  const ids = new Map();
  const outputs = new Map();
  manifest.assets.forEach((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      problems.push(`Entry #${index + 1}: must be an object.`);
      return;
    }
    const label = typeof entry.id === "string" && entry.id !== "" ? `"${entry.id}"` : `Entry #${index + 1}`;
    const bad = (reason) => problems.push(`${label}: ${reason}`);
    for (const field of REQUIRED) if (entry[field] === undefined) bad(`${field} is required.`);
    for (const field of Object.keys(entry)) {
      if (!REQUIRED.includes(field) && !OPTIONAL.includes(field)) bad(`unknown field "${field}".`);
    }
    if (entry.id !== undefined) {
      if (typeof entry.id !== "string" || !ID.test(entry.id)) bad("id must be lower-case words joined by hyphens.");
      else if (ids.has(entry.id)) bad(`appears twice (entries #${ids.get(entry.id)} and #${index + 1}).`);
      else ids.set(entry.id, index + 1);
    }
    if (entry.purpose !== undefined && !isText(entry.purpose)) bad("purpose must be a non-empty string.");
    if (entry.prompt !== undefined && !isText(entry.prompt)) bad("prompt must be a non-empty string.");
    if (entry.checkpoint !== undefined && !isText(entry.checkpoint)) bad("checkpoint must be a non-empty string.");
    if (entry.negativePrompt !== undefined && typeof entry.negativePrompt !== "string") bad("negativePrompt must be a string.");
    if (entry.workflow !== undefined && !isText(entry.workflow)) bad("workflow must be a non-empty string.");
    if (entry.pipeline !== undefined && !PIPELINES.includes(entry.pipeline)) bad(`pipeline must be one of ${PIPELINES.map((p) => `"${p}"`).join(", ")} when present.`);
    if (entry.width !== undefined && !isInt(entry.width, 64, 4096)) bad("width must be an integer from 64 to 4096.");
    if (entry.height !== undefined && !isInt(entry.height, 64, 4096)) bad("height must be an integer from 64 to 4096.");
    if (entry.seed !== undefined && !isInt(entry.seed, 0, Number.MAX_SAFE_INTEGER)) {
      bad("seed must be a non-negative integer (-1 means random, which cannot be reproduced).");
    }
    if (entry.tone !== undefined && entry.tone !== "duotone") bad('tone must be "duotone" when present.');
    if (entry.output !== undefined) {
      const problem = outputProblem(entry.output);
      if (problem) bad(`output ${problem}`);
      else if (outputs.has(entry.output)) bad(`output "${entry.output}" is already used by "${outputs.get(entry.output)}".`);
      else outputs.set(entry.output, entry.id);
    }
  });
  if (problems.length > 0) throw new ManifestInvalid(problems);
  return manifest.assets;
}

function outputProblem(output) {
  if (typeof output !== "string" || output === "") return "must be a non-empty path.";
  if (output.includes("\\") || path.posix.isAbsolute(output) || /^[A-Za-z]:/.test(output)) return "must be a relative path with forward slashes, not absolute.";
  if (output.split("/").includes("..")) return "must stay inside the manifest's folder (no `..`).";
  if (!output.endsWith(".png")) return "must end in .png.";
  return null;
}

/** The key sent to the service. It follows the fields that decide the picture, so an edit makes a new key. */
export function idempotencyKeyFor(entry) {
  const decisive = [entry.id, entry.prompt, entry.negativePrompt ?? "", entry.width, entry.height, entry.seed, entry.checkpoint, entry.workflow ?? ""];
  // The pipeline picks the graph that renders the picture, but is appended only when set so keys made before it existed stay valid.
  if (entry.pipeline !== undefined) decisive.push(entry.pipeline);
  return createHash("sha256").update(JSON.stringify(decisive)).digest("hex");
}

/** Replace `target` whole: write a sibling file, then rename. A failure removes the sibling and leaves `target` as it was. */
export function writeFileAtomic(target, data) {
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, data);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Luma (Rec. 709 weights on the stored values) into all three channels; alpha is kept. */
export function greyscalePng(bytes) {
  let png;
  try {
    png = PNG.sync.read(bytes);
  } catch (error) {
    throw new ImageDecodeError(`Cannot convert to greyscale: the bytes are not a readable PNG (${error.message}).`);
  }
  for (let i = 0; i < png.data.length; i += 4) {
    const grey = Math.round(0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]);
    png.data[i] = png.data[i + 1] = png.data[i + 2] = grey;
  }
  return PNG.sync.write(png);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readLock(lockPath) {
  if (!existsSync(lockPath)) return { version: 1, entries: {} };
  try {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock === null || typeof lock.entries !== "object" || lock.entries === null) throw new SyntaxError('no "entries" object');
    return lock;
  } catch (error) {
    throw new LockCorrupt(`${lockPath} is not a valid lock file (${error.message}). Fix or delete it; nothing was overwritten.`);
  }
}

/**
 * Produce every entry that is not already present with its recorded hash.
 * The lock is rewritten, atomically, after each entry, so an interrupted run keeps what it finished.
 */
export async function runAssets({ manifestPath, service, now = () => new Date(), log = (line) => console.error(line) }) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entries = validateManifest(manifest);
  const root = path.dirname(path.resolve(manifestPath));
  const lockPath = path.join(root, "assets.lock.json");
  const lock = readLock(lockPath);
  const generated = [];
  const skipped = [];
  for (const entry of entries) {
    const key = idempotencyKeyFor(entry);
    const file = path.join(root, ...entry.output.split("/"));
    const recorded = lock.entries[entry.id];
    const intact = recorded && recorded.idempotencyKey === key && recorded.output === entry.output && existsSync(file) && sha256(readFileSync(file)) === recorded.sha256;
    // A lock written before `tone` was recorded has no `tone` field: that reads as "no tone".
    const recordedTone = recorded?.tone ?? null;
    const wantedTone = entry.tone ?? null;
    if (intact && recordedTone === wantedTone) {
      skipped.push(entry.id);
      log(`${entry.id}: skipped (present, hash matches the lock)`);
      continue;
    }
    if (intact && recordedTone === null && wantedTone === "duotone") {
      // The file on disk is the service's bytes as served: redo only the local greyscale step.
      const grey = greyscalePng(readFileSync(file));
      writeFileAtomic(file, grey);
      lock.entries[entry.id] = { ...recorded, tone: wantedTone, sha256: sha256(grey), bytes: grey.length };
      writeFileAtomic(lockPath, `${JSON.stringify(lock, null, 2)}
`);
      generated.push(entry.id);
      log(`${entry.id}: tone added, file converted to greyscale without a new render`);
      continue;
    }
    const result = await service.generate({ entry, description: `${entry.id}: ${entry.purpose}`, idempotencyKey: key });
    let bytes = result.bytes;
    if (entry.tone === "duotone") {
      if (result.contentType !== "image/png") throw new ImageDecodeError(`"${entry.id}": greyscale needs image/png, the service sent ${result.contentType}.`);
      bytes = greyscalePng(bytes);
    }
    writeFileAtomic(file, bytes);
    lock.entries[entry.id] = {
      output: entry.output,
      sha256: sha256(bytes),
      bytes: bytes.length,
      service: result.service,
      servedModel: result.servedModel,
      checkpoint: entry.checkpoint,
      ...(wantedTone === null ? {} : { tone: wantedTone }),
      date: now().toISOString(),
      idempotencyKey: key,
    };
    writeFileAtomic(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    generated.push(entry.id);
    log(`${entry.id}: generated, ${bytes.length} bytes`);
  }
  return { generated, skipped };
}

const HELP = `Usage: node assets.mjs <assets.json> [options]

Make the images listed in an asset manifest through an image service, save each at its
"output" path (next to the manifest), and record its origin in assets.lock.json beside it.
An entry already present with the recorded hash is skipped; an interrupted run resumes.

Options:
  --service comfyui|fake   comfyui (default): comfyui-server over HTTP. fake: offline
                           placeholder pictures, for a dry run; the lock says "fake".
  --base-url URL           comfyui-server address (or set COMFYUI_SERVER_URL)
  --timeout-seconds N      deadline of each request (default ${DEFAULT_TIMEOUT_MS / 1000})
  --help                   this text

Environment:
  ${KEY_VARIABLE}   API key for comfyui-server. Read from the environment only;
                           never printed or written.

Exit codes: 0 done, 1 failed (the error name is printed), 2 usage.
Manifest schema, lock format, errors, manual live run: docs/assets.md
`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        service: { type: "string", default: "comfyui" },
        "base-url": { type: "string" },
        "timeout-seconds": { type: "string" },
        help: { type: "boolean" },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (positionals.length !== 1 || !["comfyui", "fake"].includes(values.service)) {
    console.error(HELP);
    return 2;
  }
  let service;
  if (values.service === "fake") service = new FakeImageService();
  else {
    const baseUrl = values["base-url"] ?? process.env.COMFYUI_SERVER_URL;
    const seconds = values["timeout-seconds"] === undefined ? DEFAULT_TIMEOUT_MS / 1000 : Number(values["timeout-seconds"]);
    if (!baseUrl || !(seconds > 0)) {
      console.error(`--base-url (or COMFYUI_SERVER_URL) is required, and --timeout-seconds must be a positive number.\n\n${HELP}`);
      return 2;
    }
    service = new ComfyuiImageService({ baseUrl, timeoutMs: seconds * 1000 });
  }
  try {
    await runAssets({ manifestPath: positionals[0], service });
    return 0;
  } catch (error) {
    if (!(error instanceof ImageServiceError || error instanceof ManifestInvalid || error instanceof LockCorrupt || error instanceof ImageDecodeError || error?.code === "ENOENT" || error instanceof SyntaxError)) throw error;
    console.error(`${error.name}: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
