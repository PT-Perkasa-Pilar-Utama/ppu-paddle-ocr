// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type {
  BaseRecognitionService,
  RecognitionHooks,
  RecognitionResult,
} from "../base-recognition.service.js";
import type { CoreCanvas } from "../platform.js";
import { intersectionOverUnion } from "./geometry.js";

/** Two readings are of the same text above this overlap; crop scaling can move a box by a pixel. */
const SAME_TEXT_IOU = 0.5;

const LETTER_MARK_OR_DIGIT = /[\p{L}\p{M}\p{N}]/gu;

/** A recognizer for another script, with the dictionary it decodes with. */
export type ScriptReader = { recognizer: BaseRecognitionService; dictionary: string[] };

function contentLength(text: string): number {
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
export async function readWithScripts(
  canvas: CoreCanvas,
  items: readonly RecognitionResult[],
  readers: readonly ScriptReader[],
  hooks: RecognitionHooks
): Promise<RecognitionResult[]> {
  if (items.length === 0) return [];
  const boxes = items.map((item) => item.box);
  const others: RecognitionResult[] = [];
  for (const { recognizer, dictionary } of readers) {
    const read = await recognizer.run(
      canvas,
      boxes,
      dictionary,
      "per-box",
      { minimumConfidence: 0 },
      hooks
    );
    others.push(...read);
  }

  return items.map((item) => {
    const same = others.filter(
      (other) => intersectionOverUnion(other.box, item.box) > SAME_TEXT_IOU
    );
    return { ...bestReading([item, ...same]), box: item.box };
  });
}
