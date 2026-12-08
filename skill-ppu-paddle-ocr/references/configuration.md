# `PaddleOptions` - full configuration reference

This is the complete option surface of `PaddleOcrService`. Every field is optional; defaults are calibrated for receipts and printed documents at typical phone-camera resolutions.

## Top-level shape

```ts
type PaddleOptions = {
  model?: ModelPathOptions;
  detection?: DetectionOptions;
  recognition?: RecognitionOptions;
  debugging?: DebuggingOptions;
  session?: SessionOptions;
  sessions?: Partial<Record<ModelRole, SessionOptions>>; // one model's options over `session`
  processing?: ProcessingOptions;
  unwarping?: UnwarpingOptions;
  document?: DocumentOptions;
};
```

Constructor merges your options into the defaults via deep-merge - partial overrides work as expected (`{ recognition: { strategy: "per-box" } }` does not wipe the rest of the recognition defaults).

---

## `ModelPathOptions`

| Property               | Type                    | Default                                           | Notes                                                                                                                                        |
| ---------------------- | ----------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `detection`            | `string \| ArrayBuffer` | PP-OCRv6 small `.ort` from GitHub                 | Path, URL, or buffer. `.ort` is faster to load than `.onnx`. Prefer a preset like `V6_SMALL_MODEL`.                                          |
| `recognition`          | `string \| ArrayBuffer` | PP-OCRv6 small `.ort` from GitHub                 | Same. INT8 quantized variants accepted.                                                                                                      |
| `charactersDictionary` | `string \| ArrayBuffer` | Unified `ppocrv6_dict.txt`                        | **Leave a trailing newline** in the file or you drop the last char.                                                                          |
| `unwarping`            | `string \| ArrayBuffer` | `UNWARPING_MODEL_URL` (`UVDoc_grid.onnx`, ~30 MB) | Document unwarping model. Loaded only when `unwarping.enabled` is set. Must output the deformation grid; the stock `UVDoc.onnx` is rejected. |

If you switch language, you must replace **at minimum** the `recognition` model and the `charactersDictionary`. The detection model is largely language-agnostic and the same checkpoint works across most scripts (Arabic and CJK have language-specific detection variants in the model repo if you need them).

---

## `DetectionOptions`

Controls preprocessing and post-filtering for the detection model.

| Property               | Type                       | Default                 | Notes                                                                                        |
| ---------------------- | -------------------------- | ----------------------- | -------------------------------------------------------------------------------------------- |
| `mean`                 | `[number, number, number]` | `[0.485, 0.456, 0.406]` | Per-channel mean for input normalization (R, G, B). Don't change without reason.             |
| `stdDeviation`         | `[number, number, number]` | `[0.229, 0.224, 0.225]` | Per-channel std dev. Same - these match PP-OCR's training distribution (v5 and v6 share it). |
| `maxSideLength`        | `number`                   | `640`                   | Longest input side in px. Larger images get scaled down before inference.                    |
| `paddingVertical`      | `number`                   | `0.4`                   | Fractional padding added to each detected box vertically.                                    |
| `paddingHorizontal`    | `number`                   | `0.6`                   | Same, horizontally.                                                                          |
| `minimumAreaThreshold` | `number`                   | `20`                    | Drop detected boxes smaller than this area (px^2). Filters noise.                            |

**When to tune:**

- `maxSideLength`: `"auto"` (default) scales the cap with the input, clamp(0.75 x longest, 960, 1920); pin a number for a fixed cap (lower for throughput, higher for small text on mid-size images).
- `paddingHorizontal` / `paddingVertical`: increase if recognition is clipping the first/last character of lines (a sign the box is too tight). Decrease if neighbouring lines are merging.
- `minimumAreaThreshold`: raise if you're getting spurious boxes on noise; lower if you're missing single-character or punctuation-only boxes.
- `mean` / `stdDeviation`: don't touch unless you're using a custom-trained model with different normalization stats.

---

## `RecognitionOptions`

Controls the recognition stage's preprocessing and batching strategy.

