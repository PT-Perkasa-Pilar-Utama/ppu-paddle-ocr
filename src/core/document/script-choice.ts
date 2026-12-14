// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionHooks, RecognitionResult } from "../base-recognition.service.js";
import type { CoreCanvas } from "../platform.js";
import { intersectionOverUnion } from "./geometry.js";

/** Two readings are of the same text above this overlap; crop scaling can move a box by a pixel. */
const SAME_TEXT_IOU = 0.5;

const LETTER_MARK_OR_DIGIT = /[\p{L}\p{M}\p{N}]/gu;

const HEBREW_LETTER = /[\u05D0-\u05EA]/u;

/**
 * The Hebrew reader's confidence is a mean token probability, not a CTC
 * confidence, so it is not compared with the others below this. On 17 scans
 * of Hebrew books, 87% of its words at 0.95 or more were in the page's text,
 * 58% at 0.90 to 0.95, and 18% at 0.80 to 0.90.
 */
const MIN_HEBREW_CONFIDENCE = 0.9;

/**
 * The Hebrew readings that may replace another reading: sure ones with
 * Hebrew letters. The model also reads Latin, and on an English receipt it
 * turned "M" into "H" and "0" into "O" at 0.97, and read Hebrew into a logo
 * at up to 0.77.
 */
export function trustedHebrew(readings: readonly RecognitionResult[]): RecognitionResult[] {
  return readings.filter(
    ({ text, confidence }) => confidence >= MIN_HEBREW_CONFIDENCE && HEBREW_LETTER.test(text)
  );
}

/** Reads boxes in another script, each reading in reading order. */
export type ScriptReader = {
  read: (
    canvas: CoreCanvas,
    boxes: readonly Box[],
    hooks: RecognitionHooks
  ) => Promise<RecognitionResult[]>;
};

/** The letters, marks and digits of a text. */
export function contentLength(text: string): number {
  return text.match(LETTER_MARK_OR_DIGIT)?.length ?? 0;
}

/**
 * The best of several readings of the same text: confidence times the square
 * root of the length, compared with the longest reading. A tie keeps the first.
 *
 * Confidence alone is not enough. A recognizer that lacks a script can skip
 * what it cannot read and stay sure of the rest: the Greek model read
 * Vietnamese without its accented letters at 0.998, and the Latin model read
 * Russian as nothing at 0.975. On 54 lines in 12 languages that were not used
 * to choose this rule, its readings matched the text by 0.935 on average.
 * The highest confidence gave 0.850, and reading again only below 0.8 gave
 * 0.759.
 */
export function bestReading<T extends { text: string; confidence: number }>(
  readings: readonly [T, ...T[]]
): T {
  const longest = Math.max(...readings.map((reading) => contentLength(reading.text)));
  // Symbols only, such as a ruled line: there is no length to compare.
  if (longest === 0) return readings.reduce((a, b) => (b.confidence > a.confidence ? b : a));
  const score = ({ text, confidence }: T): number =>
    confidence * Math.sqrt(contentLength(text) / longest);
  return readings.reduce((best, reading) => (score(reading) > score(best) ? reading : best));
}

/**
 * Read every box with each script's recognizer too, and keep the best reading
 * of each.
 *
 * A low confidence cannot decide which boxes to read again: the default model
 * read Russian capitals as Latin letters that look the same, at 0.96.
 */
export async function readWithScripts<T extends RecognitionResult>(
  canvas: CoreCanvas,
  items: readonly T[],
  readers: readonly ScriptReader[],
  hooks: RecognitionHooks
): Promise<T[]> {
  if (items.length === 0) return [];
  const boxes = items.map((item) => item.box);
  const others: RecognitionResult[] = [];
  for (const reader of readers) others.push(...(await reader.read(canvas, boxes, hooks)));

  return items.map((item) => {
    const same = others.filter(
      (other) => intersectionOverUnion(other.box, item.box) > SAME_TEXT_IOU
    );
    const { text, confidence } = bestReading([item, ...same]);
    return { ...item, text, confidence };
  });
}
