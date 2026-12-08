// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { DocumentHooks } from "./core/document/hooks.js";
import type { ModelPreset } from "./model-catalogue.js";

/**
 * The image processing engine to use for preprocessing.
 *
 * - `"opencv"` - Uses OpenCV.js (`ImageProcessor` / `Contours` from `ppu-ocv`).
 *   More accurate region detection; recommended for production use. **(default)**
 * - `"canvas-native"` - Uses pure HTML Canvas operations (`CanvasProcessor` from `ppu-ocv/canvas`).
 *   No OpenCV dependency; suitable for lightweight or browser-extension environments.
 */
export type ProcessingEngine = "opencv" | "canvas-native";

/**
 * Paths to the OCR model and dictionary files.
 *
 * **Preset models** (import from `"ppu-paddle-ocr"`):
 *
 * - **PP-OCRv6**: `V6_TINY_MODEL` (default), `V6_SMALL_MODEL`, `V6_MEDIUM_MODEL`
 * - **PP-OCRv5**: `V5_EN_MOBILE_MODEL`, `V5_EN_MOBILE_INT8_MODEL`, `V5_EN_SERVER_MODEL`, `V5_MOBILE_MODEL`, `V5_SERVER_MODEL`
 * - **PP-OCRv5 Languages**: `V5_ARABIC_MOBILE_MODEL`, `V5_CYRILLIC_MOBILE_MODEL`, `V5_DEVANAGARI_MOBILE_MODEL`, `V5_GREEK_MOBILE_MODEL`, `V5_ESLAV_MOBILE_MODEL`, `V5_KOREAN_MOBILE_MODEL`, `V5_LATIN_MOBILE_MODEL`, `V5_TAMIL_MOBILE_MODEL`, `V5_TELUGU_MOBILE_MODEL`, `V5_THAI_MOBILE_MODEL`
 * - **PP-OCRv4**: `V4_EN_MOBILE_MODEL`, `V4_MOBILE_MODEL`, `V4_SERVER_MODEL`, `V4_SERVER_DOC_MODEL`
 * - **PP-OCRv3**: `V3_MOBILE_MODEL`, `V3_JAPANESE_MOBILE_MODEL`
 *
 * Or provide granular custom paths for `detection`, `recognition`, `charactersDictionary`.
 *
 * @example
 * ```ts
 * import { PaddleOcrService, V6_SMALL_MODEL } from "ppu-paddle-ocr";
 * const service = new PaddleOcrService({ model: V6_SMALL_MODEL });
 * ```
 */
export type ModelPathOptions = {
  /**
   * Onnx file buffer or path for the text detection model.
   * Required if not using the library's built‑in default model.
   */
  detection?: ArrayBuffer | string;

  /**
   * Onnx file buffer or path for the text recognition model.
   * Required if not using the library's built‑in default model.
   */
  recognition?: ArrayBuffer | string;

  /**
   * Onnx file buffer or path for the character dictionary.
   * Required if not using the library's built‑in default dictionary (en_dict.txt).
   */
  charactersDictionary?: ArrayBuffer | string;

  /**
   * Onnx file buffer or path for the document unwarping model. Loaded only
   * when `unwarping.enabled` is set. Defaults to the built-in model
   * (`UNWARPING_MODEL_URL`).
   *
   * The model must take a `[1, 3, 712, 488]` image and return the deformation
   * grid as `[1, 2, rows, columns]`. The stock PaddleOCR `UVDoc.onnx` returns a
   * corrected image instead and is rejected; `examples/export-unwarping-grid-onnx.py`
   * converts it.
   */
  unwarping?: ArrayBuffer | string;

  /** ArbDR's L-Net, with `unwarping.method: "arbdr"`, as are the next two. */
  arbdrLnet?: ArrayBuffer | string;

  /** ArbDR's C-Net. */
  arbdrCnet?: ArrayBuffer | string;

  /** ArbDR's F-Net. */
  arbdrFnet?: ArrayBuffer | string;

  /** Layout model: PP-DocLayoutV3 (default), V4 (`LAYOUT_V4_MODEL_URL`) or V2. Document pipeline only, as are all below. */
  layout?: ArrayBuffer | string;

  /** Page orientation model (PP-LCNet doc_ori). */
  orientation?: ArrayBuffer | string;

  /** Text line orientation model (PP-LCNet textline_ori). */
  textlineOrientation?: ArrayBuffer | string;

  /** Table structure model (SLANet or SLANet_plus, 488 px input). */
  table?: ArrayBuffer | string;

  /** SLANeXt model, 512 px input. Only with `document.tables: "accurate"`, as is the next. */
  accurateTable?: ArrayBuffer | string;

  /** Table cell detection model (RT-DETR-L table_cell_det). */
  tableCells?: ArrayBuffer | string;

  /**
   * Formula image encoder. The three formula files belong to one model, so
   * replace them together.
   */
  formulaEncoder?: ArrayBuffer | string;

  /**
   * Formula decoder that reads every token so far. Given without
   * `formulaDecoderWithPast`, it decodes alone, without a cache.
   */
  formulaDecoder?: ArrayBuffer | string;

  /**
   * Formula decoder step that reads one token and the key and value cache
   * that `formulaDecoder` returns (`present.*` outputs, `past_key_values.*`
   * inputs, as optimum exports them).
   */
  formulaDecoderWithPast?: ArrayBuffer | string;

  /** The formula model's Hugging Face `tokenizer.json` (byte-level BPE). */
  formulaTokenizer?: ArrayBuffer | string;
};

