// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { IncompleteWord } from "../src/core/document/incomplete-word.js";
import { fillGaps } from "../src/core/document/incomplete-word.js";
import type { PdfChar } from "../src/pdf/text-layer.js";
import { readTextLayer } from "../src/pdf/text-layer.js";

const box = { x: 0, y: 0, width: 100, height: 20 };

function fill(before: string, after: string, read: string, confidence = 0.99, missing = 1) {
  const word: IncompleteWord = { before, after, missing, glyph: null, box, pieces: [] };
  return fillGaps(new Map([[word, { text: read, confidence, box }]])).get(word)?.text ?? null;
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

describe("one glyph is the same text everywhere on a page", () => {
  /** Fill words given as [before, after, reading, confidence, glyph]. */
  const fillAll = (...rows: [string, string, string, number, (string | null)?][]) => {
    const words = rows.map(([before, after, , , glyph = "7:30"]) => {
      const word: IncompleteWord = { before, after, missing: 1, glyph, box, pieces: [] };
      return word;
    });
    const filled = fillGaps(
      new Map(
        rows.map(([, , text, confidence], i) => [words[i], { text, confidence, box }] as const)
      )
    );
    return words.map((word) => filled.get(word)?.text ?? null);
  };

  // These readings are from one page. Its "affinity" has the glyph of "sufficient".
  test("most readings replace a different one", () => {
    const filled = fillAll(
      ["high-a", "nity", "high-afinity", 0.96],
      ["su", "cient", "sufficient", 0.99],
      ["su", "cient", "sufficient", 0.99]
    );
    expect(filled).toEqual(["high-affinity", "sufficient", "sufficient"]);
  });

  // The readings of the minus signs of one table.
  test("readings that agree fill the gaps that could not be read", () => {
    const filled = fillAll(
      ["", "0.164", "0.164", 0.94],
      ["", "0.130", "-0.130", 0.97],
      ["", "0.008", "-0.008", 0.8],
      ["", "0.001", "-0.001", 0.94]
    );
    expect(filled).toEqual(["-0.164", "-0.130", "-0.008", "-0.001"]);
  });

  test("without a majority no reading is used", () => {
    const rows: [string, string, string, number][] = [
      ["high-a", "nity", "high-afinity", 0.96],
      ["su", "cient", "sufficient", 0.99],
    ];
    expect(fillAll(...rows)).toEqual([null, null]);
  });

  test("one reading does not decide other gaps", () => {
    expect(fillAll(["", "0.130", "-0.130", 0.97], ["", "0.164", "0.164", 0.94])).toEqual([
      "-0.130",
      null,
    ]);
  });

  test("letters never go next to a digit, even when readings agree", () => {
    const filled = fillAll(
      ["speci", "c", "specific", 0.99],
      ["modi", "ed", "modified", 0.99],
      ["", "12", "12", 0.99]
    );
    expect(filled).toEqual(["specific", "modified", null]);
  });

  test("other glyphs and gaps without a known glyph are not compared", () => {
    const filled = fillAll(
      ["", "0.130", "-0.130", 0.97],
      ["", "0.023", "-0.023", 0.97],
      ["", "0.164", "0.164", 0.94, "8:30"],
      ["", "0.069", "0.069", 0.96, null]
    );
    expect(filled).toEqual(["-0.130", "-0.023", null, null]);
  });
});

describe("incomplete words of a text layer", () => {
  /** Characters side by side, where "?" cannot be decoded. Ten plain lines keep their share low. */
  const layerOf = (value: string, undecodable = 0x1f) => {
    const place = (text: string, y: number): PdfChar[] =>
      [...text].map((character, i) => ({
        code: character === "?" ? undecodable : (character.codePointAt(0) ?? 0),
        box: { x: i * 10, y, width: 9, height: 12 },
        visible: true,
        angle: 0,
        font: 7,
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

  test("identifies the glyph of a gap of one by its font and code", () => {
    const glyphs = layerOf("a?b c?d e??f")?.incomplete.map((word) => word.glyph);
    expect(glyphs).toEqual(["7:31", "7:31", null]);
    const shared = layerOf("a?b", 0)?.incomplete.map((word) => word.glyph);
    expect(shared).toEqual([null]);
  });

  test("leaves out lone symbols and words with two gaps, and keeps the pieces", () => {
    expect(gaps("a ? b (?) c?d?e")).toEqual([]);
    const layer = layerOf("speci?c");
    expect(layer?.words.slice(0, 2).map((word) => word.text)).toEqual(["speci", "c"]);
    expect(layer?.incomplete[0]?.pieces).toEqual(layer?.words.slice(0, 2) ?? []);
    expect(layer?.incomplete[0]?.box).toEqual({ x: 0, y: 0, width: 69, height: 12 });
  });
});
