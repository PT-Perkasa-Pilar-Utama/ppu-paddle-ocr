// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { WrappedPdfiumModule } from "@embedpdf/pdfium";
import type { Box } from "../interface.js";
import type { PdfChar } from "./text-layer.js";

const BITMAP_BGRA = 4;
/** Draw annotations, and write RGBA instead of BGRA. */
const RENDER_FLAGS = 0x01 | 0x10;
const WHITE = 0xffffffff;
const ERROR_PASSWORD = 4;
const INVISIBLE_TEXT = 3;
const POINTS_PER_INCH = 72;
/** Sine or cosine of the angle below which text runs along an axis of the page. */
const AXIS_TOLERANCE = 0.1;

/**
 * Longest side of a rendered page, in pixels. A poster-sized page is rendered
 * at a lower resolution, so it cannot use up the memory.
 */
const MAX_SIDE = 5000;

type Heap = {
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
};

/** The module's memory. Read it after each call: memory growth replaces these views. */
function heapOf(pdfium: WrappedPdfiumModule): Heap {
  const module: unknown = pdfium.pdfium;
  if (
    typeof module === "object" &&
    module !== null &&
    "HEAPU8" in module &&
    module.HEAPU8 instanceof Uint8Array &&
    "HEAP32" in module &&
    module.HEAP32 instanceof Int32Array &&
    "HEAPF32" in module &&
    module.HEAPF32 instanceof Float32Array &&
    "HEAPF64" in module &&
    module.HEAPF64 instanceof Float64Array
  ) {
    const { HEAPU8, HEAP32, HEAPF32, HEAPF64 } = module;
    return { HEAPU8, HEAP32, HEAPF32, HEAPF64 };
  }
  throw new Error("The pdfium module does not expose its memory.");
}

/** A rendered page and its text layer, both in the same pixels. */
export type PdfPageContent = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  chars: PdfChar[];
};

/** A PDF opened in pdfium. Call `close()` to free its memory. */
export class PdfFile {
  private readonly memory: number;
  private readonly handle: number;

  public constructor(
    private readonly pdfium: WrappedPdfiumModule,
    bytes: Uint8Array,
    password: string
  ) {
    const { malloc, free } = pdfium.pdfium.wasmExports;
    this.memory = malloc(bytes.length);
    heapOf(pdfium).HEAPU8.set(bytes, this.memory);
    this.handle = pdfium.FPDF_LoadMemDocument(this.memory, bytes.length, password);
    if (!this.handle) {
      const code = pdfium.FPDF_GetLastError();
      free(this.memory);
      throw new Error(
        code === ERROR_PASSWORD
          ? "The PDF needs a password, or the password is wrong."
          : `The PDF could not be opened (pdfium error ${code}).`
      );
    }
  }

  public get pageCount(): number {
    return this.pdfium.FPDF_GetPageCount(this.handle);
  }

  public close(): void {
    this.pdfium.FPDF_CloseDocument(this.handle);
    this.pdfium.pdfium.wasmExports.free(this.memory);
  }

  /** Render page `index` (from 0) and read its text layer. */
  public readPage(index: number, dpi: number): PdfPageContent {
    const page = this.pdfium.FPDF_LoadPage(this.handle, index);
    if (!page) throw new Error(`Page ${index + 1} of the PDF could not be loaded.`);
    try {
      const pageWidth = this.pdfium.FPDF_GetPageWidthF(page);
      const pageHeight = this.pdfium.FPDF_GetPageHeightF(page);
      const scale = Math.min(dpi / POINTS_PER_INCH, MAX_SIDE / Math.max(pageWidth, pageHeight));
      const width = Math.max(1, Math.round(pageWidth * scale));
      const height = Math.max(1, Math.round(pageHeight * scale));
      return {
        data: this.render(page, width, height),
        width,
        height,
        chars: this.readChars(page, width, height),
      };
    } finally {
      this.pdfium.FPDF_ClosePage(page);
    }
  }

