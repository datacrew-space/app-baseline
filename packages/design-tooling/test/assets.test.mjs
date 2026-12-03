import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import {
  ImageDecodeError,
  ManifestInvalid,
  greyscalePng,
  idempotencyKeyFor,
  runAssets,
  validateManifest,
  writeFileAtomic,
} from "../assets.mjs";
import {
  ChecksumMismatch,
  ServiceKeyMissing,
  ServiceRefused,
  ServiceResponseInvalid,
  ServiceUnreachable,
} from "../image-service/errors.mjs";
import { FakeImageService } from "../image-service/fake.mjs";
import { ComfyuiImageService } from "../image-service/comfyui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "assets.mjs");
const fixture = (name) => JSON.parse(readFileSync(path.join(here, "fixtures", "comfyui-images", name), "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const SECRET = "dc_test_SECRET_do_not_print_0123456789"; // pragma: allowlist secret

const entry = (id, extra = {}) => ({
  id,
  purpose: `plate for ${id}`,
  width: 512,
  height: 256,
  prompt: `a quiet road at dusk, ${id}`,
  negativePrompt: "text, watermark",
  seed: 7,
  checkpoint: "z_image_turbo_bf16.safetensors",
  output: `public/art/${id}.png`,
  ...extra,
});

function workspace(entries) {
  const dir = mkdtempSync(path.join(tmpdir(), "assets-test-"));
  const manifestPath = path.join(dir, "assets.json");
  writeFileSync(manifestPath, JSON.stringify({ assets: entries }, null, 2));
  return { dir, manifestPath, lockPath: path.join(dir, "assets.lock.json") };
}
const readLock = (ws) => JSON.parse(readFileSync(ws.lockPath, "utf8"));
const allFiles = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(d.parentPath, d.name));
const onlyManifest = (ws) => assert.deepEqual(allFiles(ws.dir).map((f) => path.basename(f)), ["assets.json"]);
const quiet = () => {};

function colouredPng() {
  const png = new PNG({ width: 4, height: 2 });
  for (let i = 0; i < 8; i++) png.data.set([200, 40 * i, 90, i === 3 ? 128 : 255], i * 4);
  return PNG.sync.write(png);
}

// ---- manifest -----------------------------------------------------------------------------

test("a valid manifest passes and returns its entries", () => {
  const entries = validateManifest({ assets: [entry("one"), entry("two", { tone: "duotone", workflow: "text-to-image" })] });
  assert.deepEqual(entries.map((e) => e.id), ["one", "two"]);
});

test("an invalid entry fails with its id and the reason", () => {
  const cases = [
    [entry("no-prompt", { prompt: "" }), /no-prompt.*prompt/s],
    [entry("tiny", { width: 10 }), /tiny.*width/s],
    [entry("float", { height: 100.5 }), /float.*height/s],
    [entry("random", { seed: -1 }), /random.*seed/s],
    [entry("tone", { tone: "sepia" }), /tone.*tone/s],
    [entry("typo", { negativePromt: "x" }), /typo.*negativePromt/s],
    [entry("escape", { output: "../outside.png" }), /escape.*output/s],
    [entry("absolute", { output: "/etc/x.png" }), /absolute.*output/s],
    [entry("not-png", { output: "art/x.jpg" }), /not-png.*output/s],
    [entry("Bad Id"), /Bad Id.*id/s],
  ];
  for (const [bad, pattern] of cases) {
    assert.throws(
      () => validateManifest({ assets: [entry("ok"), bad] }),
      (error) => {
        assert.ok(error instanceof ManifestInvalid, `${bad.id}: ${error}`);
        assert.match(error.message, pattern);
        return true;
      },
    );
  }
});

test("duplicate ids and duplicate outputs are refused, and a missing field names the field", () => {
  assert.throws(() => validateManifest({ assets: [entry("a"), entry("a", { output: "b.png" })] }), /"a".*twice/s);
  assert.throws(() => validateManifest({ assets: [entry("a"), entry("b", { output: "public/art/a.png" })] }), /"b".*output/s);
  const { checkpoint: _omitted, ...missing } = entry("m");
  assert.throws(() => validateManifest({ assets: [missing] }), /"m".*checkpoint/s);
  assert.throws(() => validateManifest({}), ManifestInvalid);
  assert.throws(() => validateManifest({ assets: [] }), ManifestInvalid);
});

test("an invalid manifest makes no call to the adapter and writes nothing", async () => {
  const ws = workspace([entry("good"), entry("bad", { seed: "seven" })]);
  const service = new FakeImageService();
  await assert.rejects(runAssets({ manifestPath: ws.manifestPath, service, log: quiet }), /"bad".*seed/s);
  assert.equal(service.calls.length, 0);
  onlyManifest(ws);
});

// ---- run, lock, skip, resume --------------------------------------------------------------

test("a run writes each file and a complete lock entry", async () => {
  const ws = workspace([entry("alpha"), entry("beta")]);
  const service = new FakeImageService();
  const now = () => new Date("2026-11-23T12:00:00Z");
  const result = await runAssets({ manifestPath: ws.manifestPath, service, now, log: quiet });
  assert.deepEqual(result.generated, ["alpha", "beta"]);
  const lock = readLock(ws);
  for (const id of ["alpha", "beta"]) {
    const bytes = readFileSync(path.join(ws.dir, "public", "art", `${id}.png`));
    const record = lock.entries[id];
    assert.equal(record.sha256, sha256(bytes));
    assert.equal(record.bytes, bytes.length);
    assert.equal(record.service, "fake");
    assert.equal(record.servedModel, "fake-model");
    assert.equal(record.date, "2026-11-23T12:00:00.000Z");
    assert.equal(record.idempotencyKey, idempotencyKeyFor(entry(id)));
    assert.equal(record.output, `public/art/${id}.png`);
  }
  assert.equal(service.calls[0].description, "alpha: plate for alpha");
  assert.equal(service.calls[0].idempotencyKey, idempotencyKeyFor(entry("alpha")));
});

test("the idempotency key follows the generation fields and nothing else", () => {
  const base = idempotencyKeyFor(entry("k"));
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(idempotencyKeyFor(entry("k", { purpose: "changed purpose" })), base);
  assert.notEqual(idempotencyKeyFor(entry("k", { prompt: "other" })), base);
  assert.notEqual(idempotencyKeyFor(entry("k", { seed: 8 })), base);
});

test("a second run makes zero calls to the adapter", async () => {
  const ws = workspace([entry("alpha"), entry("beta")]);
  await runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService(), log: quiet });
  const second = new FakeImageService();
  const result = await runAssets({ manifestPath: ws.manifestPath, service: second, log: quiet });
  assert.equal(second.calls.length, 0);
  assert.deepEqual(result.skipped, ["alpha", "beta"]);
  assert.deepEqual(result.generated, []);
});