/**
 * Controls verbose output and image dumps for debugging OCR.
 */
export type DebuggingOptions = {
  /**
   * Enable detailed logging of each processing step.
   * @default false
   */
  verbose?: boolean;

  /**
   * Save intermediate image data to disk for inspection.
   * @default false
   */
  debug?: boolean;

  /**
   * Directory where debug images will be written.
   * Relative to the current working directory.
   * @default "out"
   */
  debugFolder?: string;
};

/**
 * Parameters for the text detection preprocessing and filtering stage.
 */
export type DetectionOptions = {
  /**
   * Per-channel mean values used to normalize input pixels [R, G, B].
   * @default [0.485, 0.456, 0.406]
   */
  mean?: [number, number, number];

  /**
   * Per-channel standard deviation values used to normalize input pixels [R, G, B].
   * @default [0.229, 0.224, 0.225]
   */
  stdDeviation?: [number, number, number];

  /**
   * Maximum dimension (longest side) for input images, in pixels.
   * Images above this size will be scaled down, maintaining aspect ratio;
   * images below it are processed at native resolution (never upscaled).
   *
   * `"auto"` (the default) scales the cap with the input so small text
   * survives on large photos without manual tuning:
   * `clamp(0.75 * longestSide, 960, 1920)`. Inputs up to ~1280px behave
   * exactly like a fixed 960; a 2400px phone screenshot detects at 1800;
   * a 4K photo at 1920 instead of being crushed to a quarter scale.
   * @default "auto"
   */
  maxSideLength?: number | "auto";

  /**
   * Padding applied to each detected box vertical as a fraction of its height
   * @default 0.4
   */
  paddingVertical?: number;

  /**
   * Padding applied to each detected box vertical as a fraction of its height
   * @default 0.6
   */
  paddingHorizontal?: number;

  /**
   * Remove detected boxes with area below this threshold, in pixels.
   * @default 20
   */
  minimumAreaThreshold?: number;
};

/**
 * Strategy for recognizing text in detected regions.
 *
 * - `"per-box"` - Each detected box is recognized individually (highest crop isolation, n inferences).
 * - `"per-line"` - Boxes on the same line are merged and recognized together (fewer inferences, good accuracy).
 * - `"cross-line"` - Crops are packed into uniform-width batches across lines to minimize inference count.
 *
 * @default "per-line"
 */
export type RecognitionStrategy = "per-box" | "per-line" | "cross-line";

/**
 * Parameters for the text recognition preprocessing stage.
 */
