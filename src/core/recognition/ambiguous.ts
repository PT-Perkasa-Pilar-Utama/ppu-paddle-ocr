// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { DetectedLine } from "../detection/box-geometry.js";
import type { CoreCanvas } from "../platform.js";
import { recognizeBestCrops } from "./batched.js";
import type { DirectedResult, LineItem } from "./line-grouping.js";
import type { RecognitionContext } from "./strategies.js";
import { cropRegion, rotateTallCropIfNeeded } from "./strategies.js";

/**
 * A turned reading with at least this many Han or kana characters makes an
 * ambiguous line vertical. Read turned, two-character columns gave two of
 * them on 101 of 180 rendered pages; no lone glyph (i, 1, l, I, !, |, j, t,
 * f in five fonts at 16 to 96 px) or receipt line did. A confidence margin
 * failed: a turned "1" still reads "1", more confidently than upright.
 */
const MIN_VERTICAL_CJK = 2;

/** Hiragana, katakana and CJK ideographs. */
const CJK_CHARACTER = /[\u3040-\u30ff\u3400-\u9fff]/u;

function cjkCount(text: string): number {
  return [...text].filter((character) => CJK_CHARACTER.test(character)).length;
}

/** Lines for the strategy to read, and the ambiguous lines already read as vertical. */
export type ResolvedLines = { toRead: LineItem[]; readVertical: DirectedResult[] };

/**
 * Decide each ambiguous line by reading its vertical crop, turned upright:
 * it is vertical when that reading has {@link MIN_VERTICAL_CJK} or more CJK
 * characters, and horizontal otherwise. A vertical one keeps that reading:
 * read again by a strategy, in a batch padded to longer lines, the first
 * character of a two-character "exit" sign came back as "H".
 */
export async function resolveAmbiguousLines(
  canvas: CoreCanvas,
  lines: readonly (DetectedLine & { index: number })[],
  ctx: RecognitionContext,
  charactersDictionary?: string[]
): Promise<ResolvedLines> {
  const ambiguous = lines.flatMap((line) => (line.direction === "ambiguous" ? [line] : []));
  const crops = ambiguous.map((line) =>
    rotateTallCropIfNeeded(cropRegion(canvas, line.verticalBox, ctx.platform.canvas), ctx)
  );
  const readings =
    crops.length > 0 ? await recognizeBestCrops(crops, ctx, charactersDictionary) : [];
  const readVertical: DirectedResult[] = [];
  const vertical = new Set<DetectedLine>();
  ambiguous.forEach((line, i) => {
    const reading = readings[i];
    if (!reading || cjkCount(reading.text) < MIN_VERTICAL_CJK) return;
    vertical.add(line);
    const { text, confidence } = reading;
    readVertical.push({ text, confidence, box: line.verticalBox, direction: "vertical" });
  });
  const toRead = lines.flatMap((line): LineItem[] => {
    if (line.direction !== "ambiguous") return [line];
    if (vertical.has(line)) return [];
    return [{ box: line.box, direction: "horizontal", index: line.index }];
  });
  return { toRead, readVertical };
}
