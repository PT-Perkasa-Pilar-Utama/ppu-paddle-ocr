// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { expect, test } from "bun:test";

import { fillCells } from "../src/core/document/assemble.js";
import { toPhrases } from "../src/core/document/phrases.js";
import type { DocumentItem } from "../src/core/document/types.js";
import type { TableCellSlot } from "../src/core/table/structure.js";

const word = (text: string, x: number, y: number, width: number, height = 20): DocumentItem => ({
  text,
  confidence: 1,
  kind: "text",
  box: { x, y, width, height },
});

const slot = (row: number, y: number, height: number, x = 0, width = 120): TableCellSlot => ({
  row,
  column: 0,
  rowSpan: 1,
  columnSpan: 1,
  header: row === 0,
  box: { x, y, width, height },
});

// The numbers are from a real table, where the header's box reached into the next row.
test("a value goes to its own cell, not to a larger one above it", () => {
  const cells = fillCells(
    [slot(0, 3, 68, 300, 160), slot(1, 57, 43, 318, 142)],
    [word("Due", 311, 0, 55, 46), word("Date", 383, 0, 75, 46), word("2/16", 362, 40, 60, 45)]
  );
  expect(cells.map((cell) => cell.text)).toEqual(["Due Date", "2/16"]);
});

test("the words of a phrase stay in one cell", () => {
  const left = { ...slot(0, 0, 20, 0, 100), header: false };
  const right = { ...slot(0, 0, 20, 100, 100), column: 1, header: false };
  // "end" alone is nearer to the right-hand cell.
  const cells = fillCells(
    [left, right],
    [word("long", 10, 0, 40), word("text", 54, 0, 40), word("end", 98, 0, 20)]
  );
  expect(cells.map((cell) => cell.text)).toEqual(["long text end", ""]);
});

test("words in two columns or on two lines are separate phrases", () => {
  const texts = (...items: DocumentItem[]): string[][] =>
    toPhrases(items).map((phrase) => phrase.items.map((item) => item.text));

  expect(texts(word("b", 24, 0, 20), word("a", 0, 0, 20))).toEqual([["a", "b"]]);
  expect(texts(word("a", 0, 0, 20), word("b", 30, 0, 20))).toEqual([["a"], ["b"]]);
  expect(texts(word("a", 0, 0, 20), word("b", 22, 15, 20))).toEqual([["a"], ["b"]]);
});