| Property                  | Type                                      | Default      | Notes                                                                                                                                                          |
| ------------------------- | ----------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `imageHeight`             | `number`                                  | `48`         | Fixed height (px) for resized text-line crops; widths are proportional.                                                                                        |
| `strategy`                | `"per-box" \| "per-line" \| "cross-line"` | `"per-line"` | Batching strategy. See SKILL.md for trade-offs.                                                                                                                |
| `crossLineWidthFactor`    | `number`                                  | `1.0`        | Width multiplier for `cross-line` bin-packing. Only used with `cross-line`.                                                                                    |
| `minimumConfidence`       | `number`                                  | `0.5`        | Drop items below this confidence (0 disables); symbol-only items need +0.3.                                                                                    |
| `charactersDictionary`    | `string[]`                                | `[]`         | Loaded dict for decoding. Set automatically by `initialize()`; don't override.                                                                                 |
| `maxCropSourceSideLength` | `number`                                  | `2000`       | Longest side (px) for the canvas recognition crops are cut from. Independent of `detection.maxSideLength` (that only resizes the detector's own input tensor). |
| `mainThreadYieldMs`       | `number`                                  | `0`          | Pause (ms) before each recognition inference. The web entry defaults it to `10` on the main thread (not in workers) so the page keeps painting; `0` disables.  |
| `recBatchSize`            | `number`                                  | `6`          | Crops per batched inference (~35% faster, equal-or-better accuracy). `1` = sequential; auto-clamped on fixed-batch models.                                     |
| `rotateVerticalCrops`     | `boolean`                                 | `true`       | Rotate tall crops (h/w >= 1.5) 90deg CCW before recognition - vertical lines, no model cost.                                                                   |
| `spaceRecovery`           | `boolean`                                 | `false`      | Emit word spaces the CTC decode drops when the space class is a strong runner-up.                                                                              |

**When to tune:**

- `imageHeight`: larger (e.g. `64`) can help on very small/dense text at the cost of latency. Most users should leave it at `48`.
- `strategy`: pick based on workload - see the strategy table in SKILL.md.
- `crossLineWidthFactor`: only meaningful with `cross-line`. Try `1.2`-`1.5` for slight throughput wins; `2.0+` starts to hurt accuracy on receipts.
- `charactersDictionary`: this is set internally from `model.charactersDictionary` during `initialize()`. Setting it directly is a footgun - use `model.charactersDictionary` instead, or `recognize(image, { dictionary })` for one-off overrides.
- `maxCropSourceSideLength`: this is a speed/accuracy trade-off, not a bug fix with one right answer - lower it (e.g. `1000`) if you'd rather trade some accuracy for speed on large sources; raise it (or set it near your largest expected input's longest side) if you want recognition to always crop at native resolution regardless of source size.
- `mainThreadYieldMs`: only matters when running `ppu-paddle-ocr/web` on the page's main thread (no worker); raise it toward a frame budget (`16`-`32`) if the page still feels janky during OCR, set `0` for the fastest total time at the cost of a frozen tab. Prefer moving the service into a Web Worker over tuning this.

---

## `DebuggingOptions`

| Property      | Type      | Default | Notes                                                                                              |
| ------------- | --------- | ------- | -------------------------------------------------------------------------------------------------- |
| `verbose`     | `boolean` | `false` | Logs each pipeline step to console with `[PaddleOcrService:*]` tags.                               |
| `debug`       | `boolean` | `false` | Writes intermediate frames (preprocessed input, detection mask, crops) to disk. **Node/Bun only.** |
| `debugFolder` | `string`  | `"out"` | Output directory for debug frames, relative to `process.cwd()`.                                    |

`verbose` is cheap and great for first-time setup. `debug` writes a lot of files - only enable when investigating a specific image's accuracy issue, then turn back off.

---

## `SessionOptions`

This is `InferenceSession.SessionOptions` from `onnxruntime-common`, plus a couple of typed convenience defaults. Anything ONNX Runtime accepts works here.

| Property                 | Type                                                       | Default                                   | Notes                                                                                             |
| ------------------------ | ---------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `executionProviders`     | `string[] \| ExecutionProviderConfig[]`                    | `["cpu"]` (Node), auto WebGPU->WASM (web) | Override only with reason.                                                                        |
| `graphOptimizationLevel` | `"disabled" \| "basic" \| "extended" \| "layout" \| "all"` | `"all"`                                   | Leave at `"all"` unless debugging an ORT bug.                                                     |
| `enableCpuMemArena`      | `boolean`                                                  | `true`                                    | Memory arena allocator. Disable only on tight RAM.                                                |
| `enableMemPattern`       | `boolean`                                                  | `true`                                    | Reuse memory patterns across runs.                                                                |
| `executionMode`          | `"sequential" \| "parallel"`                               | `"sequential"`                            | Parallel rarely helps for OCR-shaped graphs.                                                      |
| `interOpNumThreads`      | `number`                                                   | `0`                                       | `0` = ORT picks. Set explicitly only when pinning.                                                |
| `intraOpNumThreads`      | `number`                                                   | `0`                                       | Same.                                                                                             |
| `onSessionFallback`      | `(error: unknown) => void`                                 | -                                         | Fired when the requested providers fail and the service retries on `cpu`/`wasm`. Not sent to ORT. |

