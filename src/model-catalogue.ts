// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/** Shape shared by all built-in model URL constants. */
export type ModelUrls = Readonly<{
  detection: string;
  recognition: string;
  charactersDictionary: string;
}>;

/**
 * Base URL for model files.
 *
 * The Hugging Face mirror of
 * https://github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models. It serves
 * from a CDN with no Git LFS bandwidth budget behind it, which the GitHub
 * copies have and can exhaust, cutting off downloads for every version at
 * once. Paths are identical on both hosts, so only the base differs.
 */
export const MODEL_BASE_URL = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main";
/**
 * Base URL for dictionary files.
 *
 * Same host as {@link MODEL_BASE_URL}; kept separate because it is a public
 * export and callers build URLs from it. On GitHub the two differed, since
 * models came from the LFS media host and dictionaries from raw.
 */
export const DICT_BASE_URL = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main";

/**
 * Default document unwarping model: PaddleOCR's UVDoc cut to stop at the
 * deformation grid (see `examples/export-unwarping-grid-onnx.py`). Loaded only
 * when `unwarping.enabled` is set, so it is not part of {@link ModelUrls}.
 */
export const UNWARPING_MODEL_URL: string = `${MODEL_BASE_URL}/correction/UVDoc_grid.onnx`;

/** The files of ArbDR. */
export type ArbdrModelUrls = Readonly<{ lnet: string; cnet: string; fnet: string }>;

/**
 * ArbDR (Apache-2.0), for `unwarping: { method: "arbdr" }`: three models of
 * about 32 MB each. L-Net finds the page, C-Net its bend, F-Net one correction.
 */
export const ARBDR_MODEL: ArbdrModelUrls = {
  lnet: `${MODEL_BASE_URL}/correction/ArbDR_lnet.onnx`,
  cnet: `${MODEL_BASE_URL}/correction/ArbDR_cnet.onnx`,
  fnet: `${MODEL_BASE_URL}/correction/ArbDR_fnet.onnx`,
};

// Document pipeline models. Each loads only when `document.enabled` is set and
// its stage is on, so none is part of ModelUrls.

/** Page layout and reading order: PP-DocLayoutV3 (about 130 MB). */
export const LAYOUT_MODEL_URL: string = `${MODEL_BASE_URL}/layout/PP-DocLayoutV3.onnx`;

/**
 * PP-DocLayoutV4 (about 137 MB), for `model: { layout: LAYOUT_V4_MODEL_URL }`.
 * It finds titles and headers better and gives four-point regions, but on 20
 * benchmark table pages not used for tuning our table stage passed 81 of 105
 * checks with it against 87 with V3, so V3 stays the default.
 */
export const LAYOUT_V4_MODEL_URL: string = `${MODEL_BASE_URL}/layout/PP-DocLayoutV4.onnx`;

/** Page orientation (0, 90, 180 or 270 degrees): PP-LCNet_x1_0_doc_ori (about 7 MB). */
export const PAGE_ORIENTATION_MODEL_URL: string = `${MODEL_BASE_URL}/correction/PP-LCNet_x1_0_doc_ori.onnx`;

/** Upside-down text lines: PP-LCNet_x0_25_textline_ori (about 1 MB). */
export const TEXTLINE_ORIENTATION_MODEL_URL: string = `${MODEL_BASE_URL}/correction/PP-LCNet_x0_25_textline_ori.onnx`;

/**
 * Table structure: SLANet_plus (about 8 MB), PaddlePaddle's own export.
 * `table/SLANet_plus.onnx` on the same host is another export, which
 * onnxruntime-web 1.29.0 rejects with a ShapeInferenceError.
 */
export const TABLE_MODEL_URL: string = `${MODEL_BASE_URL}/table/SLANet_plus_official.onnx`;

/** The files of the accurate table option. */
export type AccurateTableModelUrls = Readonly<{ structure: string; cells: string }>;

/**
 * Tables, with `document.tables: "accurate"`: SLANeXt_wired for rows and
 * columns (about 368 MB) and RT-DETR-L for cell boxes (about 129 MB). Both are
 * PaddlePaddle's own exports. They are not part of {@link DOCUMENT_MODEL_URLS},
 * so a service without the option never downloads them.
 */
export const ACCURATE_TABLE_MODEL: AccurateTableModelUrls = {
  structure: `${MODEL_BASE_URL}/table/SLANeXt_wired.onnx`,
  cells: `${MODEL_BASE_URL}/table/RT-DETR-L_wireless_table_cell_det_official.onnx`,
};

