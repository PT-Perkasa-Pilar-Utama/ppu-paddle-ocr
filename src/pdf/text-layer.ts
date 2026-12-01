// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { RecognitionResult } from "../core/base-recognition.service.js";
import { unionBox } from "../core/document/geometry.js";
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
};

const LINE_BREAK_HYPHEN = 2;
const HYPHEN = "-";
const REPLACEMENT = 0xfffd;
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;
const WHITESPACE = /\s/;

/** Text turned further than this, in radians, is read by OCR. */
const MAX_ANGLE = 0.1;
/** Above this share of undecodable characters, no character of the layer is trusted. */
const MAX_BROKEN_SHARE = 0.05;
/** A gap wider than this share of the character height starts a new word. */
const WORD_GAP = 0.3;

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
 * The words of a text layer that can be trusted, or null when OCR should read
 * the whole page: there is no visible text, the fonts do not map to Unicode,
 * or most of the text is turned.
 *
 * Hidden and turned characters are left out, so OCR reads what is drawn there.
 */
export function trustedWords(chars: readonly PdfChar[]): RecognitionResult[] | null {
  const visible = chars.filter((char) => char.visible && !isSpace(char.code));
  if (visible.length === 0) return null;
  const broken = visible.filter((char) => isBroken(char.code)).length;
  if (broken / visible.length > MAX_BROKEN_SHARE) return null;
  const turned = visible.filter((char) => isTurned(char)).length;
  if (turned / visible.length > 0.5) return null;

  const words: RecognitionResult[] = [];
  let text = "";
  let boxes: Box[] = [];
  const finish = (): void => {
    if (boxes.length > 0) words.push({ text, box: unionBox(boxes), confidence: 1 });
    text = "";
    boxes = [];
  };

  for (const char of chars) {
    const usable = char.visible && !isSpace(char.code) && !isBroken(char.code) && !isTurned(char);
    if (!usable || !char.box) {
      finish();
      continue;
    }
    const previous = boxes.at(-1);
    if (previous && startsWord(previous, char.box)) finish();
    text += char.code === LINE_BREAK_HYPHEN ? HYPHEN : String.fromCodePoint(char.code);
    boxes.push(char.box);
  }
  finish();
  return words;
}

/** True when a character is turned; a full turn counts as upright. */
function isTurned(char: PdfChar): boolean {
  return Math.abs(Math.sin(char.angle / 2)) > Math.sin(MAX_ANGLE / 2);
}
