# ppu-paddle-ocr-serve

Production-grade REST API around [`ppu-paddle-ocr`](../../README.md) - Hono + Bun. POST an image, get OCR JSON.

Pick the path that fits you:

### A) Run the published image (no clone)

For deploying or just trying it - nothing to build, models are pre-baked.

```bash
docker run -p 8080:8080 ghcr.io/pt-perkasa-pilar-utama/ppu-paddle-ocr/serve:latest
curl -F file=@receipt.jpg http://localhost:8080/v1/ocr
```

Images publish to GitHub Container Registry on each release (slimmed with docker-slim). GPU users build the CUDA image from `Dockerfile.cuda`. Configure via `-e` env vars (see below).

### B) Clone & run from source

For developing or self-building. From the repo root:

```bash
cd apps/serve
bun install
cp .env.example .env          # optional - sane defaults otherwise
bun run dev                   # watch mode on http://localhost:8080
```

Or build the image yourself (from the **repo root**, the build context):

```bash
docker compose -f apps/serve/docker-compose.yml up --build
```

Open **http://localhost:8080/docs** for the Scalar API reference.

## Why

The library is a building block; this wraps it as a service you'd be comfortable running in production: one warmed `PaddleOcrService` shared behind a **bounded inference queue** (no OOM, no VRAM blow-up), graceful lifecycle, optional auth, Prometheus metrics, and OpenAPI docs.

## Endpoints

| Method | Path                      | Purpose                                                          |
| ------ | ------------------------- | ---------------------------------------------------------------- |
| POST   | `/v1/ocr`                 | Sync OCR - `multipart/form-data` (`file`) or JSON `{ source }`   |
| POST   | `/v1/detect`              | Detection only - boxes, no recognition (same input as `/v1/ocr`) |
| POST   | `/v1/document`            | Image or PDF to Markdown and blocks (`DOCUMENT_ENABLED=true`)    |
| POST   | `/v1/ocr/batch`           | Sync batch - JSON `{ sources: string[] }`                        |
| POST   | `/v1/ocr/stream`          | SSE - one event per image as it finishes                         |
| POST   | `/v1/ocr/async`           | Enqueue a batch -> `202 { taskId }`                              |
| GET    | `/v1/tasks/:id`           | Task status                                                      |
| GET    | `/v1/tasks/:id/result`    | Task result (409 until done)                                     |
| DELETE | `/v1/tasks/:id`           | Cancel a task                                                    |
| GET    | `/v1/models`              | Engines, strategies, defaults, state of optional stages          |
| GET    | `/health` / `/ready`      | Liveness / readiness (200 once warmed)                           |
| GET    | `/metrics`                | Prometheus                                                       |
| GET    | `/docs` / `/openapi.json` | Scalar UI / spec                                                 |

### Input

`POST /v1/ocr` accepts `multipart/form-data` with a `file` field, or JSON:

```jsonc
{
  "source": "data:image/jpeg;base64,...",
  "strategy": "per-line",
  "flatten": false,
  "engine": "opencv",
  "minimumConfidence": 0.5,
  "unwarp": true,
}
```

`minimumConfidence` (0 to 1) overrides `MIN_CONFIDENCE` for that request only; `0` disables the filter. The batch, stream, and async endpoints take the same field.

`unwarp` flattens a curled, folded, or tilted page before detection, and boxes stay in the coordinates of the image you sent. The model (about 30 MB) loads at startup only when the server runs with `UNWARPING_ENABLED=true`, and the stage then runs on every image by default. Send `unwarp: false` to skip it for one request. Send `unwarp: true` to a server started without `UNWARPING_ENABLED` and you get a `400` that names the setting. `/v1/detect`, `/v1/ocr/batch`, `/v1/ocr/stream`, and `/v1/ocr/async` take the field too, and multipart uploads take it as a form field. `GET /v1/models` reports `unwarping.enabled`. The stage adds about 300 ms per image on CPU and skips itself when the page is already flat.

`source` must be a `data:` URI or an `https` URL whose host is in `SOURCE_URL_ALLOWLIST` (empty = https disabled). **Local filesystem paths are rejected**, and URL fetches refuse redirects - so the API never reads arbitrary host files or gets steered off-allowlist. Uploads are sniffed by magic bytes; non-images get a `400`, not a `500`. An allowlisted host that cannot be reached (DNS, TLS, refused, or a redirect) is a `502` naming the host.

`POST /v1/document` takes an image or a PDF, as a `file` upload or JSON `{ source }`, and returns `{ pages }` with each page's `markdown`, `text`, `blocks`, and `rotation`. The options are `engine`, `orientation`, `textlineOrientation`, `tables`, `formulas`, `includeFurniture`, `unwarp`, and `password`. Start the server with `DOCUMENT_ENABLED=true` to load the models (about 186 MB, downloaded on the first start because the Docker images do not include them); without it, the route answers `400`. A PDF that is damaged, locked, or longer than `MAX_PDF_PAGES` (default 8) also gets a `400`. A page takes about 3 seconds on a laptop CPU, so raise `REQUEST_TIMEOUT_SECONDS` together with `MAX_PDF_PAGES`.

