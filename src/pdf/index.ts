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

/** The part of a service this module needs, so it works with every platform's service. */
export type DocumentRecognizer = {
  recognizeDocumentPage: (
    page: DocumentPage,
    options?: RecognizeDocumentOptions
  ) => Promise<DocumentPageResult>;
};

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

/**
 * Read a PDF page by page, yielding each page when it is done. Only one
 * rendered page is in memory at a time. A page that fails ends the stream.
 *
 * @param service - An initialized service with `document: { enabled: true }`.
 */
export async function* recognizePdfStream(
  service: DocumentRecognizer,
  pdf: ArrayBuffer | Uint8Array,
  options: RecognizePdfOptions = {}
): AsyncGenerator<PdfPageResult> {
  const { dpi = DEFAULT_DPI, textLayer = "auto", password, pdfiumWasm, ...perPage } = options;
  if (!(dpi > 0)) throw new Error(`dpi must be a positive number, got ${dpi}.`);

  const file = await openPdf(pdf, { password, pdfiumWasm });
  try {
    for (let index = 0; index < file.pageCount; index++) {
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
      yield { ...page, pageNumber: index + 1, width, height, source };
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
export async function recognizePdf(
  service: DocumentRecognizer,
  pdf: ArrayBuffer | Uint8Array,
  options?: RecognizePdfOptions
): Promise<PdfPageResult[]> {
  const pages: PdfPageResult[] = [];
  for await (const page of recognizePdfStream(service, pdf, options)) pages.push(page);
  return finishPages(pages, options?.includeFurniture);
}