test("an edited prompt, a changed file and a deleted file are each produced again", async () => {
  const ws = workspace([entry("alpha"), entry("beta"), entry("gamma")]);
  await runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService(), log: quiet });
  writeFileSync(ws.manifestPath, JSON.stringify({ assets: [entry("alpha", { prompt: "new words" }), entry("beta"), entry("gamma")] }));
  const art = (id) => path.join(ws.dir, "public", "art", `${id}.png`);
  writeFileSync(art("beta"), "tampered");
  const service = new FakeImageService();
  await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  assert.deepEqual(service.calls.map((c) => c.entry.id), ["alpha", "beta"]);
  rmSync(art("gamma"));
  const third = new FakeImageService();
  await runAssets({ manifestPath: ws.manifestPath, service: third, log: quiet });
  assert.deepEqual(third.calls.map((c) => c.entry.id), ["gamma"]);
});

test("a run interrupted after entry N keeps N lock entries, and a re-run produces only the rest", async () => {
  const ws = workspace([entry("one"), entry("two"), entry("three"), entry("four")]);
  const broken = new FakeImageService({ failOnCall: 3, error: new ServiceUnreachable("down") });
  await assert.rejects(runAssets({ manifestPath: ws.manifestPath, service: broken, log: quiet }), ServiceUnreachable);
  assert.deepEqual(Object.keys(readLock(ws).entries), ["one", "two"]);
  assert.ok(existsSync(path.join(ws.dir, "public/art/two.png")));
  assert.ok(!existsSync(path.join(ws.dir, "public/art/three.png")));
  const resumed = new FakeImageService();
  const result = await runAssets({ manifestPath: ws.manifestPath, service: resumed, log: quiet });
  assert.deepEqual(resumed.calls.map((c) => c.entry.id), ["three", "four"]);
  assert.deepEqual(result.skipped, ["one", "two"]);
  assert.deepEqual(Object.keys(readLock(ws).entries), ["one", "two", "three", "four"]);
});

