Recorded shapes from the image service (`origin/main` of its repository), read 2026-11-23, never from a live call.

- `generate-request-fields.json`: the field names of `GenerateImageRequest`
  (`src/comfyui_server/server/capabilities/images/models.py`). `description` and
  `idempotency_key` are not in it yet (comfyui-server#223, #224).
- `generate-response.json`: `GenerateImageResponse`, with `stored_outputs` as built by
  `render_store.store_render` (`filename`, `sha256`, `size`, `content_type`, `status`, `bucket`,
  `storage_key`, `error`). The response has no `image_id`.
- `prompt-new.json`: `GET /prompt/{prompt_id}?v=new`, as built by `finalize.build_prompt_outputs`.
  This is where `image_id` comes from, matched to `stored_outputs` by `filename`.
- `render-url.json`: `RenderUrlResponse` from `GET /mine/{image_id}/url`.

The test overwrites `sha256` and `size` with those of the bytes it serves.
