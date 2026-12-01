// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/** LaTeX commands that are one character of plain text. Spaces go around operators. */
const COMMANDS: ReadonlyMap<string, string> = new Map([
  ["\\pm", " \u00B1 "],
  ["\\times", " \u00D7 "],
  ["\\leq", " \u2264 "],
  ["\\le", " \u2264 "],
  ["\\geq", " \u2265 "],
  ["\\ge", " \u2265 "],
  ["\\lt", " < "],
  ["\\gt", " > "],
  ["\\%", "%"],
]);

/** Commands that only add space. They can separate two numbers, so each one stays a space. */
const SPACING: ReadonlySet<string> = new Set(["\\,", "\\;", "\\:", "\\ ", "\\quad", "~"]);

const TOKEN = /\\[A-Za-z]+|\\.|\S/gu;
const NUMBER_PART = /^[\d.,%()/+-]$/;
const COMPARISON = /^[<>=]$/;
const LETTER = /^[A-Za-z]$/;
const DIGIT = /\d/;
const SPACES = / {2,}/g;
const NUMBER = /\d[\d.,]*\d|\d/gu;
const LETTER_THEN_COMPARISON = /^[A-Za-z] [<>=\u2264\u2265] /;

/**
 * The text of a formula that is only numbers, such as "48.96 \u00B1 2.84" or
 * "P < 0.001", or null for any other formula.
 *
 * The formula model writes such values with a space after each digit. Every
 * token must be on the lists above: braces, powers, fractions and unknown
 * commands can change a value, so they keep the formula as it is. One letter
 * is allowed, and only before a comparison, because "2x" is a product.
 */
export function plainFormula(latex: string): string | null {
  let text = "";
  let hasLetter = false;
  for (const token of latex.match(TOKEN) ?? []) {
    const command = COMMANDS.get(token);
    if (command !== undefined) {
      text += command;
    } else if (COMPARISON.test(token)) {
      text += ` ${token} `;
    } else if (NUMBER_PART.test(token)) {
      text += token;
    } else if (LETTER.test(token) && text === "") {
      text = token;
      hasLetter = true;
    } else if (SPACING.has(token)) {
      text += " ";
    } else {
      return null;
    }
  }
  const plain = text.replace(SPACES, " ").trim();
  if (!DIGIT.test(plain)) return null;
  return !hasLetter || LETTER_THEN_COMPARISON.test(plain) ? plain : null;
}

/**
 * True when a formula that is only numbers has a number the known text on the
 * same place does not have. The formula model read "-0.008" as "10.008", at
 * 0.95 confidence, where the PDF had "0.008". Signs are not compared, because
 * fonts often cannot decode them.
 */
export function contradictsKnownText(latex: string, known: readonly string[]): boolean {
  const plain = plainFormula(latex);
  if (plain === null || known.length === 0) return false;
  const numbers = new Set(known.flatMap((text) => text.match(NUMBER) ?? []));
  return (plain.match(NUMBER) ?? []).some((number) => !numbers.has(number));
}
