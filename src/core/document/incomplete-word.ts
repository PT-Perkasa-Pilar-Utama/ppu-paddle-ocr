// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";

/** A less certain reading is not used. */
const MIN_CONFIDENCE = 0.9;

/** One glyph can stand for up to this many characters, as in the ligature "ffi". */
const MAX_PER_GLYPH = 3;

/** Readings of a glyph that must agree before they decide its other gaps. */
const MIN_AGREEING = 2;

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
  /**
   * Identifies the glyph of a gap of one: equal values are the same glyph. Null
   * for a longer gap, or when different glyphs can share the code.
   */
  glyph: string | null;
  /** Box of the whole word, with the gap. */
  box: Box;
  /** The known parts, as they are in the known text. They stay when the gap cannot be filled. */
  pieces: readonly RecognitionResult[];
};

/** The text of a gap, and how sure OCR is of it. */
type Fill = { text: string; confidence: number };

/** Next to a digit a gap is a symbol, elsewhere letters: a digit that is added changes a value. */
function fits({ before, after }: IncompleteWord, gap: string): boolean {
  const besideDigit = ENDS_WITH_DIGIT.test(before) || STARTS_WITH_DIGIT.test(after);
  return (besideDigit ? SYMBOLS : LETTERS).test(gap);
}

/**
 * The gap of a word in an OCR reading of the whole word, or null when the
 * reading cannot be trusted. It must have the known text on both sides of the
 * gap, so OCR never changes a character that is known.
 */
function readGap(word: IncompleteWord, reading: RecognitionResult): Fill | null {
  const { before, after, missing } = word;
  const text = reading.text.replace(SPACES, "");
  if (reading.confidence < MIN_CONFIDENCE) return null;
  if (!text.startsWith(before) || !text.endsWith(after)) return null;
  // Negative or zero when the two sides overlap in the reading, as with no gap.
  const length = text.length - before.length - after.length;
  if (length < 1 || length > missing * MAX_PER_GLYPH) return null;

  const gap = text.slice(before.length, before.length + length);
  return fits(word, gap) ? { text: gap, confidence: reading.confidence } : null;
}

/** What the readings of one glyph say. */
type Verdict =
  | { kind: "single" }
  /** At least two readings, and more than half of them, say this. */
  | { kind: "agreed"; fill: Fill }
  | { kind: "disputed" };

function judge(fills: readonly Fill[]): Verdict {
  if (fills.length === 1) return { kind: "single" };
  for (const { text } of fills) {
    const same = fills.filter((fill) => fill.text === text);
    if (same.length >= MIN_AGREEING && same.length > fills.length / 2) {
      const confidence = Math.min(...same.map((fill) => fill.confidence));
      return { kind: "agreed", fill: { text, confidence } };
    }
  }
  return { kind: "disputed" };
}

/**
 * Fill the gaps of a page's words from OCR readings of the whole words. A word
 * whose gap cannot be filled is not in the result.
 *
 * One glyph is the same text everywhere on a page, but OCR can read it in two
 * ways: it read the "ffi" of "affinity" as "fi", at 0.96 confidence. So the
 * readings of a glyph are compared. What most of them say replaces the others,
 * and also fills the gaps that could not be read. With no majority, none of
 * them is used.
 */
export function fillGaps(
  readings: ReadonlyMap<IncompleteWord, RecognitionResult | undefined>
): Map<IncompleteWord, RecognitionResult> {
  const own = new Map<IncompleteWord, Fill>();
  const byGlyph = new Map<string, Fill[]>();
  for (const [word, reading] of readings) {
    const fill = reading && readGap(word, reading);
    if (!fill) continue;
    own.set(word, fill);
    if (word.glyph !== null) byGlyph.set(word.glyph, [...(byGlyph.get(word.glyph) ?? []), fill]);
  }
  const verdicts = new Map([...byGlyph].map(([glyph, fills]) => [glyph, judge(fills)]));

  const filled = new Map<IncompleteWord, RecognitionResult>();
  for (const word of readings.keys()) {
    const verdict = word.glyph === null ? undefined : verdicts.get(word.glyph);
    if (verdict?.kind === "disputed") continue;
    const fill = verdict?.kind === "agreed" ? verdict.fill : own.get(word);
    if (!fill || !fits(word, fill.text)) continue;
    const text = word.before + fill.text + word.after;
    filled.set(word, { text, box: word.box, confidence: fill.confidence });
  }
  return filled;
}
