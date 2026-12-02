// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { RecognitionResult } from "../core/base-recognition.service.js";
import type {
  CharacterExample,
  CharacterUse,
  DoubtfulCharacter,
} from "../core/document/doubtful-character.js";
import { unionBox } from "../core/document/geometry.js";
import type { IncompleteWord } from "../core/document/incomplete-word.js";
import type { Box } from "../interface.js";

/** One character of a PDF page's text layer. */
export type PdfChar = {
  /** Unicode code point; pdfium gives 2 for a hyphen at a line break. */
  code: number;
  /** Position on the rendered page in pixels, or null when the PDF has none. */
  box: Box | null;
  /** False for text a reader cannot see, such as a scanner's own OCR layer. */
  visible: boolean;
  /** Rotation in radians. */
  angle: number;
  /** Identifies the font within its page; 0 when the character has none. */
  font: number;
};

const LINE_BREAK_HYPHEN = 2;
/**
 * Stands for a code 2 that is not a line-break hyphen. U+FFFE is never text,
 * and unlike U+FFFD it still tells the font's glyphs apart.
 */
const NOT_A_HYPHEN = 0xfffe;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const HYPHEN = "-";
const REPLACEMENT = 0xfffd;
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;
const WHITESPACE = /\s/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT_OR_PUNCTUATION = /^[\p{N}\p{P}]$/u;

/** Text turned further than this, in radians, is read by OCR. */
const MAX_ANGLE = 0.1;
/** Above this share of undecodable characters, no character of the layer is trusted. */
const MAX_BROKEN_SHARE = 0.05;
/** A gap wider than this share of the character height starts a new word. */
const WORD_GAP = 0.3;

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

/** The part of a page's text layer that can be trusted. */
export type TextLayer = {
  words: RecognitionResult[];
  /** Words with an undecodable gap. Their pieces are also in `words`. */
  incomplete: IncompleteWord[];
  /** Characters of `words` that can be wrong: their font may not map to Unicode correctly. */
  doubtful: DoubtfulCharacter[];
};

/** Codes that PDFs and pdfium also use for glyphs they know nothing about. */
const SHARED_CODES: ReadonlySet<number> = new Set([0, REPLACEMENT]);

/** A character with a position, for the steps after unusable ones are left out. */
type PlacedChar = PdfChar & { box: Box };

function isBroken(code: number): boolean {
  return (
    code === REPLACEMENT ||
    code === NOT_A_HYPHEN ||
    (code >= PRIVATE_USE_START && code <= PRIVATE_USE_END) ||
    (code < 32 && code !== LINE_BREAK_HYPHEN)
  );
}

function isSpace(code: number): boolean {
  return WHITESPACE.test(String.fromCodePoint(code));
}

function startsWord(previous: Box, next: Box): boolean {
  const height = Math.max(previous.height, next.height);
  const gap = next.x - (previous.x + previous.width);
  const drop = Math.abs(next.y + next.height / 2 - (previous.y + previous.height / 2));
  return gap > height * WORD_GAP || gap < -height || drop > height / 2;
}

/**
 * The text of a text layer that can be trusted, or null when OCR should read
 * the whole page: there is no visible text, the fonts do not map to Unicode,
 * or most of the text is turned.
 *
 * Hidden and turned characters are left out. So are undecodable ones, but a
 * word with one gap of them is also listed as incomplete, for OCR to fill in.
 */
export function readTextLayer(given: readonly PdfChar[]): TextLayer | null {
  const chars = withHyphensChecked(given);
  const visible = chars.filter((char) => char.visible && !isSpace(char.code));
  if (visible.length === 0) return null;
  const broken = visible.filter((char) => isBroken(char.code)).length;
  if (broken / visible.length > MAX_BROKEN_SHARE) return null;
  const turned = visible.filter((char) => isTurned(char)).length;
  if (turned / visible.length > 0.5) return null;

  const layer: TextLayer = { words: [], incomplete: [], doubtful: [] };
  const runs: PlacedChar[][] = [];
  let run: PlacedChar[] = [];
  const finish = (): void => {
    if (run.length > 0) runs.push(run);
    run = [];
  };

  for (const char of chars) {
    const { box } = char;
    if (!box || !char.visible || isSpace(char.code) || isTurned(char)) {
      finish();
      continue;
    }
    const previous = run.at(-1);
    if (previous && startsWord(previous.box, box)) finish();
    run.push({ ...char, box });
  }
  finish();

  const uses: CharacterUses = new Map();
  for (const chars of runs) addRun(layer, chars, uses);
  layer.doubtful = findDoubtful(runs, uses);
  return layer;
}

