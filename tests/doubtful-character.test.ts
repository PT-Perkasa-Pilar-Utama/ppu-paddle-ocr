// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { RecognitionResult } from "../src/core/base-recognition.service.js";
import { correctKnownText } from "../src/core/document/correct-text.js";
import type { DoubtfulCharacter } from "../src/core/document/doubtful-character.js";
import type { IncompleteWord } from "../src/core/document/incomplete-word.js";
import type { PdfChar } from "../src/pdf/text-layer.js";
import { readTextLayer } from "../src/pdf/text-layer.js";

const at = (row: number) => ({ x: 0, y: row * 100, width: 100, height: 20 });
const known = (text: string, row: number): RecognitionResult => ({
  text,
  box: at(row),
  confidence: 1,
});

/** Correct words that all have one glyph, given what OCR reads for each word. */
async function correct(
  character: string,
  ...rows: [word: string, reading: string, confidence?: number][]
): Promise<string[]> {
  const words = rows.map(([word], row) => known(word, row));
  const doubtful: DoubtfulCharacter = {
    text: character,
    examples: words.map(({ text, box }) => {
      const index = text.indexOf(character);
      return { before: text.slice(0, index), after: text.slice(index + character.length), box };
    }),
    uses: words.map((word) => ({ word, index: word.text.indexOf(character) })),
  };
  const corrected = await correctKnownText(words, { doubtfulCharacters: [doubtful] }, async () =>
    rows.map(([, text, confidence = 0.99], row) => ({ text, confidence, box: at(row) }))
  );
  return corrected.map((word) => word.text);
}

describe("characters that are wrong in the known text", () => {
  // The words and symbols are from real PDFs.
  test("a symbol that readings agree on replaces the character everywhere", async () => {
    const means = await correct(
      "6",
      ["3.16SD", "3.1\u00B1SD"],
      ["mean6SD", "mean \u00B1 SD"],
      // OCR is unsure of this one, but it is the same glyph.
      ["0.76SE", "0.7+SE", 0.6]
    );
    expect(means).toEqual(["3.1\u00B1SD", "mean\u00B1SD", "0.7\u00B1SE"]);
    const values = await correct(",", ["P,0.01", "P<0.01"], ["P,0.05", "P < 0.05"]);
    expect(values).toEqual(["P<0.01", "P<0.05"]);
  });

  test("one reading, or readings without a majority, change nothing", async () => {
    expect(await correct("5", ["n54", "n=4"])).toEqual(["n54"]);
    const split = await correct(
      "5",
      ["n54", "n=4"],
      ["a5b", "a=b"],
      ["c5d", "c5d"],
      ["e5f", "e5f"]
    );
    expect(split).toEqual(["n54", "a5b", "c5d", "e5f"]);
  });

  test("a reading must be sure and have the known text on both sides", async () => {
    expect(await correct("5", ["n54", "n=4", 0.8], ["t50", "t=0"])).toEqual(["n54", "t50"]);
    expect(await correct("5", ["n54", "n=9"], ["t50", "t=0"])).toEqual(["n54", "t50"]);
  });

  test("a letter, a digit or a lookalike never replaces a character", async () => {
    expect(await correct("0", ["C0x", "Cox"], ["i0x", "iox"])).toEqual(["C0x", "i0x"]);
    expect(await correct("6", ["a6b", "a8b"], ["c6d", "c8d"])).toEqual(["a6b", "c6d"]);
    expect(await correct("1", ["a1b", "a\u2223b"], ["c1d", "c\u2223d"])).toEqual(["a1b", "c1d"]);
    expect(await correct("0", ["9a0C", "9a\u00B0C"], ["8b0C", "8b\u00B0C"])).toEqual([
      "9a0C",
      "8b0C",
    ]);
  });

  test("gaps are filled, and other words still corrected", async () => {
    const pieces = [known("speci", 0), known("c", 1)];
    const values = [known("P50.06", 3), known("t50", 4)];
    const word: IncompleteWord = {
      before: "speci",
      after: "c",
      missing: 1,
      glyph: null,
      box: at(2),
      pieces,
    };
    const doubtful: DoubtfulCharacter = {
      text: "5",
      examples: [
        { before: "P", after: "0.06", box: at(3) },
        { before: "t", after: "0", box: at(4) },
      ],
      uses: values.map((value) => ({ word: value, index: 1 })),
    };
    const page = new Map([
      [at(2).y, "specific"],
      [at(3).y, "P=0.06"],
      [at(4).y, "t=0"],
    ]);
    const corrected = await correctKnownText(
      [...pieces, ...values],
      { incompleteWords: [word], doubtfulCharacters: [doubtful] },
      async (boxes) => boxes.map((box) => ({ text: page.get(box.y) ?? "", confidence: 0.99, box }))
    );
    expect(corrected.map(({ text }) => text)).toEqual(["P=0.06", "t=0", "specific"]);
  });

  test("every use in one word is replaced, at its own position", async () => {
    const words = [known("a6b6c", 0), known("d6e", 1)];
    const doubtful: DoubtfulCharacter = {
      text: "6",
      examples: [
        { before: "a6b", after: "c", box: at(0) },
        { before: "d", after: "e", box: at(1) },
        { before: "x", after: "y", box: at(2) },
      ],
      uses: [
        { word: words[0], index: 1 },
        { word: words[0], index: 3 },
        { word: words[1], index: 1 },
      ],
    };
    const corrected = await correctKnownText(
      words,
      { doubtfulCharacters: [doubtful] },
      async () => [
        { text: "d\u00D7e", confidence: 1, box: at(1) },
        { text: "x\u00D7y", confidence: 1, box: at(2) },
      ]
    );
    expect(corrected.map(({ text }) => text)).toEqual(["a\u00D7b\u00D7c", "d\u00D7e"]);
  });
});