/** The files of the Hebrew reader. */
export type HebrewModelUrls = Readonly<{ encoder: string; step: string; characters: string }>;

/**
 * Hebrew, with `document.scripts: ["hebrew"]`: light-svtrv2small from
 * Rivok/paddleocr-hebrew (about 55 MB, Apache-2.0, fine-tuned from
 * PaddleOCR). It reads a line one character at a time (NRTR), and its output
 * is in reading order. Its CTC model dropped digits in tests, so it is not used.
 */
export const HEBREW_MODEL: HebrewModelUrls = {
  encoder: `${MODEL_BASE_URL}/recognition/hebrew/light-svtrv2small_nrtr_encoder.onnx`,
  step: `${MODEL_BASE_URL}/recognition/hebrew/light-svtrv2small_nrtr_decstep.onnx`,
  characters: `${DICT_BASE_URL}/recognition/hebrew/charset_v2f.txt`,
};

/** The files of a formula model. */
export type FormulaModelUrls = Readonly<{
  encoder: string;
  decoder: string;
  decoderWithPast: string;
  tokenizer: string;
}>;

/**
 * Formula to LaTeX: pix2text-mfr with int8 weights and a decoder cache (about
 * 41 MB), under the MIT license. It is not a PaddleOCR model: Paddle publishes
 * no ONNX formula model, and the community exports of PP-FormulaNet_plus found
 * were 594 MB and larger. On 315 OmniDocBench display formulas it read as well
 * as the fp32 files without a cache (edit distance 0.175 against 0.177) at 320
 * CPU ms per formula against 4,838.
 */
export const FORMULA_MODEL: FormulaModelUrls = {
  encoder: `${MODEL_BASE_URL}/formula/pix2text-mfr-int8_encoder.onnx`,
  decoder: `${MODEL_BASE_URL}/formula/pix2text-mfr-int8_decoder.onnx`,
  decoderWithPast: `${MODEL_BASE_URL}/formula/pix2text-mfr-int8_decoder_with_past.onnx`,
  tokenizer: `${MODEL_BASE_URL}/formula/pix2text-mfr_tokenizer.json`,
};

/** Every file the document pipeline loads by default, for downloading ahead of time. */
export const DOCUMENT_MODEL_URLS: readonly string[] = [
  LAYOUT_MODEL_URL,
  PAGE_ORIENTATION_MODEL_URL,
  TEXTLINE_ORIENTATION_MODEL_URL,
  TABLE_MODEL_URL,
  FORMULA_MODEL.encoder,
  FORMULA_MODEL.decoder,
  FORMULA_MODEL.decoderWithPast,
  FORMULA_MODEL.tokenizer,
];

/**
 * Mirror of {@link MODEL_BASE_URL} on GitHub, used only when
 * `PPU_PADDLE_OCR_MODEL_MIRROR` is set.
 *
 * It must be the `github.com/<owner>/<repo>/raw/<ref>` form: that one redirects
 * to the LFS media host and serves the real bytes. `raw.githubusercontent.com`
 * answers with the 130-byte LFS pointer text instead, which parses as a corrupt
 * model.
 *
 * Off by default on purpose. GitHub LFS has a bandwidth budget that, once
 * exhausted, cuts off downloads for every version at once, so an always-on
 * fallback would turn one bad hour on the primary host into a dead mirror.
 * Turn it on where the request volume is bounded and known, such as CI.
 */
export const MODEL_MIRROR_BASE_URL =
  "https://github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/raw/main";

/**
 * Rewrite a built-in model URL onto {@link MODEL_MIRROR_BASE_URL}.
 *
 * Returns null when the mirror is switched off, or when the URL does not point
 * at the primary host - a caller's own model URL is never redirected somewhere
 * they did not ask for. The environment is read on every call so a test can
 * flip it without reloading the module.
 */
export function mirrorUrl(url: string): string | null {
  const enabled = globalThis.process?.env?.PPU_PADDLE_OCR_MODEL_MIRROR;
  if (!enabled || enabled === "0" || enabled === "false") return null;
  if (!url.startsWith(MODEL_BASE_URL)) return null;
  return MODEL_MIRROR_BASE_URL + url.slice(MODEL_BASE_URL.length);
}

// ─── PP-OCRv6 Models ──────────────────────────────────────────────────────────

