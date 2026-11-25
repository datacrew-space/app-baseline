// The comfyui-server adapter of the image-service port, over HTTP.
//
// Shapes are those of the image service (`origin/main` of its repository)
// (src/comfyui_server/server/capabilities/images/{models,routes}.py), recorded in
// test/fixtures/comfyui-images/. The route chain, because `POST /generate` answers with stored
// outputs but no image id:
//
//   1. POST /api/v1/capabilities/images/generate          -> prompt_id, stored_outputs[{filename, sha256, ...}]
//   2. GET  /api/v1/capabilities/images/prompt/{id}?v=new  -> outputs[{filename, image_id, ...}]
//   3. GET  /api/v1/capabilities/images/mine/{image_id}/url -> { url } (presigned)
//   4. GET  <url>                                           -> the bytes (no Authorization header)
//
// Steps 1 to 3 send `Authorization: Bearer <key>`; the key is read from the environment on the
// first call and appears in no message, header log or file. Every request has a deadline.
// `description` and `idempotency_key` are sent when given; the service ignores them until
// comfyui-server#223 and #224 land.

import { createHash } from "node:crypto";
import {
  ChecksumMismatch,
  ServiceKeyMissing,
  ServiceRefused,
  ServiceResponseInvalid,
  ServiceUnreachable,
} from "./errors.mjs";

const IMAGES = "/api/v1/capabilities/images";
export const KEY_VARIABLE = "COMFYUI_SERVER_API_KEY";
export const DEFAULT_TIMEOUT_MS = 300_000;

export class ComfyuiImageService {
  /**
   * @param {object} options
   * @param {string} options.baseUrl
   * @param {Record<string, string|undefined>} [options.env]
   * @param {typeof fetch} [options.fetch]
   * @param {number} [options.timeoutMs] deadline of each request
   */
  constructor({ baseUrl, env = process.env, fetch: fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.env = env;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async generate({ entry, description, idempotencyKey }) {
    const key = this.#key();
    const body = {
      prompt: entry.prompt,
      width: entry.width,
      height: entry.height,
      seed: entry.seed,
      checkpoint: entry.checkpoint,
    };
    if (entry.pipeline !== undefined) body.pipeline = entry.pipeline;
    if (entry.negativePrompt !== undefined) body.negative_prompt = entry.negativePrompt;
    if (description !== undefined) body.description = description;
    if (idempotencyKey !== undefined) body.idempotency_key = idempotencyKey;

    const generated = await this.#json(key, "POST", `${IMAGES}/generate`, body);
    if (generated.error) throw new ServiceResponseInvalid(`generate reported an error: ${generated.error}`);
    const promptId = need(generated, "prompt_id", "generate response");
    const outputs = need(generated, "stored_outputs", "generate response");
    if (!Array.isArray(outputs) || outputs.length !== 1) {
      throw new ServiceResponseInvalid(`generate response: stored_outputs holds ${outputs?.length ?? "no"} outputs, expected exactly 1.`);
    }
    const stored = outputs[0];
    const filename = need(stored, "filename", "stored_outputs[0]");
    if (need(stored, "status", "stored_outputs[0]") !== "stored") {
      throw new ServiceResponseInvalid(
        `${filename} did not reach object storage (status "${stored.status}", error ${JSON.stringify(stored.error ?? null)}), so it cannot be fetched.`,
      );
    }
    const expectedSha = need(stored, "sha256", "stored_outputs[0]");

    const prompt = await this.#json(key, "GET", `${IMAGES}/prompt/${encodeURIComponent(promptId)}?v=new`);
    const listed = need(prompt, "outputs", "prompt response");
    if (!Array.isArray(listed)) throw new ServiceResponseInvalid(`prompt response: outputs is ${typeof listed}, expected an array.`);
    const match = listed.find((output) => output.filename === filename);
    if (!match) throw new ServiceResponseInvalid(`prompt response lists no output named ${filename}.`);
    const imageId = need(match, "image_id", "prompt response output");

    const link = await this.#json(key, "GET", `${IMAGES}/mine/${encodeURIComponent(imageId)}/url`);
    const url = need(link, "url", "render URL response");

    const response = await this.#request(url, { method: "GET" }, key);
    const bytes = Buffer.from(await this.#read(response, () => response.arrayBuffer(), url, key));
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== expectedSha) {
      throw new ChecksumMismatch(`${filename}: downloaded bytes hash to ${actual}, the service reported ${expectedSha}.`);
    }
    return {
      bytes,
      contentType: need(stored, "content_type", "stored_outputs[0]"),
      service: "comfyui-server",
      // The generate response does not name the model that ran; record null, not a guess.
      servedModel: null,
    };
  }

  #key() {
    const key = this.env[KEY_VARIABLE];
    if (typeof key !== "string" || key.trim() === "") {
      throw new ServiceKeyMissing(`${KEY_VARIABLE} is not set in the environment.`);
    }
    return key.trim();
  }

  async #json(key, method, route, body) {
    const url = `${this.baseUrl}${route}`;
    const headers = { Authorization: `Bearer ${key}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await this.#request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, key);
    const text = await this.#read(response, () => response.text(), url, key);
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new ServiceResponseInvalid(`${method} ${route} answered with a body that is not JSON.`, { cause: error });
    }
  }

  async #request(url, init, key) {
    let response;
    try {
      response = await this.fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      const reason = error?.name === "TimeoutError" || error?.name === "AbortError" ? `no answer within the deadline of ${this.timeoutMs} ms` : "connection failed";
      throw new ServiceUnreachable(`${init.method} ${describe(url)}: ${reason}.`, { cause: error });
    }
    const status = Number(response.status);
    if (!(status >= 200 && status < 300)) {
      const detail = redact((await response.text().catch(() => "")).slice(0, 200), key);
      throw new ServiceRefused(`${init.method} ${describe(url)} answered ${status}${detail ? `: ${detail}` : ""}`, { status });
    }
    return response;
  }

  async #read(_response, reader, url, key) {
    try {
      return await reader();
    } catch (error) {
      throw new ServiceUnreachable(`reading the answer of ${describe(url)} failed: ${redact(String(error?.message ?? error), key)}`, { cause: error });
    }
  }
}

/** Index an expected key directly: a missing one is a named error, not an undefined that spreads. */
function need(object, field, where) {
  if (object === null || typeof object !== "object" || object[field] === undefined || object[field] === null) {
    throw new ServiceResponseInvalid(`${where} has no "${field}".`);
  }
  return object[field];
}

/** Host and path only: a presigned URL's query string carries a signature. */
function describe(url) {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
}

function redact(text, key) {
  return key ? text.replaceAll(key, "[REDACTED]") : text;
}
