// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";

/** A less certain reading is not used. */
const MIN_CONFIDENCE = 0.9;

/** Readings that must agree before a character is replaced. */
const MIN_AGREEING = 2;

/** A reading with more characters than this in the character's place is not used. */
const MAX_LENGTH = 3;

const SPACES = /\s+/gu;
const DASHES = /[\u00AD\u207B\u2010-\u2015\u2212]/gu;
const SINGLE_QUOTES = /[`\u00B4\u02B9\u2018\u2019\u2032]/gu;
const DOUBLE_QUOTES = /[\u201C\u201D\u2033]/gu;
const DOTS = /[\u2022\u2219\u22C5]/gu;
const ONE_SYMBOL = /^[\p{Sm}\p{So}]$/u;

/** Digits and punctuation that OCR can take for a symbol, by that symbol. */
const LOOKALIKES: ReadonlyMap<string, string> = new Map([
  ["|", "1!/"],
  ["\u2223", "1"],
  ["+", "\u2020\u2021"],
  ["<", "(\u2039\u27E8\u3008"],
  [">", ")\u203A\u27E9\u3009"],
  ["~", "-\u2013\u2014"],
  ["=", "-\u2013\u2014"],
  ["\u00B0", "0"],
  ["\u25CB", "0"],
  ["\u25EF", "0"],
  ["\u25A1", "0"],
  ["\u25CF", ".\u00B7\u2022"],
  ["\u2203", "3"],
  ["\u221E", "8"],
]);

/** A place where a character is used, with the known text next to it. */
export type CharacterExample = {
  before: string;
  after: string;
  /** Box of the character and the text next to it. */
  box: Box;
};

/** A character of a known word, by its position in the word's text. */
export type CharacterUse = { word: RecognitionResult; index: number };

/**
 * One glyph that the known text gives as a digit or a punctuation mark, and
 * that may be something else on the page. It is never a letter: OCR takes one
 * letter for another too often to correct it.
 */
export type DoubtfulCharacter = {
  text: string;
  examples: readonly CharacterExample[];
  /** Every use of the glyph, not only the examples. */
  uses: readonly CharacterUse[];
};

/** Text without spaces, and with characters that look alike made equal. */
function comparable(text: string): string {
  return text
    .normalize("NFKC")
    .replace(DASHES, "-")
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DOTS, "\u00B7")
    .replace(SPACES, "");
}

/** What a reading has in the character's place, or null when it cannot be used. */
function readCharacter(example: CharacterExample, reading: RecognitionResult): string | null {
  if (reading.confidence < MIN_CONFIDENCE) return null;
  const text = comparable(reading.text);
  const before = comparable(example.before);
  const after = comparable(example.after);
  if (!text.startsWith(before) || !text.endsWith(after)) return null;
  const length = text.length - before.length - after.length;
  return length >= 1 && length <= MAX_LENGTH
    ? text.slice(before.length, before.length + length)
    : null;
}

/**
 * The symbol a character should be, or null to keep it. At least two readings,
 * and more than half of the usable ones, must give the same symbol.
 *
 * Agreement alone is not enough, because OCR repeats its mistakes: it read
 * every subscript "0" of one page as "o". So only a symbol replaces a
 * character, and never one that the character looks like.
 */
export function findReplacement(
  character: DoubtfulCharacter,
  readings: ReadonlyMap<CharacterExample, RecognitionResult | undefined>
): string | null {
  const counts = new Map<string, number>();
  let usable = 0;
  for (const example of character.examples) {
    const reading = readings.get(example);
    const text = reading ? readCharacter(example, reading) : null;
    if (text === null) continue;
    usable++;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  for (const [text, count] of counts) {
    if (count < MIN_AGREEING || count <= usable / 2) continue;
    const isLookalike = LOOKALIKES.get(text)?.includes(character.text) ?? false;
    return ONE_SYMBOL.test(text) && text !== comparable(character.text) && !isLookalike
      ? text
      : null;
  }
  return null;
}

/** Known text with every use of the given characters replaced. */
export function replaceCharacters(
  known: readonly RecognitionResult[],
  replacements: ReadonlyMap<DoubtfulCharacter, string>
): RecognitionResult[] {
  const changes = new Map<RecognitionResult, { index: number; from: string; to: string }[]>();
  for (const [{ text: from, uses }, to] of replacements) {
    for (const { word, index } of uses) {
      changes.set(word, [...(changes.get(word) ?? []), { index, from, to }]);
    }
  }
  return known.map((word) => {
    let { text } = word;
    // From the end, so that the positions before a change stay right.
    for (const { index, from, to } of (changes.get(word) ?? []).sort((a, b) => b.index - a.index)) {
      text = text.slice(0, index) + to + text.slice(index + from.length);
    }
    return text === word.text ? word : { ...word, text };
  });
}