test("the lock on disk is complete and parseable at every step, and no temporary file remains", async () => {
  const ws = workspace([entry("one"), entry("two"), entry("three")]);
  const seen = [];
  const service = new FakeImageService({
    onCall: () => {
      seen.push(existsSync(ws.lockPath) ? Object.keys(JSON.parse(readFileSync(ws.lockPath, "utf8")).entries) : null);
      assert.deepEqual(allFiles(ws.dir).filter((f) => f.includes(".tmp")), []);
    },
  });
  await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  assert.deepEqual(seen, [null, ["one"], ["one", "two"]]);
  assert.deepEqual(allFiles(ws.dir).filter((f) => f.includes(".tmp")), []);
});

test("writeFileAtomic replaces the target whole, and a failed write leaves the old file and no temporary file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "atomic-"));
  const target = path.join(dir, "lock.json");
  writeFileSync(target, "old");
  writeFileAtomic(target, "new");
  assert.equal(readFileSync(target, "utf8"), "new");
  const blocked = path.join(dir, "blocked");
  mkdirSync(blocked);
  assert.throws(() => writeFileAtomic(blocked, "x"));
  assert.equal(readFileSync(target, "utf8"), "new");
  assert.deepEqual(readdirSync(dir).sort(), ["blocked", "lock.json"]);
});

// ---- greyscale ----------------------------------------------------------------------------

test('"tone": "duotone" saves greyscale, and an entry without it is saved as served', async () => {
  const ws = workspace([entry("grey", { tone: "duotone" }), entry("plain")]);
  const source = colouredPng();
  const service = new FakeImageService({ png: source });
  await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  const greyBytes = readFileSync(path.join(ws.dir, "public/art/grey.png"));
  const grey = PNG.sync.read(greyBytes);
  assert.equal(grey.width, 4);
  for (let i = 0; i < grey.data.length; i += 4) {
    assert.equal(grey.data[i], grey.data[i + 1]);
    assert.equal(grey.data[i + 1], grey.data[i + 2]);
  }
  assert.equal(grey.data[3 * 4 + 3], 128, "alpha is kept");
  assert.ok(grey.data[0] > 0 && grey.data[0] < 255);
  assert.deepEqual(readFileSync(path.join(ws.dir, "public/art/plain.png")), source);
  assert.equal(readLock(ws).entries.grey.sha256, sha256(greyBytes));
});

const isGrey = (bytes) => {
  const { data } = PNG.sync.read(bytes);
  for (let i = 0; i < data.length; i += 4) if (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2]) return false;
  return true;
};
const rewrite = (ws, entries) => writeFileSync(ws.manifestPath, JSON.stringify({ assets: entries }));

test("adding tone to an entry already produced makes its file grey without a new render", async () => {
  const ws = workspace([entry("plate")]);
  const source = colouredPng();
  await runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService({ png: source }), log: quiet });
  const file = path.join(ws.dir, "public/art/plate.png");
  assert.equal(isGrey(readFileSync(file)), false);
  rewrite(ws, [entry("plate", { tone: "duotone" })]);
  const service = new FakeImageService({ png: source });
  const result = await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  assert.equal(service.calls.length, 0, "the raw bytes were on disk, so no render is needed");
  assert.deepEqual(result.generated, ["plate"]);
  assert.equal(isGrey(readFileSync(file)), true);
  const recorded = readLock(ws).entries.plate;
  assert.equal(recorded.tone, "duotone");
  assert.equal(recorded.sha256, sha256(readFileSync(file)));
  const again = new FakeImageService({ png: source });
  const second = await runAssets({ manifestPath: ws.manifestPath, service: again, log: quiet });
  assert.deepEqual(second.skipped, ["plate"]);
  assert.equal(again.calls.length, 0);
});

