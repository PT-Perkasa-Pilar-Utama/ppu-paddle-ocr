// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import { DEFAULT_RECOGNITION_OPTIONS } from "../../constants.js";
import type { BatchRecognizeDocumentOptions, RecognizeDocumentOptions } from "../../interface.js";
import type { BatchRecognizeInput, ResourceLoader } from "../base-paddle-ocr.service.js";
import { BasePaddleOcrService } from "../base-paddle-ocr.service.js";
import type { BaseDetectionService } from "../base-detection.service.js";
import type {
  BaseRecognitionService,
  RecognitionHooks,
  RecognitionResult,
} from "../base-recognition.service.js";
import type { DetectedLine } from "../detection/box-geometry.js";
import type { DirectedResult } from "../recognition/line-grouping.js";
import { dropNoise } from "../recognition/noise.js";
import type { BatchItemResult } from "../batch.js";
import { collectBatch, streamBatch } from "../batch.js";
import { toCanvas } from "../image-source.js";
import type { CoreCanvas } from "../platform.js";
import { PAGE_ORIENTATION_MODEL_URL } from "../../model-catalogue.js";
import { PageOrientationService } from "../orientation/orientation.service.js";
import type { QuarterTurn } from "../orientation/rotate.js";
import type { SessionFactory } from "../session-factory.js";
import { configuredProviders } from "../session-factory.js";
import type { TextDoubts } from "./correct-text.js";
import { correctKnownText } from "./correct-text.js";
import { knownTextMatches, linesToCheck } from "./known-text.js";
import type { LoadedDocument } from "./load.js";
import { loadDocument } from "./load.js";
import { readWithScripts } from "./script-choice.js";
import { toReadingOrder } from "./rtl.js";
import type { DocumentPageResult, DocumentResult } from "./types.js";

/** An upright page as raw pixels, such as a rendered PDF page. */
export type DocumentPage = TextDoubts & {
  /** RGBA pixels, row by row. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /**
   * Text whose position on the page is already known, such as a PDF's text
   * layer. Give one item per word. When given, the page must be upright, and
   * OCR reads only the text these items do not cover.
   */
  knownText?: readonly RecognitionResult[];
};

/** The services that find and read text. */
type TextReaders = { detector: BaseDetectionService; recognitor: BaseRecognitionService };

/**
 * Adds the document pipeline to the OCR service. Each platform's
 * `PaddleOcrService` extends this class.
 */
/** A page's orientation, from {@link BaseDocumentOcrService.orient}. */
export type PageOrientationResult = {
  /** Degrees counter-clockwise to turn the page upright, as `DocumentResult.rotation`. */
  rotation: QuarterTurn;
  /** The classifier's score for that turn (0-1). */
  confidence: number;
};

export abstract class BaseDocumentOcrService extends BasePaddleOcrService {
  private document: LoadedDocument | null = null;
  /** The page orientation classifier loaded for orient() alone, with its session. */
  private pageOrientation: { service: PageOrientationService; session: InferenceSession } | null =
    null;

  /** As for plain OCR, plus the document stages when `document.enabled` is set. */
  public override isInitialized(): boolean {
    return (
      super.isInitialized() &&
      (!this.options.document?.enabled || this.document !== null) &&
      (!this.needsOwnClassifier() || this.pageOrientation !== null)
    );
  }

  /** Release all inference sessions and services, the document stages included. */
  public override async destroy(): Promise<void> {
    await super.destroy();
    await this.document?.release();
    this.document = null;
    await this.pageOrientation?.session.release();
    this.pageOrientation = null;
  }

  /**
   * Whether orient() needs a classifier of its own: `pageOrientation.enabled`
   * is set, and no document pipeline with its orientation stage loads one.
   */
  private needsOwnClassifier(): boolean {
    const { pageOrientation, document } = this.options;
    if (!pageOrientation?.enabled) return false;
    return !(document?.enabled && document.orientation !== false);
  }

  /**
   * Load the page orientation classifier when `pageOrientation.enabled` is
   * set and the document pipeline does not already load it; a no-op otherwise.
   * Called by each platform's `initialize()`, as {@link initializeDocument} is.
   */
  protected async initializePageOrientation(
    loadResource: ResourceLoader,
    createSession: SessionFactory
  ): Promise<void> {
    if (!this.needsOwnClassifier() || this.pageOrientation) return;
    const bytes = await loadResource(this.options.model?.orientation, PAGE_ORIENTATION_MODEL_URL);
    const session = await createSession(new Uint8Array(bytes), "orientation");
    this.pageOrientation = { service: new PageOrientationService(this.platform, session), session };
    this.log("Page orientation model loaded");
  }

