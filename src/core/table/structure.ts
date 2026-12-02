// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { FloatOutput } from "../document/image-tensor.js";

const spans = (name: "colspan" | "rowspan"): string[] =>
  Array.from({ length: 19 }, (_, i) => ` ${name}="${i + 2}"`);

const START = 0;

/**
 * SLANet's output classes. PaddleX builds this list from the model's
 * `character_dict`: `<td>` is removed, `<td></td>` is appended, and the start
 * and end markers go around it.
 */
const TOKENS: readonly string[] = [
  "sos",
  "<thead>",
  "</thead>",
  "<tbody>",
  "</tbody>",
  "<tr>",
  "</tr>",
  "<td",
  ">",
  "</td>",
  ...spans("colspan"),
  ...spans("rowspan"),
  "<td></td>",
  "eos",
];
const END = TOKENS.length - 1;

const SPAN_TOKEN = /^ (colspan|rowspan)="(\d+)"$/;

/** One cell of a table: where it sits in the grid and on the page. */
export type TableCellSlot = {
  /** First row of the cell, from 0. */
  row: number;
  /** First column of the cell, from 0. */
  column: number;
  rowSpan: number;
  columnSpan: number;
  /** True when the cell is in the table's header. */
  header: boolean;
  box: Box;
};

/** The structure the model read, before any text is placed in it. */
export type TableStructure = {
  cells: TableCellSlot[];
  /**
   * Mean score of the structure tokens (0-1). For a table found from the
   * positions of its words, the share of its lines with text in several columns.
   */
  score: number;
};

type CellToken = Omit<TableCellSlot, "column">;

/** Give each cell its column, skipping slots a row span from above still covers. */
function placeCells(tokens: readonly CellToken[]): TableCellSlot[] {
  const taken = new Set<string>();
  return tokens.map((cell) => {
    let column = 0;
    while (taken.has(`${cell.row}:${column}`)) column++;
    for (let r = 0; r < cell.rowSpan; r++) {
      for (let c = 0; c < cell.columnSpan; c++) taken.add(`${cell.row + r}:${column + c}`);
    }
    return { ...cell, column };
  });
}

/**
 * Decode SLANet's two outputs: an 8-number corner polygon and the class
 * scores, one of each per output step.
 *
 * @param longSide - Longest side of the table image, in pixels. The model
 *   sees that side scaled to its input size, so it is the unit of the corners.
 */
export function decodeTableStructure(
  corners: FloatOutput,
  scores: FloatOutput,
  longSide: number
): TableStructure {
  const [, steps = 0, classes = 0] = scores.dims;
  if (classes !== TOKENS.length || corners.dims[1] !== steps || corners.dims[2] !== 8) {
    throw new Error(
      `Table model returned [${corners.dims}] and [${scores.dims}], expected [1, steps, 8] and [1, steps, ${TOKENS.length}].`
    );
  }

  const cells: CellToken[] = [];
  let open: CellToken | null = null;
  let row = -1;
  let header = false;
  let total = 0;
  let count = 0;

  for (let step = 0; step < steps; step++) {
    const at = step * classes;
    let best = 0;
    for (let i = 1; i < classes; i++) {
      if (scores.data[at + i] > scores.data[at + best]) best = i;
    }
    if (step > 0 && best === END) break;
    if (best === START || best === END) continue;
    total += scores.data[at + best];
    count++;

    const token = TOKENS[best];
    if (token === "<thead>") header = true;
    else if (token === "</thead>") header = false;
    else if (token === "<tr>") row++;
    else if (token === "<td></td>" || token === "<td") {
      const polygon = corners.data.subarray(step * 8, step * 8 + 8);
      const cell: CellToken = {
        // A cell before any row token still belongs to the first row.
        row: Math.max(0, row),
        rowSpan: 1,
        columnSpan: 1,
        header,
        box: polygonBox(polygon, longSide),
      };
      cells.push(cell);
      open = token === "<td" ? cell : null;
    } else {
      const span = open && SPAN_TOKEN.exec(token);
      if (open && span) open[span[1] === "colspan" ? "columnSpan" : "rowSpan"] = Number(span[2]);
    }
  }

  return { cells: placeCells(cells), score: count > 0 ? total / count : 0 };
}

function polygonBox(polygon: Float32Array, scale: number): Box {
  const xs = [polygon[0], polygon[2], polygon[4], polygon[6]];
  const ys = [polygon[1], polygon[3], polygon[5], polygon[7]];
  const x = Math.min(...xs) * scale;
  const y = Math.min(...ys) * scale;
  return { x, y, width: Math.max(...xs) * scale - x, height: Math.max(...ys) * scale - y };
}