test("removing tone from an entry already produced makes the file again, in colour", async () => {
  const ws = workspace([entry("plate", { tone: "duotone" })]);
  const source = colouredPng();
  await runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService({ png: source }), log: quiet });
  const file = path.join(ws.dir, "public/art/plate.png");
  assert.equal(isGrey(readFileSync(file)), true);
  rewrite(ws, [entry("plate")]);
  const service = new FakeImageService({ png: source });
  await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  assert.equal(service.calls.length, 1, "the colour bytes are gone, so the service is asked again");
  assert.equal(service.calls[0].idempotencyKey, idempotencyKeyFor(entry("plate", { tone: "duotone" })), "tone is not in the key");
  assert.deepEqual(readFileSync(file), source);
  assert.equal(readLock(ws).entries.plate.tone, undefined);
});

test("a lock written before tone was recorded is still read, and skips an entry without tone", async () => {
  const ws = workspace([entry("plate")]);
  await runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService(), log: quiet });
  const lock = readLock(ws);
  delete lock.entries.plate.tone;
  writeFileSync(ws.lockPath, JSON.stringify(lock));
  const service = new FakeImageService();
  const result = await runAssets({ manifestPath: ws.manifestPath, service, log: quiet });
  assert.deepEqual(result.skipped, ["plate"]);
  assert.equal(service.calls.length, 0);
});

test("greyscale refuses bytes that are not a PNG, with no file left behind", async () => {
  assert.throws(() => greyscalePng(Buffer.from("not an image")), ImageDecodeError);
  const ws = workspace([entry("grey", { tone: "duotone" })]);
  const service = new FakeImageService({ png: Buffer.from("not an image") });
  await assert.rejects(runAssets({ manifestPath: ws.manifestPath, service, log: quiet }), ImageDecodeError);
  onlyManifest(ws);
});

// ---- named errors and no partial file -----------------------------------------------------

test("each service failure stops the run, keeps no partial file and is a distinct named error", async () => {
  const errors = [new ServiceUnreachable("down"), new ServiceRefused("503", { status: 503 }), new ServiceKeyMissing("no key")];
  assert.equal(new Set(errors.map((e) => e.name)).size, 3);
  for (const error of errors) {
    const ws = workspace([entry("one")]);
    await assert.rejects(
      runAssets({ manifestPath: ws.manifestPath, service: new FakeImageService({ failOnCall: 1, error }), log: quiet }),
      (thrown) => thrown === error,
    );
    onlyManifest(ws);
  }
});

// ---- comfyui-server adapter, against recorded shapes --------------------------------------

const BASE = "http://comfy.test";
const PRESIGNED_HOST = "https://minio.example.test";
const PATHS = {
  generate: "/api/v1/capabilities/images/generate",
  prompt: "/api/v1/capabilities/images/prompt/5c1f0b0e-6f7e-4a53-9d0a-1d0c3b6a9a11",
  url: "/api/v1/capabilities/images/mine/0b8f7a3e-2d7c-4a5e-8f55-3c2f1d9e7a10/url",
  bytes: "/renders/ab/cd/x",
};

