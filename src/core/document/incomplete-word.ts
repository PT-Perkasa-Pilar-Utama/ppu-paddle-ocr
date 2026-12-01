// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";

/** A less certain reading is not used. */
const MIN_CONFIDENCE = 0.9;

/** One glyph can stand for up to this many characters, as in the ligature "ffi". */
const MAX_PER_GLYPH = 3;

const SPACES = /\s+/gu;
const ENDS_WITH_DIGIT = /\p{N}$/u;
const STARTS_WITH_DIGIT = /^\p{N}/u;
const LETTERS = /^\p{L}+$/u;
const SYMBOLS = /^[^\p{L}\p{N}]+$/u;

/** A known word with one gap, where the characters could not be decoded. */
export type IncompleteWord = {
  /** Known text before the gap; empty when the word starts with the gap. */
  before: string;
  /** Known text after the gap; empty when the word ends with the gap. */
  after: string;
  /** Number of glyphs in the gap. */
  missing: number;
  /** Box of the whole word, with the gap. */
  box: Box;
  /** The known parts, as they are in the known text. They stay when the gap cannot be filled. */
  pieces: readonly RecognitionResult[];
};

/**
 * Fill the gap of a word from an OCR reading of the whole word, or return null
 * when the reading cannot be trusted.
 *
 * The reading must have the known text on both sides of the gap, and only the
 * gap is taken from it, so OCR never changes a character that is known. Next
 * to a digit the gap is a symbol, such as a minus sign, and elsewhere it is
 * letters: a digit that OCR adds would change a value.
 */
export function fillGap(
  word: IncompleteWord,
  reading: RecognitionResult
): RecognitionResult | null {
  const { before, after, missing, box } = word;
  const text = reading.text.replace(SPACES, "");
  if (reading.confidence < MIN_CONFIDENCE) return null;
  if (!text.startsWith(before) || !text.endsWith(after)) return null;
  // Negative or zero when the two sides overlap in the reading, as with no gap.
  const length = text.length - before.length - after.length;
  if (length < 1 || length > missing * MAX_PER_GLYPH) return null;

  const gap = text.slice(before.length, before.length + length);
  const besideDigit = ENDS_WITH_DIGIT.test(before) || STARTS_WITH_DIGIT.test(after);
  if (!(besideDigit ? SYMBOLS : LETTERS).test(gap)) return null;
  return { text: before + gap + after, box, confidence: reading.confidence };
}
