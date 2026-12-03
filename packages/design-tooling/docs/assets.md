# `assets`: make a system's images from a manifest

```
node assets.mjs <system>/assets.json [--service comfyui|fake] [--base-url URL] [--timeout-seconds N]
```

`assets.json` lists the images. The command makes each one through an image service, saves it
at its `output` path (relative to the manifest), and records where it came from in
`assets.lock.json` next to the manifest. Exit codes: 0 done, 1 failed (the error name is
printed), 2 usage. The same functions are exported (`runAssets`, `validateManifest`,
`idempotencyKeyFor`) for a caller that is not a shell.

## Manifest

```json
{
  "assets": [
    {
      "id": "plate-open-road",
      "purpose": "Station art, road-trip theme",
      "width": 1024,
      "height": 768,
      "prompt": "black-and-white landscape, full tonal range, deep focus, big sky",
      "negativePrompt": "text, watermark, colour",
      "seed": 4211,
      "checkpoint": "z_image_turbo_bf16.safetensors",
      "output": "demo/public/art/plate-open-road.png",
      "tone": "duotone"
    }
  ]
}
```

| Field | Required | Rule |
|---|---|---|
| `id` | yes | lower-case words joined by hyphens; unique |
| `purpose` | yes | non-empty; goes into the `description` sent to the service |
| `width`, `height` | yes | integers, 64 to 4096 (the service's limits) |
| `prompt` | yes | non-empty |
| `negativePrompt` | no | string |
| `seed` | yes | integer, 0 or more. `-1` (random) is refused: the image could not be reproduced |
| `checkpoint` | yes | the service's checkpoint file name |
| `output` | yes | relative path, forward slashes, inside the manifest's folder, ends `.png`, unique |
| `workflow` | no | free label; part of the idempotency key, not sent to the service |
| `pipeline` | no | `"sd"` (SD/SDXL checkpoints) or `"flux"` (FLUX UNETs), the values comfyui-server's `GenerateImageRequest.pipeline` documents. Sent when present; when absent the server renders through its default, `flux`, so **name `"sd"` for any SD or SDXL checkpoint**. Part of the idempotency key only when present |
| `tone` | no | `"duotone"`: the file is saved in greyscale. The tint is applied in CSS from two token colours |

Unknown fields are refused, so a typo cannot silently drop a setting. All entries are checked
before the first call; the error names each bad entry by id with the reason.

## Lock

```json
{ "version": 1, "entries": { "plate-open-road": {
  "output": "demo/public/art/plate-open-road.png",
  "sha256": "...", "bytes": 123456,
  "service": "comfyui-server", "servedModel": null, "checkpoint": "z_image_turbo_bf16.safetensors",
  "date": "2026-11-23T12:00:00.000Z", "idempotencyKey": "...", "tone": "duotone" } } }
```

`sha256` and `bytes` are of the saved file (after greyscale). `servedModel` is what the service
reports it ran; comfyui-server's generate response does not name it yet, so it is `null`,
never a guess. `tone` is written only for a duotone entry. The lock is rewritten atomically (sibling file, then rename) after every entry.

An entry is skipped when the lock has it, its `idempotencyKey` and `output` still match the
manifest, the file exists, its sha256 equals the recorded one, and the manifest's `tone` equals
the recorded `tone` (a lock entry without `tone`, as written before it was recorded, counts as
no tone). `tone` is not in the key, because it is a local step after the render:

- `tone` added to an entry already made: the file on disk is the service's bytes as served, so
  it is converted to greyscale in place and the lock updated. No call is made.
- `tone` removed: the colour bytes were never kept, so the entry is requested again. The key is
  unchanged, so the service sees the same render.

Edit the prompt, size, seed,
checkpoint or negative prompt and the key changes, so the entry is made again. A deleted or
altered file is made again. Entries in the lock that left the manifest are left alone.

The idempotency key is the sha256 of `[id, prompt, negativePrompt, width, height, seed, checkpoint, workflow]`, with `pipeline` appended when the entry has one. `purpose` and `tone` are not in it.

## Errors

All are printed as `Name: message`; none leaves a partial file behind (a file is written
whole to a sibling name, then renamed).

| Name | When |
|---|---|
| `ManifestInvalid` | a bad entry; no call was made |
| `ServiceKeyMissing` | `COMFYUI_SERVER_API_KEY` is empty or unset; raised before any request |
| `ServiceUnreachable` | connection failed, or no answer within the deadline |
| `ServiceRefused` | a status outside 2xx at any step (carries the integer `status`) |
| `ServiceResponseInvalid` | a 2xx body of the wrong shape (including `outputs` that is not an array), or a render that never reached object storage |
| `ChecksumMismatch` | downloaded bytes do not hash to the sha256 the service reported |
| `ImageDecodeError` | `"tone": "duotone"` on bytes that are not a PNG |
| `LockCorrupt` | `assets.lock.json` is not valid; it is not overwritten |

## The comfyui-server adapter

Shapes are from the image service (`origin/main` of its repository) and are recorded in
`tools/test/fixtures/comfyui-images/`. Each image takes four requests:

1. `POST /api/v1/capabilities/images/generate` with `prompt`, `negative_prompt`, `width`,
   `height`, `seed`, `checkpoint`, `pipeline` (when the entry names one), and `description` and `idempotency_key` (the service
   ignores these two until comfyui-server#223 and #224). The answer's `stored_outputs[0]`
   gives `filename`, `sha256`, `content_type`.
2. `GET .../prompt/{prompt_id}?v=new`: the only place the image id appears; matched to the
   stored output by `filename`.
3. `GET .../mine/{image_id}/url`: a presigned link.
4. `GET <link>`, without the key. The bytes must hash to the `sha256` from step 1.

Steps 1 to 3 send `Authorization: Bearer <key>`. Every request has a deadline
(`--timeout-seconds`, default 300). The key comes from `COMFYUI_SERVER_API_KEY` only; it is
not accepted as an option, never printed (error text from the service has it redacted) and
never written to the lock or a file. The generate request uses the service's defaults for
`steps`, CLIP and VAE (and `pipeline` when the entry has none); the manifest does not set them yet.

## Manual live run

Not part of the tests, and not run in building this tool. When comfyui-server is reachable:

1. Get an API key for comfyui-server (an agent fetches it from Infisical at the moment of use).
2. In a shell, set it without echoing it: `read -rs COMFYUI_SERVER_API_KEY; export COMFYUI_SERVER_API_KEY`.
3. Dry run first: `node assets.mjs <system>/assets.json --service fake` proves the manifest and the paths. Delete the files and `assets.lock.json` it wrote.
4. Run: `node assets.mjs <system>/assets.json --base-url <comfyui-server address>`.
5. Check: every `output` exists; `assets.lock.json` has `"service": "comfyui-server"`; open one `duotone` file and confirm it is grey.
6. Run it again: every line must say `skipped` and no request is made.
7. Look at the images before committing them, and check the prompts name no photographer.
