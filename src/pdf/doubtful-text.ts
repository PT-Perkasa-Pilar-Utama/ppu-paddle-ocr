// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type {
  CharacterExample,
  CharacterUse,
  DoubtfulCharacter,
} from "../core/document/doubtful-character.js";
import { unionBox } from "../core/document/geometry.js";
import type { Box } from "../interface.js";
import type { PlacedChar } from "./pdf-char.js";
import { isBroken, toText } from "./pdf-char.js";

const DIGIT_OR_PUNCTUATION = /^[\p{N}\p{P}]$/u;

/** Fonts with more kinds of characters on a page than this are trusted. */
const MAX_DOUBTFUL_KINDS = 12;
/** Examples of a doubtful character, for OCR to read. */
const MAX_EXAMPLES = 6;
/** Characters an example needs besides the doubtful one. */
const MIN_CONTEXT = 2;
/** Words on one line share this part of the smaller height. */
const SAME_LINE = 0.6;
/** Words next to each other are between these gaps, in shares of the smaller height. */
const MIN_NEIGHBOUR_GAP = -0.2;
const MAX_NEIGHBOUR_GAP = 1.5;

/** True when `next` follows `previous` on its line, as the next word does. */
function isNextWord(previous: Box, next: Box): boolean {
  const height = Math.min(previous.height, next.height);
  const shared =
    Math.min(previous.y + previous.height, next.y + next.height) - Math.max(previous.y, next.y);
  const gap = next.x - (previous.x + previous.width);
  return (
    shared >= SAME_LINE * height &&
    gap >= MIN_NEIGHBOUR_GAP * height &&
    gap <= MAX_NEIGHBOUR_GAP * height
  );
}

/** Fonts that have few kinds of characters on the page, as symbol fonts do. */
function smallFonts(runs: readonly PlacedChar[][]): Set<number> {
  const kinds = new Map<number, Set<number>>();
  for (const { font, code } of runs.flat()) {
    if (font === 0 || isBroken(code)) continue;
    kinds.set(font, (kinds.get(font) ?? new Set()).add(code));
  }
  return new Set(
    [...kinds].filter(([, codes]) => codes.size <= MAX_DOUBTFUL_KINDS).map(([font]) => font)
  );
}

/**
 * Digits and punctuation from fonts with few kinds of characters. Such a font
 * can give a valid but wrong character, such as "6" for a plus-minus sign. A
 * character without a usable example cannot be checked, and is left out.
 */
export function findDoubtful(
  runs: readonly PlacedChar[][],
  uses: ReadonlyMap<PlacedChar, CharacterUse>
): DoubtfulCharacter[] {
  const fonts = smallFonts(runs);
  const boxes = runs.map((run) => unionBox(run.map((char) => char.box)));
  const found = new Map<
    string,
    { text: string; examples: CharacterExample[]; uses: CharacterUse[] }
  >();
  for (const [i, run] of runs.entries()) {
    const left = i > 0 && isNextWord(boxes[i - 1], boxes[i]) ? runs[i - 1] : [];
    const right = i + 1 < runs.length && isNextWord(boxes[i], boxes[i + 1]) ? runs[i + 1] : [];
    for (const [j, char] of run.entries()) {
      const use = uses.get(char);
      const text = String.fromCodePoint(char.code);
      if (!use || !fonts.has(char.font) || !DIGIT_OR_PUNCTUATION.test(text)) continue;
      const key = `${char.font}:${char.code}`;
      const entry = found.get(key) ?? { text, examples: [], uses: [] };
      found.set(key, entry);
      entry.uses.push(use);

      const before = [...left, ...run.slice(0, j)];
      const after = [...run.slice(j + 1), ...right];
      const context = [...before, ...after];
      // The text around it must be known, and not come from the font in doubt.
      const usable =
        context.length >= MIN_CONTEXT &&
        context.every((other) => !isBroken(other.code) && other.font !== char.font);
      if (!usable || entry.examples.length >= MAX_EXAMPLES) continue;
      const box = unionBox([...context, char].map((other) => other.box));
      entry.examples.push({ before: toText(before), after: toText(after), box });
    }
  }
  return [...found.values()].filter((entry) => entry.examples.length > 0);
}
