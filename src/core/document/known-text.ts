// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import { levenshteinDistance } from "../../utils.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import { holdsCentre, intersectionOverUnion } from "./geometry.js";

/** Lines read to check a page. They are spread from the top to the bottom. */
const MAX_LINES = 8;

/** A shorter line can differ by chance. */
const MIN_CHARACTERS = 6;

/** A line the recognizer is less sure of says nothing about the known text. */
const MIN_CONFIDENCE = 0.9;

/**
 * Share of a line's characters the recognizer must know. Without this, correct
 * Russian text fails: a recognizer without Cyrillic read it as Latin letters
 * that look the same, at 0.96 confidence.
 */
const MIN_READABLE = 0.9;

/**
 * Known text that matches the page less than this is wrong. Correct Latin
 * lines measured 0.88 to 1.00, and wrong ones 0.07 to 0.42.
 */
const MIN_SIMILARITY = 0.5;

/** Two boxes are of the same line above this overlap; crop scaling can move one by a pixel. */
const SAME_LINE_IOU = 0.5;

const LETTER_MARK_OR_DIGIT = /[\p{L}\p{M}\p{N}]/u;

/** A detected line, and what the known text says is on it. */
type KnownLine = { box: Box; characters: string[] };

/** The characters worth comparing: case, spaces and punctuation are left out. */
function comparable(text: string): string[] {
  return [...text.normalize("NFKC").toLowerCase()].filter((c) => LETTER_MARK_OR_DIGIT.test(c));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Detected lines whose known text is long enough and readable, spread down the page. */
export function linesToCheck(
  detected: readonly Box[],
  known: readonly RecognitionResult[],
  dictionary: readonly string[]
): KnownLine[] {
  const readable = new Set(dictionary.flatMap(comparable));
  const lines: KnownLine[] = [];
  for (const box of [...detected].sort((a, b) => a.y - b.y)) {
    const words = known
      .filter((word) => holdsCentre(box, word.box))
      .sort((a, b) => a.box.x - b.box.x);
    const characters = comparable(words.map((word) => word.text).join(""));
    const share = characters.filter((c) => readable.has(c)).length / characters.length;
    if (characters.length >= MIN_CHARACTERS && share >= MIN_READABLE) {
      lines.push({ box, characters });
    }
  }
  if (lines.length <= MAX_LINES) return lines;
  const step = (lines.length - 1) / (MAX_LINES - 1);
  return Array.from({ length: MAX_LINES }, (_, i) => lines[Math.round(i * step)]);
}

/**
 * True unless the page clearly shows something else than the known text.
 *
 * With no line the recognizer can judge, the known text is kept: failing to
 * read a script is no evidence against its text.
 */
export function knownTextMatches(
  lines: readonly KnownLine[],
  readings: readonly RecognitionResult[]
): boolean {
  const similarities: number[] = [];
  for (const { box, characters } of lines) {
    const reading = readings.find((r) => intersectionOverUnion(r.box, box) > SAME_LINE_IOU);
    if (!reading || reading.confidence < MIN_CONFIDENCE) continue;
    const read = comparable(reading.text);
    const longest = Math.max(read.length, characters.length);
    const distance = levenshteinDistance(read.join(""), characters.join(""));
    similarities.push(1 - distance / longest);
  }
  return similarities.length === 0 || median(similarities) >= MIN_SIMILARITY;
}
