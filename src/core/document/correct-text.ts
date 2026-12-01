// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import type { DoubtfulCharacter } from "./doubtful-character.js";
import { findReplacement, replaceCharacters } from "./doubtful-character.js";
import { intersectionOverUnion } from "./geometry.js";
import type { IncompleteWord } from "./incomplete-word.js";
import { fillGaps } from "./incomplete-word.js";

/** A reading belongs to a word above this overlap; crop scaling can move a box by a pixel. */
const SAME_WORD_IOU = 0.5;

/** Examples can overlap each other, so their readings need a closer match. */
const SAME_EXAMPLE_IOU = 0.9;

/** What the known text of a page may lack or have wrong. */
export type TextDoubts = {
  /**
   * Known words with a gap that could not be decoded. OCR reads each one to
   * fill in its gap, and leaves its pieces as they are if it cannot.
   */
  incompleteWords?: readonly IncompleteWord[];
  /**
   * Known digits and punctuation that can be wrong. OCR reads examples of each,
   * and one that is clearly a symbol on the page is replaced.
   */
  doubtfulCharacters?: readonly DoubtfulCharacter[];
};

/** Read each box of the page by itself. */
export type ReadBoxes = (boxes: Box[]) => Promise<RecognitionResult[]>;

/** Each item with the reading of its box, or undefined when there is none. */
async function readItems<T extends { box: Box }>(
  items: readonly T[],
  minOverlap: number,
  read: ReadBoxes
): Promise<Map<T, RecognitionResult | undefined>> {
  if (items.length === 0) return new Map();
  const readings = await read(items.map((item) => item.box));
  return new Map(
    items.map((item) => [
      item,
      readings.find((reading) => intersectionOverUnion(reading.box, item.box) > minOverlap),
    ])
  );
}

/** Correct what the known text lacks or has wrong, with OCR of those places only. */
export async function correctKnownText(
  known: readonly RecognitionResult[],
  { incompleteWords = [], doubtfulCharacters = [] }: TextDoubts,
  read: ReadBoxes
): Promise<RecognitionResult[]> {
  const filled = fillGaps(await readItems(incompleteWords, SAME_WORD_IOU, read));
  const replaced = new Set([...filled.keys()].flatMap((word) => word.pieces));

  const examples = doubtfulCharacters.flatMap((character) => character.examples);
  const readings = await readItems(examples, SAME_EXAMPLE_IOU, read);
  const symbols = new Map<DoubtfulCharacter, string>();
  for (const character of doubtfulCharacters) {
    const symbol = findReplacement(character, readings);
    if (symbol !== null) symbols.set(character, symbol);
  }

  // ponytail: a wrong character in a word whose gap was filled stays, because
  // its position is in a piece that is gone. Map positions into the filled word
  // if such words turn up.
  const kept = known.filter((word) => !replaced.has(word));
  return [...replaceCharacters(kept, symbols), ...filled.values()];
}