/** PP-OCRv6 small: 50+ languages full dictionary, best accuracy/speed balance. */
export const V6_SMALL_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/ort/PP-OCRv6_small_det.ort`,
  recognition: `${MODEL_BASE_URL}/recognition/ort/PP-OCRv6_small_rec.ort`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv6_dict.txt`,
};

/** PP-OCRv6 medium: Server-grade, +5.1% accuracy vs v5 server. */
export const V6_MEDIUM_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/ort/PP-OCRv6_medium_det.ort`,
  recognition: `${MODEL_BASE_URL}/recognition/ort/PP-OCRv6_medium_rec.ort`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv6_dict.txt`,
};

/** PP-OCRv6 tiny (default): fastest, ~6.9k-char dictionary (drops rare CJK, kana). */
export const V6_TINY_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/ort/PP-OCRv6_tiny_det.ort`,
  recognition: `${MODEL_BASE_URL}/recognition/ort/PP-OCRv6_tiny_rec.ort`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv6_tiny_dict.txt`,
};

// ─── PP-OCRv5 Models ──────────────────────────────────────────────────────────

/** PP-OCRv5 English mobile. */
export const V5_EN_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.ort`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/en/v5/en_PP-OCRv5_mobile_rec_infer.ort`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/en/v5/ppocrv5_en_dict.txt`,
};

/** PP-OCRv5 English mobile with INT8 quantization. */
export const V5_EN_MOBILE_INT8_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.ort`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/en/v5/en_PP-OCRv5_mobile_rec_infer_int8.ort`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/en/v5/ppocrv5_en_dict.txt`,
};

/** PP-OCRv5 English server. */
export const V5_EN_SERVER_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_server_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv5_server_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv5_dict.txt`,
};

/** PP-OCRv5 mobile. */
export const V5_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv5_dict.txt`,
};

/** PP-OCRv5 server. */
export const V5_SERVER_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_server_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv5_server_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv5_dict.txt`,
};

// ─── PP-OCRv4 Models ──────────────────────────────────────────────────────────

/** PP-OCRv4 English mobile. */
export const V4_EN_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv4_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/en/v4/en_PP-OCRv4_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/en/v4/en_dict.txt`,
};

/** PP-OCRv4 mobile. */
export const V4_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv4_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv4_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv4_dict.txt`,
};

/** PP-OCRv4 server. */
export const V4_SERVER_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv4_server_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv4_server_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv4_dict.txt`,
};

/** PP-OCRv4 server for documents. */
export const V4_SERVER_DOC_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv4_server_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv4_server_rec_doc_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv4_doc_dict.txt`,
};

// ─── PP-OCRv3 Models ──────────────────────────────────────────────────────────
//
// No PP-OCRv3 detection model is published, so the v3 recognition models are
// paired with the PP-OCRv5 mobile detector. Detection is generation-agnostic
// (DB-based) and works fine across versions; only the recognition head is v3.

/** PP-OCRv3 mobile recognition (paired with the v5 mobile detector - see note above). */
export const V3_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/PP-OCRv3_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/ppocrv3_dict.txt`,
};

/** PP-OCRv3 Japanese mobile recognition (paired with the v5 mobile detector - see note above). */
export const V3_JAPANESE_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/japan/v3/japan_PP-OCRv3_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/japan/v3/japan_dict.txt`,
};

// ─── Multilingual v5 Models ───────────────────────────────────────────────────

/** PP-OCRv5 Arabic mobile. */
export const V5_ARABIC_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/arabic/v5/arabic_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/arabic/v5/ppocrv5_arabic_dict.txt`,
};

/** PP-OCRv5 Cyrillic mobile. */
export const V5_CYRILLIC_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/cyrillic/v5/cyrillic_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/cyrillic/v5/ppocrv5_cyrillic_dict.txt`,
};

/** PP-OCRv5 Devanagari mobile. */
export const V5_DEVANAGARI_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/devanagari/v5/devanagari_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/devanagari/v5/ppocrv5_devanagari_dict.txt`,
};

/** PP-OCRv5 Greek mobile. */
export const V5_GREEK_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/el/v5/el_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/el/v5/ppocrv5_el_dict.txt`,
};

/** PP-OCRv5 Eslav mobile. */
export const V5_ESLAV_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/eslav/v5/eslav_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/eslav/v5/ppocrv5_eslav_dict.txt`,
};

/** PP-OCRv5 Korean mobile. */
export const V5_KOREAN_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/korean/v5/korean_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/korean/v5/ppocrv5_korean_dict.txt`,
};

/** PP-OCRv5 Latin mobile. */
export const V5_LATIN_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/latin/v5/latin_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/latin/v5/ppocrv5_latin_dict.txt`,
};

