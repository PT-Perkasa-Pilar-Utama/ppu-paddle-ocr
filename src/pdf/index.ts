// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/**
 * @module
 *
 * PDF input for the document pipeline. It uses the PDF's own text where that
 * can be trusted, and OCR for everything else on the page.
 *
 * Needs the optional peer dependency `@embedpdf/pdfium`. Works with the Node
 * and web services; React Native has no WebAssembly to run pdfium.
 *
 * @example
 * ```ts
 * import { PaddleOcrService } from "ppu-paddle-ocr";
 * import { recognizePdf } from "ppu-paddle-ocr/pdf";
 *
 * const service = new PaddleOcrService({ document: { enabled: true } });
 * await service.initialize();
 *
 * const pages = await recognizePdf(service, pdfBytes);
 * console.log(pages.map((page) => page.markdown).join("\n\n"));
 * ```
 */

import type { WrappedPdfiumModule } from "@embedpdf/pdfium";
import { init } from "@embedpdf/pdfium";
import type { DocumentPage } from "../core/document/base-document-ocr.service.js";
import { finishPages } from "../core/document/multi-page.js";

export { finishPages };
import type { DocumentPageResult, DocumentResult } from "../core/document/types.js";
import type { RecognizeDocumentOptions } from "../interface.js";
import { PdfFile } from "./pdfium.js";
import { readTextLayer } from "./text-layer.js";

/** The pdfium release whose WebAssembly file browsers fetch by default. */
export const PDFIUM_VERSION = "2.15.1";

const DEFAULT_DPI = 200;

/** Options for {@link recognizePdf} and {@link recognizePdfStream}. */
export type RecognizePdfOptions = RecognizeDocumentOptions & {
  /**
   * Resolution the pages are rendered at. Boxes are in these pixels.
   * @default 200
   */
  dpi?: number;

  /**
   * `"auto"` uses the PDF's own text where it can be trusted. `"never"` reads
   * every page with OCR.
   * @default "auto"
   */
  textLayer?: "auto" | "never";

  /** Password of an encrypted PDF. */
  password?: string;

  /**
   * Page numbers to read, from 1, in the order given, each once. Other pages
   * are not rendered. Use {@link countPdfPages} to split a PDF between
   * processes. {@link recognizePdf} then labels repeated headers and footers
   * and levels headings within the pages it read, so run the streams instead
   * and call {@link finishPages} once on all the pages, in page order.
   * @default every page
   */
  pages?: readonly number[];

  /**
   * pdfium's WebAssembly file, as bytes or a URL. By default Node, Bun and Deno
   * read it from the installed package, and browsers fetch it from jsDelivr.
   * Only the first call's value is used.
   */
  pdfiumWasm?: ArrayBuffer | string;
};

/** One page of a PDF. */
export type PdfPageResult = DocumentResult & {
  /** Page number, from 1. */
  pageNumber: number;
  /** Size of the rendered page in pixels, which the boxes refer to. */
  width: number;
  height: number;
  /**
   * `"text-layer"` when the PDF's own text was used, with OCR for what it does
   * not cover; `"ocr"` when all text was recognized.
   */
  source: "text-layer" | "ocr";
};

/**
 * The part of a service this module needs, so it works with every platform's
 * service. A wrapper can return more fields than {@link DocumentPageResult}:
 * each page yields them, except `textSource`.
 */
export type DocumentRecognizer<T extends DocumentPageResult = DocumentPageResult> = {
  recognizeDocumentPage: (page: DocumentPage, options?: RecognizeDocumentOptions) => Promise<T>;
};

/**
 * One page, with the extra fields of the recognizer's result. `pageNumber`,
 * `width`, `height` and `source` replace fields of the same name.
 */
export type PdfPage<T extends DocumentPageResult = DocumentPageResult> = Omit<
  T,
  "textSource" | keyof PdfPageResult
> &
  PdfPageResult;

let shared: Promise<WrappedPdfiumModule> | null = null;