export type RecognitionOptions = {
  /**
   * Fixed height for input images, in pixels.
   * Models will resize width proportionally.
   * @default 48
   */
  imageHeight?: number;

  /**
   * Recognition strategy for processing detected text regions.
   * - `"per-box"` - Each box recognized individually (highest crop isolation, n inferences)
   * - `"per-line"` - Same-line boxes merged per line (fewer inferences, good accuracy)
   * - `"cross-line"` - Crops packed into uniform-width batches across lines (fewest inferences)
   * @default "per-line"
   */
  strategy?: RecognitionStrategy;

  /**
   * Drop recognized items whose confidence is below this value (0 disables).
   * Mirrors upstream PaddleOCR's `drop_score`: noise regions (hatch patterns,
   * logos, barcodes) read as text at 0.2-0.45 confidence, while real text
   * measures 0.65+.
   * @default 0.5
   */
  minimumConfidence?: number;

  /**
   * Width multiplier for the cross-line strategy's bin-packing target.
   * The batch target width is computed as `maxLineWidth x factor`.
   * Larger values pack more lines per batch (fewer inferences, potentially
   * lower accuracy); smaller values keep lines isolated (more inferences).
   *
   * Only used when `strategy` is `"cross-line"`.
   * @default 1.0
   */
  crossLineWidthFactor?: number;

  /**
   * A list of loaded character dictionary (string) for
   * recognition result decoding.
   */
  charactersDictionary: string[];

  /**
   * Maximum dimension (longest side) for the canvas recognition crops are
   * cut from, in pixels. Images above this size are downscaled first
   * (boxes are rescaled to match, then results are scaled back up to
   * original-image coordinates); images below it are cropped at native
   * resolution, unaffected by this option.
   *
   * This is independent of `detection.maxSideLength` - that only resizes
   * the detector's own input tensor and never touches the source canvas
   * recognition crops come from. On a far-oversized source (e.g. a
   * 4961x7016 full-page scan), skipping this cap means paying full-resolution
   * decode plus dozens of full-res per-line crop costs, unrelated to
   * detection or model inference itself.
   *
   * This is a speed/accuracy trade-off you control: lower it for faster
   * recognition on large sources at some accuracy cost; raise it (or set it
   * near your largest expected input) to always crop at native resolution.
   * @default 2000
   */
  maxCropSourceSideLength?: number;

  /**
   * Milliseconds to pause before each recognition inference, yielding the
   * event loop so a browser page stays responsive. WASM inference blocks
   * the thread it runs on, and consecutive `await`s resolve as microtasks -
   * without a macrotask boundary between inferences, the page cannot paint
   * or handle input until the whole image is done. `0` disables the pause.
   *
   * Only meaningful on the web main thread; a Web Worker is still the
   * better home for OCR (see the README's Web Workers section), and Node,
   * Bun, workers, and React Native have nothing to yield to.
   *
   * With batched recognition (`recBatchSize` > 1) the pause fires once per
   * batch rather than per crop.
   * @default 0 - except `ppu-paddle-ocr/web` on the main thread, where it
   * defaults to 10.
   */
  mainThreadYieldMs?: number;

  /**
   * Crops per batched recognition inference. Crops are width-sorted and
   * stacked into one `[N, 3, height, W]` tensor per chunk, cutting per-call
   * overhead on images with many lines. `1` disables batching (the previous
   * one-crop-per-inference behavior). Automatically forced to `1` when the
   * loaded recognition model has a fixed batch dimension. Padding
   * replicates each crop's edge pixels and rows decode only their own
   * share of the output sequence, so batched accuracy matches or beats
   * sequential on the reference corpus while running ~35% faster.
   * @default 6
   */
  recBatchSize?: number;

  /**
   * Rotate a detected crop 90 degrees counter-clockwise before recognition
   * when it is markedly taller than wide (height/width >= 1.5), upstream
   * PaddleOCR's convention for vertical text lines. No model involved.
   * @default true
   */
  rotateVerticalCrops?: boolean;

  /**
   * Recover inter-word spaces the greedy CTC decode drops: when the space
   * class is a strong runner-up at a character timestep, emit the space.
   * Helps Latin text where models collapse word gaps; off by default because
   * it can add spurious spaces in dense symbol runs.
   * @default false
   */
  spaceRecovery?: boolean;
};

/**
 * Options for individual recognize() calls.
 */
export type RecognizeOptions = Pick<
  RecognitionOptions,
  "minimumConfidence" | "spaceRecovery" | "rotateVerticalCrops" | "recBatchSize"
