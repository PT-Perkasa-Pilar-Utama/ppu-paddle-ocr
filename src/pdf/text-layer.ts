// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { RecognitionResult } from "../core/base-recognition.service.js";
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
const HYPHEN = "-";
const REPLACEMENT = 0xfffd;
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;
const WHITESPACE = /\s/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Text turned further than this, in radians, is read by OCR. */
const MAX_ANGLE = 0.1;
/** Above this share of undecodable characters, no character of the layer is trusted. */
const MAX_BROKEN_SHARE = 0.05;
/** A gap wider than this share of the character height starts a new word. */
const WORD_GAP = 0.3;

/** The part of a page's text layer that can be trusted. */
export type TextLayer = {
  words: RecognitionResult[];
  /** Words with an undecodable gap. Their pieces are also in `words`. */
  incomplete: IncompleteWord[];
};

/** Codes that PDFs and pdfium also use for glyphs they know nothing about. */
const SHARED_CODES: ReadonlySet<number> = new Set([0, REPLACEMENT]);

/** A character with a position, for the steps after unusable ones are left out. */
type PlacedChar = PdfChar & { box: Box };

function isBroken(code: number): boolean {
  return (
    code === REPLACEMENT ||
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
export function readTextLayer(chars: readonly PdfChar[]): TextLayer | null {
  const visible = chars.filter((char) => char.visible && !isSpace(char.code));
  if (visible.length === 0) return null;
  const broken = visible.filter((char) => isBroken(char.code)).length;
  if (broken / visible.length > MAX_BROKEN_SHARE) return null;
  const turned = visible.filter((char) => isTurned(char)).length;
  if (turned / visible.length > 0.5) return null;

  const layer: TextLayer = { words: [], incomplete: [] };
  let run: PlacedChar[] = [];
  const finish = (): void => {
    addRun(layer, run);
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
  return layer;
}

function toWord(chars: readonly PlacedChar[]): RecognitionResult {
  const text = chars.map(({ code }) =>
    code === LINE_BREAK_HYPHEN ? HYPHEN : String.fromCodePoint(code)
  );
  return { text: text.join(""), box: unionBox(chars.map((char) => char.box)), confidence: 1 };
}

/** The glyph of a gap of one, or null when other glyphs can have the same id. */
function glyphOf(gap: readonly PlacedChar[]): string | null {
  const [char, ...others] = gap;
  if (!char || others.length > 0 || char.font === 0 || SHARED_CODES.has(char.code)) return null;
  return `${char.font}:${char.code}`;
}

/** Add a run of characters with no space between them, split at undecodable ones. */
function addRun(layer: TextLayer, run: readonly PlacedChar[]): void {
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
  const pieces = parts.map((part) => (part.length > 0 ? toWord(part) : null));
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

/** True when a character is turned; a full turn counts as upright. */
function isTurned(char: PdfChar): boolean {
  return Math.abs(Math.sin(char.angle / 2)) > Math.sin(MAX_ANGLE / 2);
}