/** A fetch that serves the recorded shapes and records every request. */
function recordedFetch({ bytes, overrides = {} } = {}) {
  const served = bytes ?? colouredPng();
  const generate = fixture("generate-response.json");
  generate.stored_outputs[0].sha256 = sha256(served);
  generate.stored_outputs[0].size = served.length;
  const prompt = fixture("prompt-new.json");
  prompt.outputs[0].sha256 = sha256(served);
  prompt.outputs[0].size_bytes = served.length;
  const requests = [];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fetchImpl = async (url, init = {}) => {
    const seen = { url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body, signal: init.signal };
    requests.push(seen);
    const { pathname } = new URL(seen.url);
    if (overrides[pathname]) return overrides[pathname](seen);
    if (seen.method === "POST" && pathname === PATHS.generate) return json(generate);
    if (pathname === PATHS.prompt) return json(prompt);
    if (pathname === PATHS.url) return json({ ...fixture("render-url.json"), url: `${PRESIGNED_HOST}${PATHS.bytes}?X-Amz-Signature=sig` });
    if (seen.url.startsWith(PRESIGNED_HOST)) return new Response(served, { status: 200, headers: { "content-type": "image/png" } });
    throw new Error(`unexpected request ${seen.method} ${seen.url}`);
  };
  return { fetchImpl, requests, served };
}

const comfy = (fetchImpl, extra = {}) =>
  new ComfyuiImageService({ baseUrl: BASE, env: { COMFYUI_SERVER_API_KEY: SECRET }, fetch: fetchImpl, ...extra });
const request = (id = "alpha") => ({
  entry: entry(id),
  description: `${id}: plate`,
  idempotencyKey: idempotencyKeyFor(entry(id)),
});

test("the adapter follows generate, prompt, render URL, bytes, and returns the verified bytes", async () => {
  const { fetchImpl, requests, served } = recordedFetch();
  const result = await comfy(fetchImpl).generate(request());
  assert.deepEqual(result.bytes, served);
  assert.equal(result.service, "comfyui-server");
  assert.equal(result.contentType, "image/png");
  assert.equal(result.servedModel, null, "the response does not say which model ran");
  assert.deepEqual(
    requests.map((r) => `${r.method} ${new URL(r.url).pathname}`),
    [`POST ${PATHS.generate}`, `GET ${PATHS.prompt}`, `GET ${PATHS.url}`, `GET ${PATHS.bytes}`],
  );
  assert.equal(new URL(requests[1].url).searchParams.get("v"), "new");
});

test("the generate body uses the field names of GenerateImageRequest, plus description and idempotency_key", async () => {
  const { fetchImpl, requests } = recordedFetch();
  await comfy(fetchImpl).generate(request());
  const body = JSON.parse(requests[0].body);
  const fields = new Set(fixture("generate-request-fields.json"));
  const unknown = Object.keys(body).filter((key) => !fields.has(key) && key !== "description" && key !== "idempotency_key");
  assert.deepEqual(unknown, []);
  assert.equal(body.prompt, "a quiet road at dusk, alpha");
  assert.equal(body.negative_prompt, "text, watermark");
  assert.equal(body.width, 512);
  assert.equal(body.height, 256);
  assert.equal(body.seed, 7);
  assert.equal(body.checkpoint, "z_image_turbo_bf16.safetensors");
  assert.equal(body.description, "alpha: plate");
  assert.equal(body.idempotency_key, idempotencyKeyFor(entry("alpha")));
});

test("pipeline is sent when the entry names one, and left to the server default otherwise", async () => {
  const sd = recordedFetch();
  await comfy(sd.fetchImpl).generate({ entry: entry("alpha", { pipeline: "sd" }) });
  assert.equal(JSON.parse(sd.requests[0].body).pipeline, "sd");
  const plain = recordedFetch();
  await comfy(plain.fetchImpl).generate({ entry: entry("alpha") });
  assert.equal("pipeline" in JSON.parse(plain.requests[0].body), false);
});

test("pipeline must be one the server accepts, and it changes the key only when present", () => {
  assert.doesNotThrow(() => validateManifest({ assets: [entry("a", { pipeline: "sd" }), entry("b", { pipeline: "flux" })] }));
  assert.throws(() => validateManifest({ assets: [entry("a", { pipeline: "sdxl" })] }), (error) => error instanceof ManifestInvalid && /"a".*pipeline.*"sd", "flux"/s.test(error.message));
  assert.notEqual(idempotencyKeyFor(entry("a", { pipeline: "sd" })), idempotencyKeyFor(entry("a")));
  assert.equal(idempotencyKeyFor(entry("a")), idempotencyKeyFor(entry("a", { tone: "duotone" })));
});

