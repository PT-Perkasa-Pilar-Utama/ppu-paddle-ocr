// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/**
 * @module
 *
 * PaddleOCR for React Native (iOS and Android).
 *
 * Uses `onnxruntime-react-native` (native JSI) and `ppu-ocv/canvas-mobile`
 * (Skia-backed) instead of their Node or Web counterparts, enabling accurate
 * text detection and recognition directly on a mobile device.
 *
 * Requires `onnxruntime-react-native` and `@shopify/react-native-skia` to be
 * installed in the app, and a dev client / prebuild (not Expo Go) since both
 * ship native modules.
 *
 * @example
 * ```ts
 * import { PaddleOcrService } from "ppu-paddle-ocr/mobile";
 *
 * const service = new PaddleOcrService();
 * await service.initialize();
 *
 * const result = await service.recognize(imageBuffer, { flatten: true });
 * console.log(result.text);
 * ```
 */

export type {
  AnyOcrResult,
  BatchRecognizeInput,
  DetectResult,
  FlattenedPaddleOcrResult,
  PaddleOcrResult,
} from "../core/base-paddle-ocr.service.js";
export type { BatchItemResult } from "../core/batch.js";
export {
  DEFAULT_MODEL,
  DEFAULT_MODEL_URLS,
  DICT_BASE_URL,
  ACCURATE_TABLE_MODEL,
  HEBREW_MODEL,
  DOCUMENT_MODEL_URLS,
  FORMULA_MODEL,
  LAYOUT_MODEL_URL,
  LAYOUT_V4_MODEL_URL,
  MODEL_BASE_URL,
  MODEL_PRESETS,
  PAGE_ORIENTATION_MODEL_URL,
  TABLE_MODEL_URL,
  TEXTLINE_ORIENTATION_MODEL_URL,
  ARBDR_MODEL,
  type ArbdrModelUrls,
  UNWARPING_MODEL_URL,
  type AccurateTableModelUrls,
  type HebrewModelUrls,
  type FormulaModelUrls,
  type ModelPreset,
  type ModelUrls,
  V3_JAPANESE_MOBILE_MODEL,
  V3_MOBILE_MODEL,
  V4_EN_MOBILE_MODEL,
  V4_MOBILE_MODEL,
  V4_SERVER_DOC_MODEL,
  V4_SERVER_MODEL,
  V5_ARABIC_MOBILE_MODEL,
  V5_CYRILLIC_MOBILE_MODEL,
  V5_DEVANAGARI_MOBILE_MODEL,
  V5_EN_MOBILE_INT8_MODEL,
  V5_EN_MOBILE_MODEL,
  V5_EN_SERVER_MODEL,
  V5_ESLAV_MOBILE_MODEL,
  V5_GREEK_MOBILE_MODEL,
  V5_KOREAN_MOBILE_MODEL,
  V5_LATIN_MOBILE_MODEL,
  V5_MOBILE_MODEL,
  V5_SERVER_MODEL,
  V5_TAMIL_MOBILE_MODEL,
  V5_TELUGU_MOBILE_MODEL,
  V5_THAI_MOBILE_MODEL,
  V6_MEDIUM_MODEL,
  V6_SMALL_MODEL,
  V6_TINY_MODEL,
} from "../model-catalogue.js";
export { PaddleOcrService } from "./paddle-ocr.service.mobile.js";

export type {
  BatchControlOptions,
  BatchRecognizeDocumentOptions,
  BatchRecognizeOptions,
  Box,
  DebuggingOptions,
  DetectionOptions,
  DetectOptions,
  DocumentOptions,
  DocumentScript,
  DocumentStageOptions,
  ModelPathOptions,
  ModelRole,
  PaddleOptions,
  ProcessingEngine,
  ProcessingOptions,
  RecognitionOptions,
  RecognizeDocumentOptions,
  SessionOptions,
  UnwarpingMethod,
  PageOrientationOptions,
  TextOptions,
  UnwarpingOptions,
} from "../interface.js";

export type { PreprocessDetectionResult } from "../core/base-detection.service.js";
export { DetectionService } from "./detection.service.mobile.js";

export type { RecognitionResult } from "../core/base-recognition.service.js";
export { RecognitionService } from "./recognition.service.mobile.js";