describe("doubtful characters of a text layer", () => {
  /** Words of [text, font] parts, each word on its own line. */
  const layerOf = (...words: [text: string, font: number][][]) =>
    readTextLayer(
      words.flatMap((parts, row) => {
        const chars = parts.flatMap(([text, font]) => [...text].map((c) => ({ c, font })));
        return chars.map(({ c, font }, i): PdfChar => ({
          code: c.codePointAt(0) ?? 0,
          box: { x: i * 10, y: row * 40, width: 9, height: 12 },
          visible: true,
          angle: 0,
          font,
        }));
      })
    )?.doubtful;

  test("are digits and punctuation of a font with few kinds of characters", () => {
    const found = layerOf(
      [
        ["n", 1],
        ["5", 2],
        ["4", 1],
      ],
      [
        ["P", 1],
        [",", 2],
        ["0.01", 1],
      ]
    );
    expect(found?.map(({ text }) => text)).toEqual(["5", ","]);
    expect(found?.[0]?.examples).toEqual([
      { before: "n", after: "4", box: { x: 0, y: 0, width: 29, height: 12 } },
    ]);
    expect(found?.[0]?.uses).toMatchObject([{ word: { text: "n54" }, index: 1 }]);
  });

  // On one page a gothic "d" was right in the PDF, and OCR read it as a
  // partial-derivative sign both times.
  test("are never letters", () => {
    expect(
      layerOf(
        [
          ["and", 1],
          ["d", 2],
          ["k", 1],
        ],
        [
          ["so", 1],
          ["d", 2],
          ["k", 1],
        ]
      )
    ).toEqual([]);
  });

  test("are not from a font with many kinds, or next to text in doubt", () => {
    expect(
      layerOf([
        ["abcdefghijkl5", 2],
        ["xy", 1],
      ])
    ).toEqual([]);
    expect(
      layerOf([
        ["n", 1],
        ["55", 2],
        ["4", 1],
      ])
    ).toEqual([]);
    expect(
      layerOf([
        ["n", 1],
        ["5", 2],
      ])
    ).toEqual([]);
  });

  test("have at most six examples, and all their uses", () => {
    const words = Array.from({ length: 9 }, (): [string, number][] => [
      ["n", 1],
      ["5", 2],
      ["x", 1],
    ]);
    const found = layerOf(...words);
    expect(found?.map(({ examples, uses }) => [examples.length, uses.length])).toEqual([[6, 9]]);
  });
});
