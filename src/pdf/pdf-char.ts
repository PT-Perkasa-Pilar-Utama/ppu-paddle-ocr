// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../interface.js";

/** One character of a PDF page's text layer. */
export type PdfChar = {
  /** Unicode code point; pdfium gives 2 for a hyphen at a line break. */
  code: number;
  /** Position on the rendered page in pixels, or null when the PDF has none. */
  box: Box | null;
  /** False for text a reader cannot see, such as a scanner's own OCR layer. */
  visible: boolean;
  /** Rotation in radians. */
  angle: number;
  /** Identifies the font within its page; 0 when the character has none. */
  font: number;
};

export const LINE_BREAK_HYPHEN = 2;
/**
 * Stands for a code 2 that is not a line-break hyphen. U+FFFE is never text,
 * and unlike U+FFFD it still tells the font's glyphs apart.
 */
export const NOT_A_HYPHEN = 0xfffe;
const HYPHEN = "-";
export const REPLACEMENT = 0xfffd;
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;

/** A character with a position, for the steps after unusable ones are left out. */
export type PlacedChar = PdfChar & { box: Box };

/** True for a code that stands for no character: the PDF's font does not say which. */
export function isBroken(code: number): boolean {
  return (
    code === REPLACEMENT ||
    code === NOT_A_HYPHEN ||
    (code >= PRIVATE_USE_START && code <= PRIVATE_USE_END) ||
    (code < 32 && code !== LINE_BREAK_HYPHEN)
  );
}

export function toText(chars: readonly PlacedChar[]): string {
  return chars.map(toCharacter).join("");
}

export function toCharacter({ code }: PlacedChar): string {
  return code === LINE_BREAK_HYPHEN ? HYPHEN : String.fromCodePoint(code);
}
