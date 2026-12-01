// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { RecognitionResult } from "../src/core/base-recognition.service.js";
import { knownTextMatches, linesToCheck } from "../src/core/document/known-text.js";
import type { Box } from "../src/interface.js";

const LATIN = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
const line = (index: number): Box => ({ x: 0, y: index * 30, width: 400, height: 24 });
const item = (text: string, index: number, confidence = 0.97): RecognitionResult => ({
  text,
  box: line(index),
  confidence,
});

/** Check known lines against what the recognizer read on the same lines. */
function matches(known: RecognitionResult[], read: RecognitionResult[]): boolean {
  const boxes = known.map((word) => word.box);
  return knownTextMatches(linesToCheck(boxes, known, LATIN), read);
}

describe("checking known text against the page", () => {
  test("accepts text that differs only in case, spaces, punctuation or a misread letter", () => {
    expect(matches([item("Invoice No. 4471", 0)], [item("INVOICE N0 4471", 0)])).toBe(true);
  });

  test("rejects confident readings of something else", () => {
    expect(matches([item("Gur uneobe bssvpr", 0)], [item("The harbor office", 0)])).toBe(false);
  });

  test("one wrong line does not reject a page that otherwise matches", () => {
    const known = ["first line here", "second line here", "third line here"].map((text, i) =>
      item(text, i)
    );
    const read = [item("first line here", 0), item("second line here", 1), item("xxxxxxxxxx", 2)];
    expect(matches(known, read)).toBe(true);
  });

  test("an unsure or missing reading is no evidence", () => {
    const known = [item("The harbor office", 0)];
    expect(matches(known, [item("zzzzzzzzzzzz", 0, 0.8)])).toBe(true);
    expect(matches(known, [])).toBe(true);
  });

  // Read by a recognizer without Cyrillic, as lookalike Latin letters, at 0.96.
  test("keeps Russian text the recognizer can only misread", () => {
    const russian = "СОСТАВ ТЕКСТА";
    expect(matches([item(russian, 0)], [item("COCTAB TEKCTA", 0, 0.96)])).toBe(true);
  });

  test("skips short lines, and spreads the checks from top to bottom", () => {
    const short = [item("page 7", 0)];
    expect(linesToCheck([line(0)], short, LATIN)).toEqual([]);

    const many = Array.from({ length: 40 }, (_, i) => item("a long enough line", i));
    const chosen = linesToCheck(many.map((word) => word.box).reverse(), many, LATIN);
    expect(chosen).toHaveLength(8);
    expect([chosen[0]?.box.y, chosen[7]?.box.y]).toEqual([0, 39 * 30]);
  });
});