/** True when the character after `index` is on another line, as after a line-break hyphen. */
function endsLine(chars: readonly PdfChar[], index: number): boolean {
  const next = chars[index + 1];
  if (!next || next.code === LINE_FEED || next.code === CARRIAGE_RETURN) return true;
  const here = chars[index].box;
  const after = chars.slice(index + 1).find((char) => char.box && !isSpace(char.code))?.box;
  if (!here || !after) return true;
  const height = Math.max(here.height, after.height);
  const drop = Math.abs(after.y + after.height / 2 - (here.y + here.height / 2));
  return drop >= height / 2 || after.x <= here.x;
}

/**
 * pdfium gives code 2 for a hyphen at a line break, but a font can also use it
 * for a glyph of its own: one used it for a delta. A font with a code 2 inside
 * a line uses it for such a glyph, so all its code 2s are undecodable.
 */
function withHyphensChecked(chars: readonly PdfChar[]): readonly PdfChar[] {
  const fonts = new Set(
    chars
      .filter((char, index) => char.code === LINE_BREAK_HYPHEN && !endsLine(chars, index))
      .map((char) => char.font)
  );
  if (fonts.size === 0) return chars;
  return chars.map((char) =>
    char.code === LINE_BREAK_HYPHEN && fonts.has(char.font) ? { ...char, code: NOT_A_HYPHEN } : char
  );
}

/** Where each character went in the words. */
type CharacterUses = Map<PlacedChar, CharacterUse>;

function toText(chars: readonly PlacedChar[]): string {
  return chars.map(toCharacter).join("");
}

function toCharacter({ code }: PlacedChar): string {
  return code === LINE_BREAK_HYPHEN ? HYPHEN : String.fromCodePoint(code);
}

function toWord(chars: readonly PlacedChar[], uses: CharacterUses): RecognitionResult {
  const box = unionBox(chars.map((char) => char.box));
  const word = { text: toText(chars), box, confidence: 1 };
  let index = 0;
  for (const char of chars) {
    uses.set(char, { word, index });
    index += toCharacter(char).length;
  }
  return word;
}

/** The glyph of a gap of one, or null when other glyphs can have the same id. */
function glyphOf(gap: readonly PlacedChar[]): string | null {
  const [char, ...others] = gap;
  if (!char || others.length > 0 || char.font === 0 || SHARED_CODES.has(char.code)) return null;
  return `${char.font}:${char.code}`;
}

/** Add a run of characters with no space between them, split at undecodable ones. */
function addRun(layer: TextLayer, run: readonly PlacedChar[], uses: CharacterUses): void {
  const parts: PlacedChar[][] = [[]];
  let gaps = 0;
  const gap: PlacedChar[] = [];
  for (const [index, char] of run.entries()) {
    if (!isBroken(char.code)) {
      parts.at(-1)?.push(char);
      continue;
    }
    gap.push(char);
    if (index > 0 && isBroken(run[index - 1].code)) continue;
    gaps++;
    parts.push([]);
  }
  const pieces = parts.map((part) => (part.length > 0 ? toWord(part, uses) : null));
  const known = pieces.filter((piece) => piece !== null);
  layer.words.push(...known);
  if (gaps !== 1 || !known.some((piece) => LETTER_OR_DIGIT.test(piece.text))) return;
  const [before, after] = pieces;
  layer.incomplete.push({
    before: before?.text ?? "",
    after: after?.text ?? "",
    missing: gap.length,
    glyph: glyphOf(gap),
    box: unionBox(run.map((char) => char.box)),
    pieces: known,
  });
}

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
function findDoubtful(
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

/** True when a character is turned; a full turn counts as upright. */
function isTurned(char: PdfChar): boolean {
  return Math.abs(Math.sin(char.angle / 2)) > Math.sin(MAX_ANGLE / 2);
}