  private render(page: number, width: number, height: number): Uint8ClampedArray {
    const { pdfium } = this;
    const bitmap = pdfium.FPDFBitmap_CreateEx(width, height, BITMAP_BGRA, 0, 0);
    if (!bitmap) throw new Error(`No memory for a ${width}x${height} PDF page.`);
    try {
      pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, WHITE);
      pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, RENDER_FLAGS);
      const start = pdfium.FPDFBitmap_GetBuffer(bitmap);
      // Four bytes per pixel, so rows have no padding between them.
      return new Uint8ClampedArray(
        heapOf(pdfium).HEAPU8.subarray(start, start + width * height * 4)
      );
    } finally {
      pdfium.FPDFBitmap_Destroy(bitmap);
    }
  }

  private readChars(page: number, width: number, height: number): PdfChar[] {
    const { pdfium } = this;
    const { malloc, free } = pdfium.pdfium.wasmExports;
    const text = pdfium.FPDFText_LoadPage(page);
    if (!text) return [];
    // Four doubles for a character box, two integers for a pixel position, four
    // floats for a loose box, then six floats for a matrix.
    const out = malloc(80);
    const loose = out + 40;
    const matrix = out + 56;

    const toPixel = (x: number, y: number): [number, number] => {
      pdfium.FPDF_PageToDevice(page, 0, 0, width, height, 0, x, y, out + 32, out + 36);
      const { HEAP32 } = heapOf(pdfium);
      return [HEAP32[(out + 32) / 4], HEAP32[(out + 36) / 4]];
    };
    // FPDFText_GetCharAngle takes a slanted letter, as in italics made from an
    // upright font, for a turned one. The matrix's first two numbers give the
    // direction of the line, which a slant does not change.
    const readAngle = (index: number): number => {
      if (!pdfium.FPDFText_GetMatrix(text, index, matrix)) {
        return pdfium.FPDFText_GetCharAngle(text, index);
      }
      const [a, b] = heapOf(pdfium).HEAPF32.slice(matrix / 4, matrix / 4 + 2);
      return Math.atan2(-b, a);
    };
    const readBox = (index: number, angle: number): Box | null => {
      if (!pdfium.FPDFText_GetCharBox(text, index, out, out + 8, out + 16, out + 24)) return null;
      const [left, right, bottom, top] = heapOf(pdfium).HEAPF64.slice(out / 8, out / 8 + 4);
      // The ink of a comma is small and low, so its own box does not line up with
      // the letters next to it. The loose box is as tall as the line of text. It
      // is not used along the line, where it hides the gaps between words.
      const isLoose = pdfium.FPDFText_GetLooseCharBox(text, index, loose);
      const [looseLeft, looseTop, looseRight, looseBottom] = heapOf(pdfium).HEAPF32.slice(
        loose / 4,
        loose / 4 + 4
      );
      const level = isLoose && Math.abs(Math.sin(angle)) < AXIS_TOLERANCE;
      // Text turned a quarter, which the page's /Rotate entry can turn back.
      const sideways = isLoose && Math.abs(Math.cos(angle)) < AXIS_TOLERANCE;
      const [x1, y1] = toPixel(sideways ? looseLeft : left, level ? looseTop : top);
      const [x2, y2] = toPixel(sideways ? looseRight : right, level ? looseBottom : bottom);
      // A rotated page swaps the corners.
      return {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        width: Math.max(1, Math.abs(x2 - x1)),
        height: Math.max(1, Math.abs(y2 - y1)),
      };
    };

    try {
      // A page turned by its /Rotate entry turns its upright text with it.
      const pageAngle = (pdfium.FPDFPage_GetRotation(page) * Math.PI) / 2;
      const chars: PdfChar[] = [];
      const count = pdfium.FPDFText_CountChars(text);
      for (let index = 0; index < count; index++) {
        const object = pdfium.FPDFText_GetTextObject(text, index);
        const angle = readAngle(index);
        chars.push({
          code: pdfium.FPDFText_GetUnicode(text, index),
          box: readBox(index, angle),
          visible: !object || pdfium.FPDFTextObj_GetTextRenderMode(object) !== INVISIBLE_TEXT,
          angle: angle + pageAngle,
          font: object ? pdfium.FPDFTextObj_GetFont(object) : 0,
        });
      }
      return chars;
    } finally {
      free(out);
      pdfium.FPDFText_ClosePage(text);
    }
  }
}