test("description and idempotency_key are left out when not given", async () => {
  const { fetchImpl, requests } = recordedFetch();
  await comfy(fetchImpl).generate({ entry: entry("alpha") });
  const body = JSON.parse(requests[0].body);
  assert.ok(!("description" in body));
  assert.ok(!("idempotency_key" in body));
});

test("the key goes to the service as a bearer token and never to the presigned storage link", async () => {
  const { fetchImpl, requests } = recordedFetch();
  await comfy(fetchImpl).generate(request());
  const auth = (r) => new Headers(r.headers).get("authorization");
  for (const r of requests.slice(0, 3)) assert.equal(auth(r), `Bearer ${SECRET}`);
  assert.equal(auth(requests[3]), null);
});

test("a missing key raises ServiceKeyMissing before any request", async () => {
  const { fetchImpl, requests } = recordedFetch();
  const service = new ComfyuiImageService({ baseUrl: BASE, env: {}, fetch: fetchImpl });
  await assert.rejects(service.generate(request()), (error) => {
    assert.ok(error instanceof ServiceKeyMissing);
    assert.match(error.message, /COMFYUI_SERVER_API_KEY/);
    return true;
  });
  assert.equal(requests.length, 0);
  const blank = new ComfyuiImageService({ baseUrl: BASE, env: { COMFYUI_SERVER_API_KEY: "  " }, fetch: fetchImpl });
  await assert.rejects(blank.generate(request()), ServiceKeyMissing);
});

test("a non-2xx answer at any step raises ServiceRefused with the status, and never shows the key", async () => {
  for (const status of [401, 404, 409, 500]) {
    for (const step of Object.values(PATHS)) {
      const { fetchImpl } = recordedFetch({ overrides: { [step]: () => new Response(`denied for ${SECRET}`, { status }) } });
      await assert.rejects(comfy(fetchImpl).generate(request()), (error) => {
        assert.ok(error instanceof ServiceRefused, `${step} ${status}: ${error}`);
        assert.equal(error.status, status);
        assert.ok(!error.message.includes(SECRET));
        assert.ok(!String(error.stack).includes(SECRET));
        return true;
      });
    }
  }
});

test("a network failure raises ServiceUnreachable", async () => {
  const refused = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(comfy(refused).generate(request()), ServiceUnreachable);
});

