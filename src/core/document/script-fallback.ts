// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type {
  BaseRecognitionService,
  RecognitionHooks,
  RecognitionResult,
} from "../base-recognition.service.js";
import type { CoreCanvas } from "../platform.js";
import { intersectionOverUnion } from "./geometry.js";

/**
 * Text read below this confidence is read again by the other recognizers.
 * A recognizer that lacks a script still returns characters, but unsure ones.
 */
const UNCERTAIN = 0.8;

/** Two readings are of the same text above this overlap; crop scaling can move a box by a pixel. */
const SAME_TEXT_IOU = 0.5;

/** A recognizer for another script, with the dictionary it decodes with. */
export type ScriptReader = { recognizer: BaseRecognitionService; dictionary: string[] };

/**
 * Read uncertain text again with each script's recognizer and keep the most
 * confident reading of each box.
 */
export async function rereadUncertain(
  canvas: CoreCanvas,
  items: readonly RecognitionResult[],
  readers: readonly ScriptReader[],
  hooks: RecognitionHooks
): Promise<RecognitionResult[]> {
  const boxes: Box[] = items.flatMap((item) => (item.confidence < UNCERTAIN ? [item.box] : []));
  if (boxes.length === 0) return [...items];

  const rereads: RecognitionResult[] = [];
  for (const { recognizer, dictionary } of readers) {
    rereads.push(
      ...(await recognizer.run(
        canvas,
        boxes,
        dictionary,
        "per-box",
        { minimumConfidence: 0 },
        hooks
      ))
    );
  }

  return items.map((item) => {
    if (item.confidence >= UNCERTAIN) return item;
    let best = item;
    for (const reread of rereads) {
      if (
        reread.confidence > best.confidence &&
        intersectionOverUnion(reread.box, item.box) > SAME_TEXT_IOU
      ) {
        best = reread;
      }
    }
    return { ...best, box: item.box };
  });
}