  /**
   * Which quarter turn makes the page upright, from the page orientation
   * classifier (PP-LCNet doc_ori), without layout or recognition.
   *
   * This is the classifier's answer alone. The document pipeline turns a
   * page only when the confidence is 0.6 or more, and it keeps a half turn
   * only when the page reads better turned.
   *
   * Needs `pageOrientation: { enabled: true }`, or the document pipeline with
   * its orientation stage on.
   *
   * @param image - The source image as an `ArrayBuffer`, platform canvas, or URL/path string.
   */
  public async orient(image: ArrayBuffer | CoreCanvas | string): Promise<PageOrientationResult> {
    const classifier = this.pageOrientation?.service ?? this.document?.orientation;
    if (!classifier) {
      throw new Error(
        "Page orientation is not available on this service. Construct it with `pageOrientation: { enabled: true }` and call initialize()."
      );
    }
    const { turn, score } = await classifier.classify(await toCanvas(this.platform, image));
    return { rotation: turn, confidence: score };
  }

  /**
   * Load the document stages when `document.enabled` is set; a no-op otherwise.
   *
   * Called by each platform's `initialize()`, as {@link initializeUnwarping} is.
   */
  protected async initializeDocument(
    loadResource: ResourceLoader,
    createSession: SessionFactory
  ): Promise<void> {
    if (!this.options.document?.enabled) return;
    // A second initialize() replaces the stages, so the first set is released.
    await this.document?.release();
    this.document = await loadDocument(this.platform, this.options, loadResource, createSession);
    this.log("Document models loaded successfully");
  }

  private requireDocument(): LoadedDocument {
    if (!this.document) {
      throw new Error(
        "The document pipeline is not available on this service. Construct it with `document: { enabled: true }` and call initialize()."
      );
    }
    return this.document;
  }

  /**
   * Read a whole page: layout, text, tables and formulas, as blocks in reading
   * order and as Markdown.
   *
   * Runs page orientation, unwarping (when enabled), layout, formulas, text and
   * tables. Requires `document: { enabled: true }` in the constructor options.
   * Results are not cached.
   *
   * @param image - The source image as an `ArrayBuffer`, platform canvas, or URL/path string.
   * @param options - Stages to turn off for this call, and what the Markdown includes.
   * @returns The page, with boxes in the coordinates of the image you passed in.
   */
  public async recognizeDocument(
    image: ArrayBuffer | CoreCanvas | string,
    options?: RecognizeDocumentOptions
  ): Promise<DocumentResult> {
    // Checked before decoding, so a service without the stages says so first.
    this.requireDocument();
    return this.runDocument(await toCanvas(this.platform, image), null, options);
  }

  /**
   * {@link recognizeDocument} for a page given as raw pixels, with its text
   * when that is already known. `ppu-paddle-ocr/pdf` uses it for PDF pages.
   *
   * A few lines are read to check the known text. When they show something
   * else, the known text is dropped and OCR reads the whole page.
   */
  public async recognizeDocumentPage(
    page: DocumentPage,
    options?: RecognizeDocumentOptions
  ): Promise<DocumentPageResult> {
    this.requireDocument();
    const canvas = this.platform.createCanvas(page.width, page.height);
    const ctx = canvas.getContext("2d");
    const imageData = ctx.createImageData(page.width, page.height);
    imageData.data.set(page.data);
    ctx.putImageData(imageData, 0, 0);
    const given = page.knownText ?? null;
    const known =
      given && (await this.isOnPage(canvas, given))
        ? await this.correctText(canvas, given, page)
        : null;
    const result = await this.runDocument(canvas, known, options);
    return { ...result, textSource: known ? "known" : "ocr" };
  }

  /** Read a few lines the known text covers, and compare. */
  private async isOnPage(
    canvas: CoreCanvas,
    known: readonly RecognitionResult[]
  ): Promise<boolean> {
    const { detector, recognitor } = this.requireReaders();
    const dictionary = this.options.recognition?.charactersDictionary ?? [];
    const lines = linesToCheck(await detector.run(canvas), known, dictionary);
    if (lines.length === 0) return true;
    const readings = await recognitor.run(
      canvas,
      lines.map((line) => line.box),
      dictionary,
      "per-box"
    );
    const matches = knownTextMatches(lines, readings);
    if (!matches) this.log("The known text does not match the page; reading the page instead");
    return matches;
  }

