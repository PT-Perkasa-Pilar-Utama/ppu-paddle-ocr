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
import { dropNoise } from "../base-recognition.service.js";
import type { BatchItemResult } from "../batch.js";
import { collectBatch, streamBatch } from "../batch.js";
import { toCanvas } from "../image-source.js";
import type { CoreCanvas } from "../platform.js";
import type { TextDoubts } from "./correct-text.js";
import { correctKnownText } from "./correct-text.js";
import { holdsCentre } from "./geometry.js";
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
export abstract class BaseDocumentOcrService extends BasePaddleOcrService {
  private document: LoadedDocument | null = null;

  /** As for plain OCR, plus the document stages when `document.enabled` is set. */
  public override isInitialized(): boolean {
    return super.isInitialized() && (!this.options.document?.enabled || this.document !== null);
  }

  /** Release all inference sessions and services, the document stages included. */
  public override async destroy(): Promise<void> {
    await super.destroy();
    await this.document?.release();
    this.document = null;
  }

  /**
   * Load the document stages when `document.enabled` is set; a no-op otherwise.
   *
   * Called by each platform's `initialize()`, as {@link initializeUnwarping} is.
   */
  protected async initializeDocument(
    loadResource: ResourceLoader,
    createSession: (modelData: Uint8Array) => Promise<InferenceSession>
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
        read: (page, covered, hooks) => this.readDocumentText(page, covered, hooks),
      },
      options
    );
  }

  /**
   * Detect the text of an upright page and read the boxes that hold no known
   * text. Boxes are read one by one: merging them into lines would join the
   * columns of a page.
   */
  private async readDocumentText(
    canvas: CoreCanvas,
    known: readonly RecognitionResult[],
    hooks: RecognitionHooks
  ): Promise<RecognitionResult[]> {
    const { scripts } = this.requireDocument();
    const { recognition } = this.options;
    const { detector, recognitor } = this.requireReaders();
    const detected = await detector.run(canvas);
    // The detector can also find a part of a known word, such as the tail of a "p".
    const boxes = detected.filter(
      (box) => !known.some((item) => holdsCentre(box, item.box) || holdsCentre(item.box, box))
    );
    const dictionary = recognition?.charactersDictionary;
    // Paddle's CTC models read right-to-left text as it looks.
    const inOrder = (read: RecognitionResult[]): RecognitionResult[] =>
      read.map((item) => ({ ...item, text: toReadingOrder(item.text) }));
    if (scripts.length === 0) {
      return inOrder(await recognitor.run(canvas, boxes, dictionary, "per-box", undefined, hooks));
    }
    // Noise is dropped after every script has been read: text in a script the
    // main model lacks can look like noise to it.
    const first = await recognitor.run(
      canvas,
      boxes,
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
    return collectBatch(images, options, this.options.session?.executionProviders, (image) =>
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
    yield* streamBatch(images, options, this.options.session?.executionProviders, (image) =>
      this.recognizeDocument(image, options)
    );
  }
}
