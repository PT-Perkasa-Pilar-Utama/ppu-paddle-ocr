// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { IncompleteWord } from "../src/core/document/incomplete-word.js";
import { fillGap } from "../src/core/document/incomplete-word.js";
import type { PdfChar } from "../src/pdf/text-layer.js";
import { readTextLayer } from "../src/pdf/text-layer.js";

const box = { x: 0, y: 0, width: 100, height: 20 };

function fill(before: string, after: string, read: string, confidence = 0.99, missing = 1) {
  const word: IncompleteWord = { before, after, missing, box, pieces: [] };
  return fillGap(word, { text: read, confidence, box })?.text ?? null;
}

describe("filling the gap in a word", () => {
  // Words and numbers from real PDFs.
  test.each([
    ["speci", "c", "specific", "specific"],
    ["su", "cient", "sufficient", "sufficient"],
    ["", "e", "The", "The"],
    ["", "0.164", "-0.164", "-0.164"],
    ["$08.00", "0", "$08.00+0", "$08.00+0"],
    ["speci", "c", "speci fic", "specific"],
  ])("%p and %p with the reading %p", (before, after, read, whole) => {
    expect(fill(before, after, read)).toBe(whole);
  });

  test("a reading that changes a known character is not used", () => {
    expect(fill("", "0.164", "-0.184")).toBeNull();
    expect(fill("speci", "c", "spec1fic")).toBeNull();
  });

  test("OCR never adds a digit", () => {
    expect(fill("", "0.164", "10.164")).toBeNull();
    expect(fill("12", "50", "12450")).toBeNull();
    expect(fill("a", "b", "a1b")).toBeNull();
  });

  test("a reading without the gap, too long or uncertain is not used", () => {
    expect(fill("", "0.164", "0.164")).toBeNull();
    expect(fill("ab", "ba", "aba")).toBeNull();
    expect(fill("speci", "c", "specialistic")).toBeNull();
    expect(fill("speci", "c", "specific", 0.8)).toBeNull();
  });
});

describe("incomplete words of a text layer", () => {
  /** Characters side by side, where "?" cannot be decoded. Ten plain lines keep their share low. */
  const layerOf = (value: string) => {
    const place = (text: string, y: number): PdfChar[] =>
      [...text].map((character, i) => ({
        code: character === "?" ? 0x1f : (character.codePointAt(0) ?? 0),
        box: { x: i * 10, y, width: 9, height: 12 },
        visible: true,
        angle: 0,
      }));
    const lines = Array.from({ length: 10 }, (_, i) => place("plain words", 100 + i * 20));
    return readTextLayer([...place(value, 0), ...lines.flat()]);
  };
  const gaps = (value: string) =>
    layerOf(value)?.incomplete.map(({ before, after, missing }) => [before, after, missing]);

  test("finds a gap at the start, in the middle and at the end", () => {
    expect(gaps("a speci?c ?0.164 wol?")).toEqual([
      ["speci", "c", 1],
      ["", "0.164", 1],
      ["wol", "", 1],
    ]);
    expect(gaps("su??cient")).toEqual([["su", "cient", 2]]);
  });

  test("leaves out lone symbols and words with two gaps, and keeps the pieces", () => {
    expect(gaps("a ? b (?) c?d?e")).toEqual([]);
    const layer = layerOf("speci?c");
    expect(layer?.words.slice(0, 2).map((word) => word.text)).toEqual(["speci", "c"]);
    expect(layer?.incomplete[0]?.pieces).toEqual(layer?.words.slice(0, 2) ?? []);
    expect(layer?.incomplete[0]?.box).toEqual({ x: 0, y: 0, width: 69, height: 12 });
  });
});
