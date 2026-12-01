// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import { unionBox } from "./geometry.js";

/**
 * Words closer than this many text heights are one phrase. A normal space is
 * about 0.2. The limit stays near it, because OCR boxes have a margin that
 * narrows the gap between two columns.
 */
const MAX_GAP = 0.3;

/** Boxes may overlap by this many text heights, as slanted letters do. */
const MAX_OVERLAP = 0.5;

/** Share of the smaller height that two words on one line have in common. */
const SAME_LINE = 0.6;

/** Neighbouring items on one line, and the box around them. */
export type Phrase<T> = { box: Box; items: T[] };

function follows(previous: Box, next: Box): boolean {
  const height = Math.min(previous.height, next.height);
  const shared =
    Math.min(previous.y + previous.height, next.y + next.height) - Math.max(previous.y, next.y);
  const gap = next.x - (previous.x + previous.width);
  return shared >= SAME_LINE * height && gap <= MAX_GAP * height && gap >= -MAX_OVERLAP * height;
}

/**
 * Join items that stand next to each other on a line. A PDF's text comes one
 * word at a time, but a table cell is matched more reliably by a whole phrase.
 */
export function toPhrases<T extends { box: Box }>(items: readonly T[]): Phrase<T>[] {
  const phrases: Phrase<T>[] = [];
  for (const item of [...items].sort((a, b) => a.box.x - b.box.x)) {
    const phrase = phrases.find(({ box }) => follows(box, item.box));
    if (phrase) {
      phrase.items.push(item);
      phrase.box = unionBox([phrase.box, item.box]);
    } else {
      phrases.push({ box: item.box, items: [item] });
    }
  }
  return phrases;
}