test("every remote call carries a deadline, and an answer that never comes raises ServiceUnreachable", async () => {
  const { fetchImpl, requests } = recordedFetch();
  await comfy(fetchImpl).generate(request());
  for (const r of requests) assert.ok(r.signal instanceof AbortSignal, `${r.url} has no deadline`);
  const hang = (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const started = Date.now();
  await assert.rejects(comfy(hang, { timeoutMs: 30 }).generate(request()), (error) => {
    assert.ok(error instanceof ServiceUnreachable);
    assert.match(error.message, /30 ms/);
    return true;
  });
  assert.ok(Date.now() - started < 2000);
});

test("a response of the wrong shape raises ServiceResponseInvalid naming what is missing", async () => {
  const cases = [
    [PATHS.generate, { prompt_id: "x" }, /stored_outputs/],
    [PATHS.generate, { prompt_id: "x", stored_outputs: [] }, /stored_outputs/],
    [PATHS.generate, { prompt_id: "x", error: "workflow failed", stored_outputs: [] }, /workflow failed/],
    [PATHS.prompt, { outputs: [] }, /ComfyUI_00001_\.png/],
    [PATHS.url, {}, /url/],
    [PATHS.prompt, { outputs: "none" }, /outputs.*array/],
    [PATHS.prompt, { outputs: { filename: "x" } }, /outputs.*array/],
  ];
  for (const [step, body, pattern] of cases) {
    const { fetchImpl } = recordedFetch({ overrides: { [step]: () => new Response(JSON.stringify(body), { status: 200 }) } });
    await assert.rejects(comfy(fetchImpl).generate(request()), (error) => {
      assert.ok(error instanceof ServiceResponseInvalid, `${step}: ${error}`);
      assert.match(error.message, pattern);
      return true;
    });
  }
});

test("a render that never reached object storage raises ServiceResponseInvalid", async () => {
  const body = fixture("generate-response.json");
  body.storage_status = "failed";
  body.stored_outputs[0].status = "failed";
  body.stored_outputs[0].error = "OSError: down";
  const { fetchImpl } = recordedFetch({
    overrides: { [PATHS.generate]: () => new Response(JSON.stringify(body), { status: 200 }) },
  });
  await assert.rejects(comfy(fetchImpl).generate(request()), (error) => {
    assert.ok(error instanceof ServiceResponseInvalid);
    assert.match(error.message, /object storage/);
    return true;
  });
});

test("downloaded bytes that do not match the sha256 the service reported raise ChecksumMismatch", async () => {
  const { fetchImpl } = recordedFetch({
    overrides: { [PATHS.bytes]: () => new Response(Buffer.from("other bytes"), { status: 200 }) },
  });
  await assert.rejects(comfy(fetchImpl).generate(request()), ChecksumMismatch);
});

test("an adapter failure inside a run leaves no file", async () => {
  const ws = workspace([entry("alpha")]);
  const { fetchImpl } = recordedFetch({ overrides: { [PATHS.generate]: () => new Response(`bad ${SECRET}`, { status: 500 }) } });
  await assert.rejects(runAssets({ manifestPath: ws.manifestPath, service: comfy(fetchImpl), log: quiet }), ServiceRefused);
  onlyManifest(ws);
});

test("a full run through the comfyui adapter writes the verified bytes and a lock that holds no key", async () => {
  const ws = workspace([entry("alpha")]);
  const { fetchImpl, served } = recordedFetch();
  await runAssets({ manifestPath: ws.manifestPath, service: comfy(fetchImpl), log: quiet });
  assert.deepEqual(readFileSync(path.join(ws.dir, "public/art/alpha.png")), served);
  const lockText = readFileSync(ws.lockPath, "utf8");
  assert.ok(!lockText.includes(SECRET));
  assert.equal(JSON.parse(lockText).entries.alpha.service, "comfyui-server");
});

// ---- the command --------------------------------------------------------------------------

const run = (args, env = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
  });

test("--help exits 0 and documents usage, the key variable and the manual live run", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node assets\.mjs/);
  assert.match(result.stdout, /COMFYUI_SERVER_API_KEY/);
  assert.match(result.stdout, /docs\/assets\.md/);
});

test("the command with no manifest exits 2", () => {
  assert.equal(run([]).status, 2);
});

test("the command with the fake service writes files and a lock, and a second run skips everything", () => {
  const ws = workspace([entry("alpha"), entry("beta", { tone: "duotone" })]);
  const first = run([ws.manifestPath, "--service", "fake"]);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(existsSync(path.join(ws.dir, "public/art/beta.png")));
  const second = run([ws.manifestPath, "--service", "fake"]);
  assert.equal(second.status, 0);
  assert.match(second.stderr, /alpha: skipped/);
  assert.match(second.stderr, /beta: skipped/);
});

test("the command exits 1 and names the entry for an invalid manifest", () => {
  const ws = workspace([entry("broken", { width: 3 })]);
  const result = run([ws.manifestPath, "--service", "fake"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ManifestInvalid.*"broken".*width/s);
});

test("the command exits 1 with ServiceKeyMissing when the key is not in the environment", () => {
  const ws = workspace([entry("alpha")]);
  const result = run([ws.manifestPath, "--base-url", "http://127.0.0.1:1"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ServiceKeyMissing/);
  onlyManifest(ws);
});

test("the command exits 1 with ServiceUnreachable for a closed local port, and the key is not printed", () => {
  const ws = workspace([entry("alpha")]);
  const result = run([ws.manifestPath, "--base-url", "http://127.0.0.1:1", "--timeout-seconds", "5"], { COMFYUI_SERVER_API_KEY: SECRET });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ServiceUnreachable/);
  assert.ok(!result.stdout.includes(SECRET) && !result.stderr.includes(SECRET));
  onlyManifest(ws);
});