> & {
  /**
   * Return flattened results instead of grouped by lines.
   * @default false
   */
  flatten?: boolean;

  /**
   * Override the recognition strategy for this call.
   * If omitted, the strategy from the service options is used.
   */
  strategy?: RecognitionStrategy;

  /**
   * Custom character dictionary for this specific call.
   * If provided, caching will be disabled for this call.
   */
  dictionary?: string | ArrayBuffer;

  /**
   * Disable caching for this specific call.
   * @default false
   */
  noCache?: boolean;

  /**
   * Flatten the page before detection for this call, overriding
   * `unwarping.enabled`. `true` requires a service constructed with
   * `unwarping: { enabled: true }`, which is what loads the model.
   */
  unwarp?: boolean;
};

/**
 * Options for individual detect() calls.
 *
 * Extends the constructor-level {@link DetectionOptions}, so every detection
 * tuning field (`maxSideLength`, `minimumAreaThreshold`, paddings, `mean`,
 * `stdDeviation`) can also be overridden per call.
 */
export type DetectOptions = DetectionOptions & {
  /**
   * Crop each detected region and return it as a PNG-encoded `ArrayBuffer`,
   * index-aligned with the returned `boxes`.
   *
   * Not supported on React Native (the Skia canvas cannot be encoded).
   * @default false
   */
  crop?: boolean;

  /**
   * Directory where each crop is saved as `crop_NNN.png`.
   * Node/Bun only; ignored on web and mobile.
   */
  saveCropsTo?: string;

  /**
   * Flatten the page before detection for this call, overriding
   * `unwarping.enabled`. `true` requires a service constructed with
   * `unwarping: { enabled: true }`, which is what loads the model.
   */
  unwarp?: boolean;
};

/**
 * Batch controls: concurrency, error handling, progress, and cancellation.
 */
export type BatchControlOptions = {
  /**
   * Maximum number of images processed concurrently.
   *
   * `"auto"` (default) picks `1` when an accelerator execution provider
   * (e.g. CUDA, WebGPU) is configured - a shared inference session serializes
   * device work anyway and parallel runs would stack VRAM - and a small CPU
   * default otherwise, to overlap JS preprocessing with native inference.
   * @default "auto"
   */
  concurrency?: number | "auto";

  /**
   * When `true`, a failing image does not abort the batch: its slot is filled
   * with a `{ status: "rejected", reason }` entry. When `false` (default), the
   * first failure rejects the whole call, matching `recognize()`.
   * @default false
   */
  settle?: boolean;

  /**
   * Cancels the batch. Pending images are not scheduled and the call rejects
   * with an `AbortError`. In-flight inferences are allowed to finish but their
   * results are discarded.
   */
  signal?: AbortSignal;

  /**
   * Invoked after each image settles with the running completed count and the
   * total (when the input length is known up front, e.g. an array).
   */
  onProgress?: (done: number, total: number | undefined) => void;
};

/**
 * Options for `batchRecognize()` / `batchRecognizeStream()`: the
 * {@link RecognizeOptions} applied to every image, and the batch controls.
 */
export type BatchRecognizeOptions = RecognizeOptions & BatchControlOptions;

/** Stages of the document pipeline that can be turned off. Layout always runs. */
export type DocumentStageOptions = {
  /**
   * Turn a sideways or upside-down page upright (about 7 MB).
   * @default true
   */
  orientation?: boolean;

  /**
   * Straighten a page tilted by 1 to 45 degrees. It needs no model.
   * @default true
   */
  deskew?: boolean;

  /**
   * Turn upside-down text lines before they are read (about 1 MB).
   * @default true
   */
  textlineOrientation?: boolean;

  /**
   * Read the rows, columns and merged cells of tables (about 8 MB). When off,
   * a table is returned as text.
   * @default true
   */
  tables?: boolean;

  /**
   * Read formulas as LaTeX (about 41 MB). When off, formulas go through text
   * recognition.
   * @default true
   */
  formulas?: boolean;
};

/** A preset, or `"hebrew"` for the Hebrew reader (about 55 MB). */
export type DocumentScript = ModelPreset | "hebrew";

/**
 * Controls the document pipeline behind `recognizeDocument()`, which returns
 * layout blocks and Markdown. It does not change `recognize()` or `detect()`.
 */