**Common patterns:**

- **Force WASM in browsers** (e.g. for benchmark parity or to debug a WebGPU regression):

  ```ts
  new PaddleOcrService({
    session: { executionProviders: ["wasm"], graphOptimizationLevel: "all" },
  });
  ```

- **CUDA on Node** (requires `onnxruntime-node` built with CUDA):

  ```ts
  new PaddleOcrService({
    session: { executionProviders: [{ name: "cuda", deviceId: 0 }] },
  });
  ```

- **CoreML on macOS Node**:

  ```ts
  new PaddleOcrService({
    session: { executionProviders: ["coreml", "cpu"] },
  });
  ```

- **GPU for fixed-shape models only** (`sessions` keys are the `model` keys; script recognizers count as `recognition`). On CUDA, layout and UVDoc got faster, while models fed lines of many widths got slower:

  ```ts
  new PaddleOcrService({
    session: { executionProviders: ["cpu"] },
    sessions: {
      layout: { executionProviders: ["cuda"] },
      unwarping: { executionProviders: ["cuda"] },
    },
  });
  ```

- **Detect a silent drop to CPU** (the service retries on `cpu`/`wasm` when the
  requested providers fail to build a session):

  ```ts
  let degraded: unknown = null;
  const service = new PaddleOcrService({
    session: {
      executionProviders: [{ name: "cuda", deviceId: 0 }, "cpu"],
      onSessionFallback: (error) => (degraded ||= error),
    },
  });
  await service.initialize();
  if (degraded) {
    // Acceleration was dropped. Fail over to your own runtime profile.
  }
  ```

---

## `ProcessingOptions`

| Property | Type                          | Default    | Notes                                                      |
| -------- | ----------------------------- | ---------- | ---------------------------------------------------------- |
| `engine` | `"opencv" \| "canvas-native"` | `"opencv"` | OpenCV is more accurate; canvas-native skips the WASM dep. |

The `/web` build always uses `canvas-native` - this flag is silently ignored there.

---

## `UnwarpingOptions`

Controls the document unwarping stage, which flattens a photo of a curled, folded, or tilted page before text detection. Off by default.

