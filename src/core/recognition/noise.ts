// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { RecognitionResult } from "../base-recognition.service.js";

/** A minimum confidence at or below this keeps every result. */
export const DISABLED_CONFIDENCE_THRESHOLD = 0;
const MAXIMUM_CONFIDENCE = 1;
const SYMBOL_CONFIDENCE_OFFSET = 0.3;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Drop noise read as text (hatch patterns, logos, barcodes), the way upstream
 * PaddleOCR's drop_score does. A threshold of 0 keeps everything.
 *
 * Noise reads at 0.2-0.45 confidence; real text measures >= 0.65 on our
 * regression set. Symbol-only items (no letter or digit) carry no language
 * evidence - ruled separator lines read as "+-" at ~0.69 - so they must clear
 * a higher bar.
 */
export function dropNoise<T extends RecognitionResult>(
  results: T[],
  minimumConfidence: number
): T[] {
  if (minimumConfidence <= DISABLED_CONFIDENCE_THRESHOLD) return results;
  return results.filter((r) => {
    const bar = LETTER_OR_DIGIT.test(r.text)
      ? minimumConfidence
      : Math.min(MAXIMUM_CONFIDENCE, minimumConfidence + SYMBOL_CONFIDENCE_OFFSET);
    return r.confidence >= bar;
  });
}