export type DocumentOptions = Omit<DocumentStageOptions, "tables"> & {
  /**
   * Read the rows, columns and merged cells of tables. When off, a table is
   * returned as text.
   *
   * `true` uses a small model (about 8 MB). `"accurate"` also loads two large
   * ones (about 497 MB), uses them where they agree on the cells of every row,
   * and uses the small model elsewhere. Each table took about 2 seconds more
   * with onnxruntime-node on an Apple silicon CPU, and about 9 seconds with
   * onnxruntime-web on one thread. It has not been tested in a real browser or
   * on React Native.
   * @default true
   */
  tables?: boolean | "accurate";

  /**
   * Load the document models during `initialize()`: about 186 MB with every
   * stage on, of which layout is 130 MB.
   * @default false
   */
  enabled?: boolean;

  /**
   * Presets whose recognizers also read the page, for text in scripts the main
   * model lacks, such as `["v5-thai-mobile"]`, or `"hebrew"` for Hebrew. Each
   * line keeps its best reading, judged by confidence and length. Each entry
   * loads one more model, and reads every line.
   * @default []
   */
  scripts?: DocumentScript[];
};

/**
 * Options for `recognizeDocument()`. A stage set here overrides the
 * constructor for this call; `true` needs a stage the constructor loaded.
 */
export type RecognizeDocumentOptions = DocumentStageOptions &
  DocumentHooks & {
    /**
     * Keep page headers, footers and page numbers in `markdown`. They are always
     * in `blocks` and `text`.
     * @default false
     */
    includeFurniture?: boolean;

    /**
     * Flatten the page for this call, overriding `unwarping.enabled`. `true`
     * requires a service constructed with `unwarping: { enabled: true }`.
     */
    unwarp?: boolean;
  };

/** Options for `batchRecognizeDocument()` / `batchRecognizeDocumentStream()`. */
export type BatchRecognizeDocumentOptions = RecognizeDocumentOptions & BatchControlOptions;

/**
 * Controls the image processing backend.
 */
export type ProcessingOptions = {
  /**
   * The image processing engine used for detection preprocessing and
   * recognition resizing.
   *
   * - `"opencv"` - Uses OpenCV.js via `ppu-ocv` (more accurate, **default**).
   * - `"canvas-native"` - Pure canvas operations via `ppu-ocv/canvas` (no OpenCV dependency).
   *
   * @default "opencv"
   */
  engine?: ProcessingEngine;
};

/**
 * Controls the document unwarping stage, which flattens a photo of a curled,
 * folded, or tilted page before text detection.
 *
 * The stage costs one extra model (UVDoc, about 30 MB) or three (ArbDR, about
 * 95 MB) and their inferences per image, and it helps only when the page is
 * not flat, so it is opt-in. A grid
 * check skips the correction when the page is already flat and upright or when
 * the prediction is unusable; the image is then read as if the stage were off.
 * Boxes are always returned in the coordinates of the image you passed in.
 */
/** Controls the text detection and recognition models behind `recognize()` and `detect()`. */
export type TextOptions = {
  /**
   * Load the detection and recognition models and the dictionary during
   * `initialize()`. Set it to `false` for a service used only for `unwarp()`
   * or `orient()`; `recognize()` and `detect()` then throw.
   * @default true
   */
  enabled?: boolean;
};

/**
 * Controls the page orientation classifier behind `orient()`. Named apart
 * from the document stage switch `orientation`, which a call can also take.
 */
export type PageOrientationOptions = {
  /**
   * Load the page orientation model (PP-LCNet doc_ori, about 7 MB) during
   * `initialize()` for `orient()`. A document pipeline with its orientation
   * stage on already loads it, and `orient()` uses that one.
   * @default false
   */
  enabled?: boolean;
};

/** The page unwarping model: UVDoc, or ArbDR in its fast mode. */
export type UnwarpingMethod = "uvdoc" | "arbdr";

