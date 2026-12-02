// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { assembleBlocks } from "../src/core/document/assemble.js";
import { findTextTables, withTextTables } from "../src/core/document/text-table.js";
import type { DocumentItem, TableBlock } from "../src/core/document/types.js";
import type { LayoutLabel, LayoutRegion } from "../src/core/layout/layout.service.js";
import type { TableStructure } from "../src/core/table/structure.js";

/** Words of one line, each at its own x, 10 pixels a letter and 20 high. */
const line = (y: number, ...words: [string, number][]): DocumentItem[] =>
  words.map(([text, x]) => ({
    text,
    confidence: 1,
    kind: "text",
    box: { x, y, width: text.length * 10, height: 20 },
  }));

const region = (label: LayoutLabel, items: readonly DocumentItem[]): LayoutRegion => {
  const x = Math.min(...items.map((item) => item.box.x)) - 2;
  const y = Math.min(...items.map((item) => item.box.y)) - 2;
  const right = Math.max(...items.map((item) => item.box.x + item.box.width)) + 2;
  const bottom = Math.max(...items.map((item) => item.box.y + item.box.height)) + 2;
  return { label, box: { x, y, width: right - x, height: bottom - y }, score: 0.9 };
};

/** Each line in a text region of its own, as layout gave one table. */
const ownRegions = (lines: DocumentItem[][]): LayoutRegion[] =>
  lines.map((items) => region("text", items));

function cells(regions: LayoutRegion[], items: DocumentItem[]): string[][] {
  const [table, ...others] = findTextTables(regions, items);
  expect(others).toEqual([]);
  if (!table) return [];
  const tables = new Map<LayoutRegion, TableStructure>([[table.region, table.structure]]);
  const blocks = assembleBlocks(withTextTables(regions, [table]), items, {
    tables,
    formulas: new Map(),
  });
  const block = blocks.find((b): b is TableBlock => b.type === "table");
  const rows: string[][] = [];
  for (const cell of block?.cells ?? []) (rows[cell.row] ??= [])[cell.column] = cell.text;
  return rows;
}

// From a course calendar: layout gave every row a region of its own.
const calendar = [
  line(0, ["Week", 0], ["1", 50], ["Classes", 200], ["begin", 280]),
  line(30, ["Meet", 200], ["with", 250], ["advisor", 300]),
  line(60, ["Week", 0], ["2", 50], ["Meet", 200], ["with", 250], ["advisor", 300]),
  line(90, ["Week", 0], ["3", 50], ["Report", 200]),
  line(120, ["Week", 0], ["4", 50], ["Final", 200], ["report", 260]),
];

describe("tables without lines", () => {
  test("a line with an empty first column continues the row above", () => {
    expect(cells(ownRegions(calendar), calendar.flat())).toEqual([
      ["Week 1", "Classes begin\nMeet with advisor"],
      ["Week 2", "Meet with advisor"],
      ["Week 3", "Report"],
      ["Week 4", "Final report"],
    ]);
  });

  test("larger gaps between lines separate rows of several lines", () => {
    const rows = [
      line(0, ["Kidney", 0], ["injury,", 70], ["30", 300]),
      line(22, ["acute", 0], ["therapy", 60]),
      line(60, ["Bone", 0], ["disease", 50], ["12", 300]),
      line(100, ["Heart", 0], ["disease,", 60]),
      line(122, ["and", 0], ["diabetes", 40], ["20", 300]),
      line(160, ["Dialysis", 0], ["8", 300]),
    ];
    expect(cells([region("content", rows.flat())], rows.flat())).toEqual([
      ["Kidney injury,\nacute therapy", "30"],
      ["Bone disease", "12"],
      ["Heart disease,\nand diabetes", "20"],
      ["Dialysis", "8"],
    ]);
  });

  test("a paragraph that runs across the columns is not a row", () => {
    const after = line(
      150,
      ["The", 0],
      ["questions", 40],
      ["are", 140],
      ["spread", 180],
      ["out", 250]
    );
    const items = [...calendar.flat(), ...after];
    const found = cells([...ownRegions(calendar), region("text", after)], items);
    expect(found).toHaveLength(4);
  });

  test("text in another column of the page does not end the table", () => {
    // Prose at x 700, on the same lines as the table at x 0 to 400.
    const prose = [0, 30, 60, 90, 120].map((y) =>
      line(y, ["prose", 700], ["goes", 760], ["on", 810])
    );
    const items = [...calendar.flat(), ...prose.flat()];
    const found = cells([...ownRegions(calendar), region("text", prose.flat())], items);
    expect(found.map((row) => row[0])).toEqual(["Week 1", "Week 2", "Week 3", "Week 4"]);
  });

  test("references and lines that are mostly in one column are not tables", () => {
    const references = [
      line(0, ["[SSB09]", 0], ["Georg", 100], ["Schmidt", 160]),
      line(30, ["decoding", 100], ["of", 190]),
      line(60, ["[SSB10]", 0], ["Georg", 100], ["Schmidt", 160]),
      line(90, ["beyond", 100], ["half", 170]),
      line(120, ["[Sti09]", 0], ["Henning", 100]),
      line(150, ["codes", 100], ["Springer", 160]),
      line(180, ["[Sud97]", 0], ["Madhu", 100]),
      line(210, ["Theory", 100]),
    ];
    const items = references.flat();
    expect(findTextTables([region("reference_content", items)], items)).toEqual([]);
    expect(findTextTables([region("text", items)], items)).toEqual([]);
  });

  test("a table keeps the place of the first region it covers, and no word is lost", () => {
    const title = line(-60, ["Course", 0], ["calendar", 70]);
    const regions = [region("paragraph_title", title), ...ownRegions(calendar)];
    const items = [...title, ...calendar.flat()];
    const [table] = findTextTables(regions, items);
    expect(table).toBeDefined();
    if (!table) return;
    const tables = new Map<LayoutRegion, TableStructure>([[table.region, table.structure]]);
    const blocks = assembleBlocks(withTextTables(regions, [table]), items, {
      tables,
      formulas: new Map(),
    });
    expect(blocks.map((block) => block.type)).toEqual(["heading", "table"]);
    const words = (texts: string[]) => texts.join(" ").split(/\s+/).sort();
    const inBlocks = blocks.flatMap((block) =>
      block.type === "table" ? block.cells.map((cell) => cell.text) : [block.text]
    );
    expect(words(inBlocks)).toEqual(words(items.map((item) => item.text)));
  });
});
