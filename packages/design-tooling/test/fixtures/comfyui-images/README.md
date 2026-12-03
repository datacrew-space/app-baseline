Recorded response shapes of the image service, never from a live call.

- `generate-request-fields.json`: the field names of the generate request. `description` and
  `idempotency_key` are not in it yet.
- `generate-response.json`: the generate response, with `stored_outputs` (`filename`, `sha256`, `size`,
  `content_type`, `status`, `bucket`, `storage_key`, `error`). The response has no `image_id`.
- `prompt-new.json`: `GET /prompt/{prompt_id}?v=new`. This is where `image_id` comes from, matched to
  `stored_outputs` by `filename`.
- `render-url.json`: the answer of `GET /mine/{image_id}/url`.

The test overwrites `sha256` and `size` with those of the bytes it serves.
