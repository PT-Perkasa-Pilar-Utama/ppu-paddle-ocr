// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { AccurateTableService, combineCells } from "../src/core/table/accurate-table.service.js";
import { decodeCellBoxes, TableCellDetector } from "../src/core/table/cell-detector.js";
import type { TableCellSlot, TableStructure } from "../src/core/table/structure.js";
import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../src/interface.js";
import { ACCURATE_TABLE_MODEL, DOCUMENT_MODEL_URLS } from "../src/model-catalogue.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const box = (x: number, y: number, width = 40, height = 20): Box => ({ x, y, width, height });
const slot = (row: number, column: number, columnSpan = 1): TableCellSlot => ({
  row,
  column,
  rowSpan: 1,
  columnSpan,
  header: row === 0,
  // As wrong as SLANeXt's own boxes can be.
  box: box(0, 500),
});

/** A heading over two columns, then two cells. */
const structure: TableStructure = { cells: [slot(0, 0, 2), slot(1, 0), slot(1, 1)], score: 1 };

describe("combining a structure with detected cells", () => {
  test("gives each cell its box, in any order the boxes come in", () => {
    const combined = combineCells(structure, [box(50, 33), box(0, 0, 90), box(0, 30)]);
    expect(combined?.cells.map((cell) => cell.box)).toEqual([
      box(0, 0, 90),
      box(0, 30),
      box(50, 33),
    ]);
    expect(combined?.cells.map((cell) => cell.columnSpan)).toEqual([2, 1, 1]);
  });

  test.each([
    ["a missing cell", [box(0, 0, 90), box(0, 30)]],
    ["an extra row", [box(0, 0, 90), box(0, 30), box(50, 30), box(0, 60)]],
    ["the same total in other rows", [box(0, 0), box(50, 0), box(0, 30)]],
    ["no boxes", []],
  ])("does not trust %s", (_name, boxes) => {
    expect(combineCells(structure, boxes)).toBeNull();
  });

  test("an empty structure is not an agreement", () => {
    expect(combineCells({ cells: [], score: 0 }, [])).toBeNull();
  });
});

describe("reading a table with the larger models", () => {
  const canvas = new NodePlatformProvider().createCanvas(10, 10);
  const small: TableStructure = { cells: [slot(0, 0)], score: 0.5 };
  const read = (boxes: Box[]): Promise<TableStructure> =>
    new AccurateTableService(
      { run: async () => structure },
      { run: async () => boxes },
      { run: async () => small }
    ).run(canvas, box(0, 0));

  test("uses them when they agree, and the small model when they do not", async () => {
    const agreed = await read([box(0, 0, 90), box(0, 30), box(50, 30)]);
    expect(agreed.cells).toHaveLength(3);
    expect(await read([box(0, 0, 90)])).toBe(small);
  });
});

describe("table cell detection", () => {
  const row = (score: number, x1: number, y1: number, x2: number, y2: number): number[] => [
    0,
    score,
    x1,
    y1,
    x2,
    y2,
  ];

  test("drops unsure boxes, and the less sure of two that overlap", () => {
    const rows = [
      row(0.5, 2, 0, 42, 20),
      row(0.9, 0, 0, 40, 20),
      row(0.2, 100, 0, 140, 20),
      row(0.4, 50, 0, 90, 20),
    ];
    const data = Float32Array.from(rows.flat());
    expect(decodeCellBoxes({ data, dims: [4, 6] })).toEqual([box(0, 0), box(50, 0)]);
  });

  test("rejects another kind of model", () => {
    expect(() => decodeCellBoxes({ data: new Float32Array(7), dims: [1, 7] })).toThrow(
      "expected [cells, 6]"
    );
  });
});

test("cells are found in the region and placed on the page", async () => {
  const platform = new NodePlatformProvider();
  const seen: number[] = [];
  // Stands in for the 129 MB model: one sure cell, in pixels of the region.
  const session = {
    outputNames: ["rows"],
    run: async (feeds: Record<string, { data: Float32Array }>) => {
      seen.push(...feeds.scale_factor.data);
      const rows = Float32Array.of(0, 0.9, 10, 10, 60, 40);
      return { rows: new platform.ort.Tensor("float32", rows, [1, 6]) };
    },
  } as unknown as InferenceSession;

  const region = { x: 100, y: 50, width: 200, height: 100 };
  const cells = await new TableCellDetector(platform, session).run(
    platform.createCanvas(400, 300),
    region
  );
  expect(cells).toEqual([{ x: 110, y: 60, width: 50, height: 30 }]);
  // The model maps its boxes back to the region with this: height scale first.
  // A float32 tensor holds them, so 6.4 is 6.4000001.
  expect(seen.map((value) => Math.round(value * 1000) / 1000)).toEqual([6.4, 3.2]);
});

test("the default downloads do not include the larger table models", () => {
  for (const url of Object.values(ACCURATE_TABLE_MODEL)) {
    expect(DOCUMENT_MODEL_URLS).not.toContain(url);
  }
});