export type UnwarpingOptions = {
  /**
   * Load the unwarping model during `initialize()` and flatten every image
   * unless a call passes `unwarp: false`.
   * @default false
   */
  enabled?: boolean;

  /**
   * The model that flattens the page. `"uvdoc"` is one model (about 30 MB).
   * `"arbdr"` is ArbDR in its fast mode, three models (about 95 MB) that took
   * about twice UVDoc's time per photo. With snow-ocr reading the pages, 130
   * DocUNet photos scored 0.8603 word F1 with it against 0.7794 (issue #183).
   * @default "uvdoc"
   */
  method?: UnwarpingMethod;

  /**
   * Leave a page alone when its distortion, in degrees, is below this. For
   * UVDoc it is the grid distortion: flat pages measured a median of 1.3 and
   * about 2.5 at the 95th percentile, curled photos 5.0, so a caller that
   * unwarps every page can raise it to about 3. For ArbDR it is the bend
   * after scale and rotation are removed: flat pages measured about 0.7 and
   * curled photos 3.9.
   * @default 1 for UVDoc, 2 for ArbDR
   */
  flatLimitDegrees?: number;

  /**
   * Leave a landscape page (wider than tall) alone without running the model.
   * The model's input is portrait, so a landscape page is squeezed about two
   * times sideways, and flat slides then measure as bent.
   * @default false
   */
  skipLandscape?: boolean;
};

/**
 * Full configuration for the PaddleOCR service.
 * Combines model file paths with detection, recognition, and debugging parameters.
 */
export type PaddleOptions = {
  /**
   * File paths to the required OCR model components.
   */
  model?: ModelPathOptions;

  /**
   * Controls parameters for text detection.
   */
  detection?: DetectionOptions;

  /**
   * Controls parameters for text recognition.
   */
  recognition?: RecognitionOptions;

  /**
   * Controls logging and image dump behavior for debugging.
   */
  debugging?: DebuggingOptions;

  /**
   * ONNX Runtime session configuration options.
   */
  session?: SessionOptions;

  /**
   * Session options for one model, over `session`. A key set here replaces the
   * one in `session`, so `executionProviders` replaces the whole list.
   *
   * @example
   * ```ts
   * // Fixed-shape models on the GPU, models fed lines of many widths on the CPU.
   * { session: { executionProviders: ["cpu"] },
   *   sessions: { layout: { executionProviders: ["cuda"] } } }
   * ```
   */
  sessions?: Partial<Record<ModelRole, SessionOptions>>;

  /**
   * Controls the image processing backend.
   */
  processing?: ProcessingOptions;

  /**
   * Controls the text detection and recognition models.
   */
  text?: TextOptions;

  /**
   * Controls the document unwarping stage.
   */
  unwarping?: UnwarpingOptions;

  /**
   * Controls the page orientation classifier behind `orient()`.
   */
  pageOrientation?: PageOrientationOptions;

  /**
   * Controls the document pipeline behind `recognizeDocument()`.
   */
  document?: DocumentOptions;
};

/**
 * A model the service opens, by its key in {@link ModelPathOptions}.
 * `"recognition"` also covers the recognizers of `document.scripts`,
 * `"formulaDecoder"` both formula decoder files, and `"unwarping"` the three
 * ArbDR files.
 */
export type ModelRole =
  | "detection"
  | "recognition"
  | "unwarping"
  | "layout"
  | "orientation"
  | "textlineOrientation"
  | "table"
  | "accurateTable"
  | "tableCells"
  | "formulaEncoder"
  | "formulaDecoder";

/**
 * ONNX Runtime session configuration options.
 *
 * Extends the native `InferenceSession.SessionOptions` from ONNX Runtime
 * so that any valid provider configuration (e.g. WebAssembly, CUDA, CoreML)
 * is accepted without type mismatch.
 */
export type SessionOptions = InferenceSession.SessionOptions & {
  /**
   * Execution providers to use for inference (e.g., 'cpu', 'cuda', 'wasm').
   * Accepts provider name strings or provider-specific configuration objects.
   * @default ['cpu']
   */
  executionProviders?: InferenceSession.SessionOptions["executionProviders"];

  /**
   * Called when session creation with the requested execution providers fails
   * and the service retries with a safe provider (`cpu` or `wasm`).
   *
   * Use it to detect that hardware acceleration was silently dropped, for
   * example to fail over to a different runtime profile. Receives the original
   * error. May fire once per model session. Never forwarded to ONNX Runtime.
   */
  onSessionFallback?: (error: unknown) => void;
};

/**
 * Simple rectangle representation.
 */
export type Box = {
  /** X-coordinate of the top-left corner. */
  x: number;
  /** Y-coordinate of the top-left corner. */
  y: number;
  /** Width of the box in pixels. */
  width: number;
  /** Height of the box in pixels. */
  height: number;
};