async function loadWasm(source: ArrayBuffer | string | undefined): Promise<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return source;
  if (source === undefined && globalThis.process?.versions?.node) {
    // Not import(): browser bundlers reject "node:" imports even in a branch
    // that never runs.
    const { createRequire } = process.getBuiltinModule("node:module");
    const { readFile } = process.getBuiltinModule("node:fs/promises");
    // The standalone binaries have no node_modules; they embed the file and set this.
    const path =
      process.env.PPU_PADDLE_OCR_PDFIUM_WASM ??
      createRequire(import.meta.url).resolve("@embedpdf/pdfium/pdfium.wasm");
    return new Uint8Array(await readFile(path)).buffer;
  }
  const url =
    source ?? `https://cdn.jsdelivr.net/npm/@embedpdf/pdfium@${PDFIUM_VERSION}/dist/pdfium.wasm`;
  const response = await fetch(url, { referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  return response.arrayBuffer();
}

async function startPdfium(source: ArrayBuffer | string | undefined): Promise<WrappedPdfiumModule> {
  const pdfium = await init({ wasmBinary: await loadWasm(source) });
  pdfium.PDFiumExt_Init();
  return pdfium;
}

async function getPdfium(source: ArrayBuffer | string | undefined): Promise<WrappedPdfiumModule> {
  shared ??= startPdfium(source);
  try {
    return await shared;
  } catch (error) {
    // The next call tries again instead of repeating this failure.
    shared = null;
    throw error;
  }
}

/** Number of pages in a PDF. Throws when the file or the password is not valid. */
export async function countPdfPages(
  pdf: ArrayBuffer | Uint8Array,
  options: Pick<RecognizePdfOptions, "password" | "pdfiumWasm"> = {}
): Promise<number> {
  const file = await openPdf(pdf, options);
  try {
    return file.pageCount;
  } finally {
    file.close();
  }
}

async function openPdf(
  pdf: ArrayBuffer | Uint8Array,
  options: Pick<RecognizePdfOptions, "password" | "pdfiumWasm">
): Promise<PdfFile> {
  const bytes = pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf);
  return new PdfFile(await getPdfium(options.pdfiumWasm), bytes, options.password ?? "");
}

/** The 0-based indexes of the pages to read. */
function pageIndexes(pages: readonly number[] | undefined, pageCount: number): number[] {
  if (!pages) return Array.from({ length: pageCount }, (_, index) => index);
  const bad = pages.find((page) => !Number.isInteger(page) || page < 1 || page > pageCount);
  if (bad !== undefined) {
    throw new Error(`pages must be whole numbers from 1 to ${pageCount}, got ${bad}.`);
  }
  // A page read twice would look like a repeated header or footer to finishPages.
  const twice = pages.find((page, at) => pages.indexOf(page) !== at);
  if (twice !== undefined) throw new Error(`pages lists page ${twice} more than once.`);
  return pages.map((page) => page - 1);
}

/**
 * Read a PDF page by page, yielding each page when it is done. Only one
 * rendered page is in memory at a time. A page that fails ends the stream.
 *
 * @param service - An initialized service with `document: { enabled: true }`,
 *   or a wrapper around one whose extra result fields each page passes on.
 */
export async function* recognizePdfStream<T extends DocumentPageResult = DocumentPageResult>(
  service: DocumentRecognizer<T>,
  pdf: ArrayBuffer | Uint8Array,
  options: RecognizePdfOptions = {}
): AsyncGenerator<PdfPage<T>> {
  const {
    dpi = DEFAULT_DPI,
    textLayer = "auto",
    password,
    pdfiumWasm,
    pages,
    ...perPage
  } = options;
  if (!(dpi > 0)) throw new Error(`dpi must be a positive number, got ${dpi}.`);

  const file = await openPdf(pdf, { password, pdfiumWasm });
  try {
    for (const index of pageIndexes(pages, file.pageCount)) {
      const { data, width, height, chars } = file.readPage(index, dpi);
      const layer = textLayer === "auto" ? readTextLayer(chars) : null;
      const result = await service.recognizeDocumentPage(
        {
          data,
          width,
          height,
          ...(layer
            ? {
                knownText: layer.words,
                incompleteWords: layer.incomplete,
                doubtfulCharacters: layer.doubtful,
              }
            : {}),
        },
        perPage
      );
      const { textSource, ...page } = result;
      const source = textSource === "known" ? "text-layer" : "ocr";
      // SAFETY: the spread keeps every field of T but textSource, and the page
      // fields after it replace their namesakes, which is what PdfPage<T> says.
      yield { ...page, pageNumber: index + 1, width, height, source } as PdfPage<T>;
    }
  } finally {
    file.close();
  }
}

/**
 * Read every page of a PDF. See {@link recognizePdfStream} for long files.
 *
 * With every page at hand, this also finds headers and footers that repeat,
 * and gives headings one scale of levels. The stream sees one page at a time,
 * so it does neither.
 */
export async function recognizePdf<T extends DocumentPageResult = DocumentPageResult>(
  service: DocumentRecognizer<T>,
  pdf: ArrayBuffer | Uint8Array,
  options?: RecognizePdfOptions
): Promise<PdfPage<T>[]> {
  const pages: PdfPage<T>[] = [];
  for await (const page of recognizePdfStream(service, pdf, options)) pages.push(page);
  return finishPages(pages, options?.includeFurniture);
}