  /** Correct the known text where the page gives reason to doubt it. */
  private correctText(
    canvas: CoreCanvas,
    known: readonly RecognitionResult[],
    doubts: TextDoubts
  ): Promise<RecognitionResult[]> {
    const { recognitor } = this.requireReaders();
    const dictionary = this.options.recognition?.charactersDictionary;
    return correctKnownText(known, doubts, (boxes) =>
      recognitor.run(canvas, boxes, dictionary, "per-box")
    );
  }

  private requireReaders(): TextReaders {
    const { detector, recognitor } = this;
    if (!detector || !recognitor) {
      throw new Error("The service is not initialized. Call initialize() first.");
    }
    return { detector, recognitor };
  }

  private async runDocument(
    canvas: CoreCanvas,
    known: readonly RecognitionResult[] | null,
    options: RecognizeDocumentOptions | undefined
  ): Promise<DocumentResult> {
    return this.requireDocument().pipeline.run(
      canvas,
      {
        known,
        unwarp: (page) => this.runUnwarping(page, options?.unwarp),
        detect: (page) => this.requireReaders().detector.runLines(page),
        read: (page, lines, hooks) => this.readDocumentText(page, lines, hooks),
      },
      options
    );
  }

  /**
   * Read the text boxes of an upright page with the recognizer and the extra
   * scripts. Boxes are read one by one: merging them into lines would join the
   * columns of a page.
   */
  private async readDocumentText(
    canvas: CoreCanvas,
    lines: readonly DetectedLine[],
    hooks: RecognitionHooks
  ): Promise<DirectedResult[]> {
    const { scripts } = this.requireDocument();
    const { recognition } = this.options;
    const { recognitor } = this.requireReaders();
    const dictionary = recognition?.charactersDictionary;
    // Paddle's CTC models read right-to-left text as it looks.
    const inOrder = (read: DirectedResult[]): DirectedResult[] =>
      read.map((item) => ({ ...item, text: toReadingOrder(item.text) }));
    if (scripts.length === 0) {
      return inOrder(
        await recognitor.runLines(canvas, lines, dictionary, "per-box", undefined, hooks)
      );
    }
    // Noise is dropped after every script has been read: text in a script the
    // main model lacks can look like noise to it.
    const first = await recognitor.runLines(
      canvas,
      lines,
      dictionary,
      "per-box",
      { minimumConfidence: 0 },
      hooks
    );
    const best = await readWithScripts(canvas, inOrder(first), scripts, hooks);
    return dropNoise(
      best,
      recognition?.minimumConfidence ?? DEFAULT_RECOGNITION_OPTIONS.minimumConfidence ?? 0
    );
  }

  /**
   * Run {@link recognizeDocument} over many images with bounded concurrency.
   * Results and batch controls work as in {@link batchRecognize}.
   */
  public batchRecognizeDocument(
    images: Iterable<BatchRecognizeInput> | AsyncIterable<BatchRecognizeInput>,
    options: BatchRecognizeDocumentOptions & { settle: true }
  ): Promise<BatchItemResult<DocumentResult>[]>;
  public batchRecognizeDocument(
    images: Iterable<BatchRecognizeInput> | AsyncIterable<BatchRecognizeInput>,
    options?: BatchRecognizeDocumentOptions
  ): Promise<DocumentResult[]>;
  public async batchRecognizeDocument(
    images: Iterable<BatchRecognizeInput> | AsyncIterable<BatchRecognizeInput>,
    options?: BatchRecognizeDocumentOptions
  ): Promise<DocumentResult[] | BatchItemResult<DocumentResult>[]> {
    return collectBatch(images, options, configuredProviders(this.options), (image) =>
      this.recognizeDocument(image, options)
    );
  }

  /**
   * Streaming variant of {@link batchRecognizeDocument}: yields each page as
   * soon as it finishes, as {@link batchRecognizeStream} does.
   */
  public async *batchRecognizeDocumentStream(
    images: Iterable<BatchRecognizeInput> | AsyncIterable<BatchRecognizeInput>,
    options?: BatchRecognizeDocumentOptions
  ): AsyncGenerator<BatchItemResult<DocumentResult>> {
    yield* streamBatch(images, options, configuredProviders(this.options), (image) =>
      this.recognizeDocument(image, options)
    );
  }
}