| Property           | Type                 | Default        | Notes                                                                                                                                                                                                                                                                     |
| ------------------ | -------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`          | `boolean`            | `false`        | Load the unwarping model during `initialize()` and unwarp every image unless a call passes `unwarp: false`. Adds ~30 MB and ~300 ms per image.                                                                                                                            |
| `method`           | `"uvdoc" \| "arbdr"` | `"uvdoc"`      | `"arbdr"` loads ArbDR's three models (~95 MB, `model.arbdrLnet`/`arbdrCnet`/`arbdrFnet`): about twice UVDoc's time, 0.8603 vs 0.7794 word F1 on 130 DocUNet photos. Its flat check is the bend after scale and rotation are removed. `model.unwarping` with ArbDR throws. |
| `flatLimitDegrees` | `number`             | `1`, ArbDR `2` | Below this the page is left alone. UVDoc: grid distortion; flat pages measured a median of 1.3 (95th percentile about 2.5), curled photos 5.0, so use about 3 when unwarping every page. ArbDR: bend; flat pages about 0.7, curled photos 3.9.                            |
| `skipLandscape`    | `boolean`            | `false`        | Skip pages wider than tall without running the model: its input is portrait, so flat slides measure as bent.                                                                                                                                                              |

`DEFAULT_UNWARPING_OPTIONS` holds the default. Enable it for photos of curled, folded, or tilted paper, not for flat scans or screenshots. The model override is `model.unwarping` (see `ModelPathOptions`). Related exports: `UNWARPING_MODEL_URL` and the types `UnwarpingOptions`, `UnwarpResult`, `UnwarpMapping`, `UnwarpSkipReason` (`"flat" | "no-gain" | "folded" | "out-of-frame" | "landscape"`). `unwarp()` results carry `distortion` (degrees; `null` when the model did not run).

`service.unwarp(image)` returns an `UnwarpResult`: `{ status: "unwarped"; canvas; mapping }` or `{ status: "skipped"; reason; canvas }` (the input unchanged). `mapping.boxToSource(box)` and `mapping.pointToSource(x, y)` translate positions on the flattened page to the input photo. `recognize()` and `detect()` always return boxes in the coordinates of the image passed in.

---

## `DocumentOptions`

Controls `recognizeDocument()`. It does not affect `recognize()` or `detect()`.

| Property              | Type                    | Default | Description                                                             |
| --------------------- | ----------------------- | ------- | ----------------------------------------------------------------------- |
| `enabled`             | `boolean`               | `false` | Load the document models during `initialize()`                          |
| `orientation`         | `boolean`               | `true`  | Turn the page upright (7 MB)                                            |
| `textlineOrientation` | `boolean`               | `true`  | Read lines that may be upside down both ways (1 MB)                     |
| `tables`              | `boolean \| "accurate"` | `true`  | Read table structure (8 MB); `"accurate"` adds 497 MB                   |
| `formulas`            | `boolean`               | `true`  | Read formulas as LaTeX (41 MB)                                          |
| `scripts`             | `DocumentScript[]`      | `[]`    | Presets, or `"hebrew"`, that also read every line (one model per entry) |

Per call, `RecognizeDocumentOptions` takes the stage switches, `includeFurniture` (default `false`), `unwarp`, and two hooks: `textLines({ canvas, sameFrame, regions, formulasRead })` returns the text lines instead of the detector (a line with `text` keeps it; the recognizer reads the rest), and `readFormula({ region, regions, sameFrame })` returns `false` to read a formula region as text. Model overrides in `model`: `layout`, `orientation`, `textlineOrientation`, `table`, `accurateTable`, `tableCells`, `formulaEncoder`, `formulaDecoder`, `formulaDecoderWithPast`, and `formulaTokenizer`. A `formulaDecoder` given without `formulaDecoderWithPast` decodes without a cache. `layout: LAYOUT_V4_MODEL_URL` picks PP-DocLayoutV4 (137 MB); V3 stays the default because tables scored lower with V4.

## `RecognizeOptions` (per-call)

These are passed as the second argument to `recognize()`, not on the constructor.

| Property     | Type                                      | Default             | Notes                                                                                                                                                                                  |
| ------------ | ----------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flatten`    | `boolean`                                 | `false`             | Return `FlattenedPaddleOcrResult` instead of grouped lines.                                                                                                                            |
| `strategy`   | `"per-box" \| "per-line" \| "cross-line"` | service             | Override the recognition strategy for this call only.                                                                                                                                  |
| `dictionary` | `string \| ArrayBuffer`                   | service             | Custom dictionary for this call. **Disables result cache.**                                                                                                                            |
| `noCache`    | `boolean`                                 | `false`             | Bypass the in-memory result cache.                                                                                                                                                     |
| `unwarp`     | `boolean`                                 | `unwarping.enabled` | Flatten the page before detection for this call. `true` throws on a service built without `unwarping: { enabled: true }`. Does not bypass the cache; it selects a different cache key. |

`strategy` and `dictionary` overrides do **not** mutate the service's defaults - they only apply to that single call. To swap the service-wide config, use `changeRecognitionModel` / `changeTextDictionary`.

## `DetectOptions` (per-call)

Passed as the second argument to `detect()`. Extends `DetectionOptions`, so every tuning field above (`maxSideLength`, `minimumAreaThreshold`, `paddingVertical`, `paddingHorizontal`, `mean`, `stdDeviation`) may also be set here as a single-call override, plus:

| Property      | Type      | Default             | Notes                                                                                                                    |
| ------------- | --------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `crop`        | `boolean` | `false`             | Return each region PNG-encoded as `ArrayBuffer`, index-aligned with `boxes`. Not on RN.                                  |
| `saveCropsTo` | `string`  | -                   | Folder where each crop is written as `crop_NNN.png`. Node/Bun only; ignored on web/mobile.                               |
| `unwarp`      | `boolean` | `unwarping.enabled` | Flatten the page before detection for this call. Boxes stay in photo coordinates; crops are cut from the flattened page. |

Like `RecognizeOptions`, per-call tuning does not mutate the service defaults.