`POST /v1/detect` takes the same input (`file` or `{ source, engine?, unwarp? }`; `strategy`/`flatten` don't apply) and returns `{ boxes: [{ x, y, width, height }] }` - detection inference only, no recognition. `metadata` carries `speed`, `count`, and `engine`.

### Response format

Every JSON response uses a consistent envelope and carries the request id (also returned as the `X-Request-Id` header):

```jsonc
// success
{
  "status": "success",
  "version": "0.7.3",
  "metadata": { "id": "<request-id>", "speed": 0.27, "confidence": 0.95, "engine": "opencv", "strategy": "per-line" },
  "data": { "text": "...", "lines": [ ... ], "confidence": 0.95 }
}
// error
{ "status": "error", "version": "0.7.3", "data": { "message": "...", "requestId": "<request-id>" } }
```

`/metrics` is the only exception (Prometheus text). The spec at `/openapi.json` (rendered at `/docs`) is generated from the valibot schemas via `hono-openapi`.

## Configuration (env)

See [`.env.example`](.env.example) for the full annotated list.

| Var                                                    | Default            | Notes                                                               |
| ------------------------------------------------------ | ------------------ | ------------------------------------------------------------------- |
| `API_ENV`                                              | `development`      | `development` \| `production`                                       |
| `PORT` / `HOST`                                        | `8080` / `0.0.0.0` |                                                                     |
| `SECRET_KEY`                                           | -                  | If set, `Bearer <key>` required on `/v1/*` (`openssl rand -hex 32`) |
| `IP_WHITE_LIST` / `IP_DENY_LIST`                       | `*` / -            | Comma lists; `*` allows all (deny still applies)                    |
| `CORS_ORIGINS`                                         | `*`                | Comma list or `*`                                                   |
| `DOCS_ENABLED`                                         | `true`             | Serve `/docs` + `/openapi.json`                                     |
| `RATE_LIMIT_ENABLED`                                   | `true`             | Fixed-window per client IP on `/v1/*`                               |
| `RATE_LIMIT_PER_WINDOW` / `RATE_LIMIT_WINDOW_SECONDS`  | `120` / `60`       | `429` + `Retry-After` past the limit                                |
| `REQUEST_TIMEOUT_SECONDS`                              | `30`               |                                                                     |
| `MAX_UPLOAD_BYTES`                                     | `10485760`         | Per-image cap                                                       |
| `MAX_BATCH_IMAGES`                                     | `32`               |                                                                     |
| `EXECUTION_PROVIDERS`                                  | `cpu`              | Comma list, e.g. `cuda,cpu`                                         |
| `DEFAULT_STRATEGY`                                     | `per-line`         | `per-box` \| `per-line` \| `cross-line`                             |
| `DEFAULT_ENGINE`                                       | `opencv`           | `opencv` \| `canvas-native`                                         |
| `MIN_CONFIDENCE`                                       | `0.5` (library)    | Drop recognized items below this confidence; `0` disables           |
| `MAX_SIDE_LENGTH`                                      | `auto` (library)   | Detection size cap in px, or `auto` (scales with the input)         |
| `MAX_CROP_SOURCE_SIDE_LENGTH`                          | `2000` (library)   | Recognition crop-source cap in px; lower is faster on large uploads |
| `MODEL_DETECTION` / `MODEL_RECOGNITION` / `MODEL_DICT` | default v6 tiny    | Override model sources                                              |
| `UNWARPING_ENABLED`                                    | `false`            | Flatten curled pages, +300 ms per image (see Input)                 |
| `MAX_CONCURRENCY`                                      | `0` (auto)         | Auto = 1 on an accelerator, 4 on CPU                                |
| `MAX_QUEUE_DEPTH`                                      | `100`              | Excess inferences get `429` + `Retry-After`                         |
| `TASK_TTL_SECONDS`                                     | `600`              | Async task retention                                                |
| `SOURCE_URL_ALLOWLIST`                                 | -                  | Comma list of allowed https hosts                                   |

## Architecture

`bun test` runs HTTP-layer tests (no model load). The app imports the library from source via a tsconfig path (`../../src`), so no build step is needed in dev; it's a standalone package (its own `node_modules`), kept out of the library's workspace so the published package is unaffected.

Layout: shared infrastructure in `src/lib/` (config, queue, service, metrics, input, api-response), and one vertical slice per endpoint in `src/modules/<endpoint>/` (each a `createRoute` + handler registered on the `OpenAPIHono` app).

## Notes & limits

- **Concurrency model.** Single-image OCR flows through the shared queue. Batch endpoints use `batchRecognize`'s own bounded concurrency (defaults to the same value); they aren't additionally gated by the single-image queue.
- **Async tasks are in-memory** (per-instance). For multi-replica deployments, swap the `TaskStore` implementation for Redis/BullMQ behind the same interface.
- **GPU** throughput is the win for the CUDA image; on CPU, ONNX Runtime already saturates cores, so concurrency mainly bounds memory.
