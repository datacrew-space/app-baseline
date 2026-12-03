// The fake adapter of the image-service port. It makes no network call and returns a small
// deterministic PNG, so tests and offline dry runs can exercise `assets` end to end.
//
// Port: `generate({ entry, description?, idempotencyKey? })` resolves to
// `{ bytes: Buffer, contentType, service, servedModel }` or throws an ImageServiceError.

import { PNG } from "pngjs";

export class FakeImageService {
  /**
   * @param {object} [options]
   * @param {number} [options.failOnCall] 1-based call number that throws `error`.
   * @param {Error} [options.error]
   * @param {Buffer} [options.png] bytes to return instead of the generated picture.
   * @param {(request: object) => void} [options.onCall] runs at the start of every call.
   */
  constructor({ failOnCall, error, png, onCall } = {}) {
    this.calls = [];
    this.failOnCall = failOnCall;
    this.error = error;
    this.png = png;
    this.onCall = onCall;
  }

  async generate(request) {
    this.calls.push(request);
    this.onCall?.(request);
    if (this.failOnCall === this.calls.length) throw this.error;
    return {
      bytes: this.png ?? placeholder(request.entry.seed),
      contentType: "image/png",
      service: "fake",
      servedModel: "fake-model",
    };
  }
}

function placeholder(seed) {
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < 64; i++) png.data.set([(seed * 37 + i * 3) % 256, (seed * 17 + i * 5) % 256, (i * 11) % 256, 255], i * 4);
  return PNG.sync.write(png);
}
