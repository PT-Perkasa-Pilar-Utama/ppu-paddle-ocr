// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { CoreCanvas } from "../platform.js";
import type { TableCellDetector } from "./cell-detector.js";
import type { TableCellSlot, TableStructure } from "./structure.js";
import type { TableReader } from "./table.service.js";

function middle(box: Box): number {
  return box.y + box.height / 2;
}

/** Group boxes into rows from the top, each from left to right. */
function boxRows(boxes: readonly Box[]): Box[][] {
  const rows: Box[][] = [];
  let previous: Box | undefined;
  for (const box of [...boxes].sort((a, b) => middle(a) - middle(b))) {
    const sameRow =
      previous !== undefined &&
      middle(box) - middle(previous) < Math.min(box.height, previous.height) / 2;
    if (sameRow) rows.at(-1)?.push(box);
    else rows.push([box]);
    previous = box;
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

/** Group cells by their first row, each from left to right. */
function cellRows(cells: readonly TableCellSlot[]): TableCellSlot[][] {
  const rows = new Map<number, TableCellSlot[]>();
  for (const cell of cells) rows.set(cell.row, [...(rows.get(cell.row) ?? []), cell]);
  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, row]) => row.sort((a, b) => a.column - b.column));
}

/**
 * Give each cell of a structure its detected box, or return null when the two
 * do not have the same number of cells in every row. They come from different
 * models, so it is unlikely that both make the same mistake. The structure
 * model's own score does not show a wrong structure: it was 1.00 for one.
 */
export function combineCells(
  structure: TableStructure,
  boxes: readonly Box[]
): TableStructure | null {
  const rows = boxRows(boxes);
  const slots = cellRows(structure.cells);
  const agree =
    slots.length > 0 &&
    slots.length === rows.length &&
    slots.every((row, i) => row.length === rows[i].length);
  if (!agree) return null;
  return {
    ...structure,
    cells: slots.flatMap((row, i) => row.map((cell, j) => ({ ...cell, box: rows[i][j] }))),
  };
}

/**
 * Reads a table with two large models: SLANeXt for its rows and columns, and a
 * detector for its cell boxes, because SLANeXt's own boxes are not accurate.
 * When the two do not agree, the small model reads the table.
 */
export class AccurateTableService implements TableReader {
  public constructor(
    private readonly structure: TableReader,
    private readonly detector: Pick<TableCellDetector, "run">,
    private readonly fallback: TableReader
  ) {}

  public async run(canvas: CoreCanvas, region: Box): Promise<TableStructure> {
    const structure = await this.structure.run(canvas, region);
    const boxes = await this.detector.run(canvas, region);
    return combineCells(structure, boxes) ?? this.fallback.run(canvas, region);
  }
}
