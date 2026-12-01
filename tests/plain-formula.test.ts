// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { fillCells } from "../src/core/document/assemble.js";
import { contradictsKnownText, plainFormula } from "../src/core/document/plain-formula.js";
import type { DocumentItem } from "../src/core/document/types.js";

describe("formulas that are only numbers", () => {
  // The first two are what the model returned for a real table.
  test.each([
    ["4 8 . 9 6 \\, \\pm \\, 2 . 8 4", "48.96 \u00B1 2.84"],
    ["- 0 . 1 6 4 \\pm 0 . 1 0 5", "-0.164 \u00B1 0.105"],
    ["P < 0 . 0 0 1", "P < 0.001"],
    ["P \\leq 0 . 0 5", "P \u2264 0.05"],
    ["1 2 , 4 5 0 . 0 0", "12,450.00"],
    ["( 2 5 . 6 \\% )", "(25.6%)"],
    // Two numbers must not become one.
    ["1 2 \\quad 3 4", "12 34"],
    ["1 2 ~ 3 4", "12 34"],
    ["1 2 \\; 3 4", "12 34"],
    ["1 2 \\  3 4", "12 34"],
  ])("%p becomes text", (latex, plain) => {
    expect(plainFormula(latex)).toBe(plain);
  });

  test.each([
    "1 0 ^ { 3 }",
    "\\frac { 1 } { 2 }",
    "F _ { 1 , 1 2 3 } = 6 7 3 3 . 7 2",
    "x 2",
    "2 x",
    "a b = 3",
    "n - 1",
    "\\sqrt { 2 }",
    "\\alpha = 0 . 0 5",
    "x",
    "",
  ])("%p stays a formula", (latex) => {
    expect(plainFormula(latex)).toBeNull();
  });
});

describe("a formula and the known text in its place", () => {
  // The model read this minus sign as a 1. The PDF also has a 6 for the plus-minus sign.
  const misread = "1 0 . 0 0 8 \\, \\pm \\, 0 . 0 0 2";

  test("a number the known text does not have is a contradiction", () => {
    expect(contradictsKnownText(misread, ["0.008", "6", "0.002"])).toBe(true);
    expect(contradictsKnownText(misread, ["-0.008", "6", "0.002"])).toBe(true);
  });

  test("the same numbers are not, whatever the signs and symbols", () => {
    const formula = "- 0 . 0 0 8 \\, \\pm \\, 0 . 0 0 2";
    expect(contradictsKnownText(formula, ["0.008", "6", "0.002"])).toBe(false);
    expect(contradictsKnownText("P < 0 . 0 0 1", ["P", ",", "0.001"])).toBe(false);
  });

  test("without known text, or for other formulas, there is nothing to compare", () => {
    expect(contradictsKnownText(misread, [])).toBe(false);
    expect(contradictsKnownText("x ^ { 2 }", ["y3"])).toBe(false);
  });
});

test("a table cell shows numbers as text and marks other formulas", () => {
  const box = { x: 0, y: 0, width: 200, height: 40 };
  const slot = { row: 0, column: 0, rowSpan: 1, columnSpan: 1, header: false, box };
  const piece = (text: string, x: number, kind: DocumentItem["kind"]): DocumentItem => ({
    text,
    confidence: 1,
    kind,
    box: { x, y: 10, width: 40, height: 20 },
  });
  const cell = (...pieces: DocumentItem[]): string | undefined =>
    fillCells([slot], pieces)[0]?.text;

  expect(cell(piece("4 8 . 9 6 \\pm 2 . 8 4", 5, "formula"))).toBe("48.96 \u00B1 2.84");
  expect(cell(piece("area", 5, "text"), piece("m ^ { 2 }", 60, "formula"))).toBe(
    "area $m ^ { 2 }$"
  );
});