export type {
  DocumentPage,
  PageOrientationResult,
} from "../core/document/base-document-ocr.service.js";
export type {
  CodeBlock,
  DocumentBlock,
  DocumentItem,
  DocumentPageResult,
  DocumentResult,
  FigureBlock,
  FormulaBlock,
  HeadingBlock,
  HeadingLevel,
  TableBlock,
  TableCell,
  TextBlock,
} from "../core/document/types.js";
export type {
  DocumentHooks,
  DocumentTextLine,
  FormulaContext,
  TextLinesContext,
} from "../core/document/hooks.js";
export type { LayoutLabel, LayoutRegion } from "../core/layout/layout.service.js";
export type { QuarterTurn } from "../core/orientation/rotate.js";

export type { UnwarpSkipReason } from "../core/unwarping/grid.js";
export type { UnwarpMapping, UnwarpResult } from "../core/unwarping/unwarping.service.js";

export { getDefaultMobileExecutionProviders } from "./platform.mobile.js";

export {
  DEFAULT_DEBUGGING_OPTIONS,
  DEFAULT_DETECTION_OPTIONS,
  DEFAULT_DOCUMENT_OPTIONS,
  DEFAULT_PADDLE_OPTIONS,
  DEFAULT_PROCESSING_ENGINE,
  DEFAULT_PROCESSING_OPTIONS,
  DEFAULT_RECOGNITION_OPTIONS,
  DEFAULT_PAGE_ORIENTATION_OPTIONS,
  DEFAULT_TEXT_OPTIONS,
  DEFAULT_UNWARPING_OPTIONS,
} from "../constants.js";

import type { CanvasLike } from "ppu-ocv/canvas-mobile";
import type {
  DetectResult,
  FlattenedPaddleOcrResult,
  PaddleOcrResult,
} from "../core/base-paddle-ocr.service.js";
import type { DocumentResult } from "../core/document/types.js";
import { runOneShot, splitOptions } from "../core/one-shot.js";
import type {
  DetectOptions,
  PaddleOptions,
  RecognizeDocumentOptions,
  RecognizeOptions,
} from "../interface.js";
import { PaddleOcrService } from "./paddle-ocr.service.mobile.js";

/** Recognize one image without managing a service lifecycle. */
export function ocr(
  image: ArrayBuffer | CanvasLike,
  options: PaddleOptions & RecognizeOptions & { flatten: true }
): Promise<FlattenedPaddleOcrResult>;
export function ocr(
  image: ArrayBuffer | CanvasLike,
  options?: PaddleOptions & RecognizeOptions & { flatten?: false }
): Promise<PaddleOcrResult>;
export function ocr(
  image: ArrayBuffer | CanvasLike,
  options?: PaddleOptions & RecognizeOptions
): Promise<PaddleOcrResult | FlattenedPaddleOcrResult> {
  const { paddle, perCall } = splitOptions<RecognizeOptions>(options);
  return runOneShot<PaddleOcrService, PaddleOcrResult | FlattenedPaddleOcrResult>(
    () => new PaddleOcrService(paddle),
    (service) =>
      perCall.flatten
        ? service.recognize(image, { ...perCall, flatten: true })
        : service.recognize(image, { ...perCall, flatten: false })
  );
}

/** Detect text regions in one image without managing a service lifecycle. */
export function detect(
  image: ArrayBuffer | CanvasLike,
  options?: PaddleOptions & DetectOptions
): Promise<DetectResult> {
  const { paddle, perCall } = splitOptions<DetectOptions>(options);
  return runOneShot(
    () => new PaddleOcrService(paddle),
    (service) => service.detect(image, perCall)
  );
}

/**
 * Read one whole page as blocks and Markdown without managing a service
 * lifecycle. Turns the document pipeline on; `document` can still turn off
 * single stages.
 */
export function ocrDocument(
  image: ArrayBuffer | CanvasLike,
  options?: PaddleOptions & RecognizeDocumentOptions
): Promise<DocumentResult> {
  const { paddle, perCall } = splitOptions<RecognizeDocumentOptions>(options);
  return runOneShot(
    () => new PaddleOcrService({ ...paddle, document: { ...paddle.document, enabled: true } }),
    (service) => service.recognizeDocument(image, perCall)
  );
}
