// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import type { LayoutLabel } from "../layout/layout.service.js";
import type { QuarterTurn } from "../orientation/rotate.js";
import type { TableCellSlot } from "../table/structure.js";

/** One piece of a line: recognized text, or a formula whose `text` is LaTeX. */
export type DocumentItem = RecognitionResult & { kind: "text" | "formula" };

/** One table cell with its text. */
export type TableCell = TableCellSlot & {
  /**
   * The cell's text, lines separated by newlines. A formula is LaTeX between $
   * signs, except that one that is only numbers is plain text.
   */
  text: string;
};

type BlockBase = {
  /** The layout model's label, or "unassigned" for text outside every region. */
  label: LayoutLabel | "unassigned";
  /** Position in the coordinates of the image you passed in. */
  box: Box;
  /** Plain text of the block; LaTeX for a formula. */
  text: string;
};

/** Depth of a heading, as in Markdown and HTML. */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** A title or a section heading. */
export type HeadingBlock = BlockBase & {
  type: "heading";
  /** 1 for the document title. */
  level: HeadingLevel;
  /** Height of its region per line, in pixels of the upright page. */
  textHeight: number;
  lines: DocumentItem[][];
};

/** Source code or an algorithm without formulas. */
export type CodeBlock = BlockBase & {
  type: "code";
  /** The code, with its indentation. */
  code: string;
  lines: DocumentItem[][];
};

/** Text: a paragraph, a caption, a page header, and so on. */
export type TextBlock = BlockBase & {
  type: "text";
  /** Items by line, in reading order. */
  lines: DocumentItem[][];
};

/** A table whose structure was read. */
export type TableBlock = BlockBase & {
  type: "table";
  cells: TableCell[];
  /** The table as HTML, with `rowspan` and `colspan`. */
  html: string;
  /** Mean score of the structure the model read (0-1). */
  confidence: number;
};

/** A formula on its own line. */
export type FormulaBlock = BlockBase & {
  type: "formula";
  latex: string;
  /** Mean token probability (0-1). */
  confidence: number;
};

/** A picture, chart or seal, with any text found inside it. */
export type FigureBlock = BlockBase & {
  type: "figure";
  lines: DocumentItem[][];
};

/** One block of a page. Check `type` to see which fields it has. */
export type DocumentBlock =
  | TextBlock
  | HeadingBlock
  | CodeBlock
  | TableBlock
  | FormulaBlock
  | FigureBlock;

/** A page read by the full document pipeline. */
export type DocumentResult = {
  /** The page as Markdown; tables are HTML and formulas are LaTeX. */
  markdown: string;
  /** Plain text of every block, page headers and footers included. */
  text: string;
  /** Every block, in reading order. */
  blocks: DocumentBlock[];
  /**
   * Degrees counter-clockwise the page was turned to make it upright: a page
   * lying a quarter turn clockwise gives 90.
   */
  rotation: QuarterTurn;
  /** Degrees counter-clockwise of tilt removed besides `rotation`; 0 when none was. */
  skew: number;
};

/** A page given with its text, and whether that text was used. */
export type DocumentPageResult = DocumentResult & {
  /**
   * `"known"` when the given text was used, with OCR for what it does not
   * cover. `"ocr"` when none was given, or when it does not match the page.
   */
  textSource: "known" | "ocr";
};