/** PP-OCRv5 Tamil mobile. */
export const V5_TAMIL_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/ta/v5/ta_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/ta/v5/ppocrv5_ta_dict.txt`,
};

/** PP-OCRv5 Telugu mobile. */
export const V5_TELUGU_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/te/v5/te_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/te/v5/ppocrv5_te_dict.txt`,
};

/** PP-OCRv5 Thai mobile. */
export const V5_THAI_MOBILE_MODEL: ModelUrls = {
  detection: `${MODEL_BASE_URL}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  recognition: `${MODEL_BASE_URL}/recognition/multi/th/v5/th_PP-OCRv5_mobile_rec_infer.onnx`,
  charactersDictionary: `${DICT_BASE_URL}/recognition/multi/th/v5/ppocrv5_th_dict.txt`,
};

/** Default model (PP-OCRv6 tiny): fastest, tuned by DEFAULT_DETECTION_OPTIONS. */
export const DEFAULT_MODEL: ModelUrls = V6_TINY_MODEL;

/** @deprecated Use {@link DEFAULT_MODEL} instead. */
export const DEFAULT_MODEL_URLS: ModelUrls = DEFAULT_MODEL;

/** Valid preset key for {@link MODEL_PRESETS}. */
export type ModelPreset =
  | "v6-small"
  | "v6-medium"
  | "v6-tiny"
  | "v5-en-mobile"
  | "v5-en-mobile-int8"
  | "v5-en-server"
  | "v5-mobile"
  | "v5-server"
  | "v5-arabic-mobile"
  | "v5-cyrillic-mobile"
  | "v5-devanagari-mobile"
  | "v5-greek-mobile"
  | "v5-eslav-mobile"
  | "v5-korean-mobile"
  | "v5-latin-mobile"
  | "v5-tamil-mobile"
  | "v5-telugu-mobile"
  | "v5-thai-mobile"
  | "v4-en-mobile"
  | "v4-mobile"
  | "v4-server"
  | "v4-server-doc"
  | "v3-mobile"
  | "v3-japanese-mobile";

/**
 * Kebab-case preset keys mapped to their model URL bundle, for name-based
 * selection (e.g. the CLI `--model` flag). Mirrors the exported `*_MODEL`
 * constants one-to-one.
 */
// `satisfies` is the rule's preferred form, but isolatedDeclarations (required
// for the d.ts emit) cannot infer this literal's type, so the annotation stays.
// oxlint-disable-next-line anti-slop/no-known-value-widening
export const MODEL_PRESETS: Readonly<Record<ModelPreset, ModelUrls>> = {
  "v6-small": V6_SMALL_MODEL,
  "v6-medium": V6_MEDIUM_MODEL,
  "v6-tiny": V6_TINY_MODEL,
  "v5-en-mobile": V5_EN_MOBILE_MODEL,
  "v5-en-mobile-int8": V5_EN_MOBILE_INT8_MODEL,
  "v5-en-server": V5_EN_SERVER_MODEL,
  "v5-mobile": V5_MOBILE_MODEL,
  "v5-server": V5_SERVER_MODEL,
  "v5-arabic-mobile": V5_ARABIC_MOBILE_MODEL,
  "v5-cyrillic-mobile": V5_CYRILLIC_MOBILE_MODEL,
  "v5-devanagari-mobile": V5_DEVANAGARI_MOBILE_MODEL,
  "v5-greek-mobile": V5_GREEK_MOBILE_MODEL,
  "v5-eslav-mobile": V5_ESLAV_MOBILE_MODEL,
  "v5-korean-mobile": V5_KOREAN_MOBILE_MODEL,
  "v5-latin-mobile": V5_LATIN_MOBILE_MODEL,
  "v5-tamil-mobile": V5_TAMIL_MOBILE_MODEL,
  "v5-telugu-mobile": V5_TELUGU_MOBILE_MODEL,
  "v5-thai-mobile": V5_THAI_MOBILE_MODEL,
  "v4-en-mobile": V4_EN_MOBILE_MODEL,
  "v4-mobile": V4_MOBILE_MODEL,
  "v4-server": V4_SERVER_MODEL,
  "v4-server-doc": V4_SERVER_DOC_MODEL,
  "v3-mobile": V3_MOBILE_MODEL,
  "v3-japanese-mobile": V3_JAPANESE_MOBILE_MODEL,
};
