// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import type { LayoutRegion } from "../layout/layout.service.js";
import type { CoreCanvas } from "../platform.js";

/**
 * A text line from {@link DocumentHooks.textLines}: a box for the recognizer
 * to read, or a box with text that was already read, which needs a confidence.
 * Text is in reading order.
 */
export type DocumentTextLine = { box: Box; text?: undefined } | RecognitionResult;

/** What the pipeline knows about a page when it asks for its text lines. */
export type TextLinesContext = {
  /**
   * The page the text is read from: upright, flattened, and with the formulas
   * that were read painted over. Line boxes are in its pixels.
   */
  canvas: CoreCanvas;
  /**
   * True when `canvas` has the coordinates of the image passed in: it was not
   * turned, straightened or flattened, so boxes found on that image still fit.
   */
  sameFrame: boolean;
  /** The layout regions, in reading order. */
  regions: readonly LayoutRegion[];
  /** The boxes of the formulas read as LaTeX, which are painted over on `canvas`. */
  formulasRead: readonly Box[];
};

/** A formula region the pipeline is about to read. */
export type FormulaContext = {
  region: LayoutRegion;
  /** Every layout region of the page, in reading order. */
  regions: readonly LayoutRegion[];
  /** As in {@link TextLinesContext}: the region's box has the input's coordinates. */
  sameFrame: boolean;
};

/** Per-call hooks into the document pipeline, for a second engine to take part. */
export type DocumentHooks = {
  /**
   * Give the page's text lines instead of the text detector. A line with
   * `text` keeps it; the recognizer reads the others. Lines that known text,
   * such as a PDF's text layer, covers are dropped, as detected lines are.
   */
  textLines?: (page: TextLinesContext) => Promise<readonly DocumentTextLine[]>;
  /**
   * Return false to skip the formula reader for a region. The region is then
   * read as text.
   */
  readFormula?: (formula: FormulaContext) => boolean;
};
