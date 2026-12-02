// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

const RTL_LETTER =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const LETTER = /\p{L}/u;

/**
 * Text that keeps its left-to-right order inside a right-to-left line: words of
 * other scripts, and numbers with their separators ("12,450.00", "01/12/2026").
 * Arabic-Indic digits are written left to right too.
 */
const LTR_RUN =
  /(?:(?![\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}])\p{L}|\p{N})(?:(?:(?![\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}])[\p{L}\p{M}]|\p{N}|[.,:/_@&+'-](?=\p{N}|[A-Za-z]))*)/gu;

/** A letter with its marks, so that reversing a line keeps them together. */
const CLUSTER = /\P{M}\p{M}*/gu;

const MIRRORED: ReadonlyMap<string, string> = new Map(
  ["()", "[]", "{}", "<>", "\u00AB\u00BB"].flatMap(([open, close]) => [
    [open, close],
    [close, open],
  ])
);

/** True when most letters of the text are of a right-to-left script. */
export function isRightToLeft(text: string): boolean {
  let rtl = 0;
  let letters = 0;
  for (const character of text) {
    if (!LETTER.test(character)) continue;
    letters++;
    if (RTL_LETTER.test(character)) rtl++;
  }
  return rtl * 2 > letters;
}

function reverse(text: string): string {
  return (text.match(CLUSTER) ?? []).reverse().join("");
}

/**
 * Put a right-to-left line read from left to right into the order it is read.
 *
 * PaddleOCR's Arabic model returns a line as it looks, from the left edge, so
 * the line is reversed. Numbers and words of other scripts are then reversed
 * back, and brackets swap sides. Any other line is returned unchanged.
 */
export function toReadingOrder(text: string): string {
  if (!isRightToLeft(text)) return text;
  const reversed = reverse(text).replace(LTR_RUN, reverse);
  return Array.from(reversed, (character) => MIRRORED.get(character) ?? character).join("");
}

/**
 * Order the pieces of a line, given from left to right, as they are read. In a
 * right-to-left line the pieces go from the right, but neighbouring pieces
 * that are not right-to-left keep their order.
 */
export function orderLine<T extends { text: string }>(pieces: readonly T[]): T[] {
  if (!isRightToLeft(pieces.map((piece) => piece.text).join(" "))) return [...pieces];
  const ordered: T[] = [];
  let run: T[] = [];
  for (const piece of [...pieces].reverse()) {
    if (RTL_LETTER.test(piece.text)) {
      ordered.push(...run, piece);
      run = [];
    } else {
      run.unshift(piece);
    }
  }
  return [...ordered, ...run];
}
