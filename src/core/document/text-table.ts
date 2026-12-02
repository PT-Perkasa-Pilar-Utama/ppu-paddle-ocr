// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { LayoutLabel, LayoutRegion } from "../layout/layout.service.js";
import type { TableCellSlot, TableStructure } from "../table/structure.js";
import { toLines } from "./assemble.js";
import { shareInside, unionBox } from "./geometry.js";
import type { DocumentItem } from "./types.js";

/** Regions whose lines can be rows of a table without lines. A table of contents is "content". */
const ROW_LABELS: ReadonlySet<LayoutLabel> = new Set(["text", "content"]);

/** Text belongs to a region when at least this share of its box is inside. */
const MIN_SHARE = 0.5;

/** A gap wider than this many text heights separates two columns. */
const COLUMN_GAP = 2;
/** At a column the table already has, a gap of this many text heights is enough. */
const GAP_AT_COLUMN = 0.5;
/** Column starts closer than this many text heights are the same column. */
const SAME_COLUMN = 0.6;
/** The tops of two lines of one table are at most this many text heights apart. */
const MAX_LINE_GAP = 2.5;

/** A table has at least this many lines, all but one with text in several columns. */
const MIN_LINES = 4;
/**
 * At least this share of the lines must have text in several columns. A list
 * of references, with keys in one column, had 42%; two tables had 67% and 94%.
 */
const MIN_FULL_SHARE = 0.5;
/** Line gaps are two-sized when the largest is this many times the smallest. */
const TWO_SIZED = 1.5;

/** A line of text, split where it has wide gaps. */
type Line = {
  items: DocumentItem[];
  box: Box;
  height: number;
  /** Groups of items between the wide gaps, from left to right. */
  parts: DocumentItem[][];
};

/**
 * A table found from text. Its region's score, and the structure's, is the
 * share of its lines with text in several columns.
 */
export type TextTable = {
  region: LayoutRegion;
  structure: TableStructure;
  /** The items of its lines. */
  items: readonly DocumentItem[];
};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
}

function right(box: Box): number {
  return box.x + box.width;
}

function bottom(box: Box): number {
  return box.y + box.height;
}

/** Split a line at wide gaps, and at smaller ones where a known column starts. */
function split(items: readonly DocumentItem[], height: number, columns: readonly number[]) {
  const parts: DocumentItem[][] = [];
  for (const item of [...items].sort((a, b) => a.box.x - b.box.x)) {
    const part = parts.at(-1);
    const last = part?.at(-1);
    const gap = last ? item.box.x - right(last.box) : Number.POSITIVE_INFINITY;
    const atColumn = columns.some((x) => Math.abs(x - item.box.x) <= SAME_COLUMN * height);
    const joins = gap <= COLUMN_GAP * height && !(atColumn && gap >= GAP_AT_COLUMN * height);
    if (part && joins) part.push(item);
    else parts.push([item]);
  }
  return parts;
}

/** The lines of the regions that can hold a table, from the top of the page. */
function candidateLines(regions: readonly LayoutRegion[], items: readonly DocumentItem[]): Line[] {
  const lines: Line[] = [];
  for (const region of regions) {
    if (!ROW_LABELS.has(region.label)) continue;
    const held = items.filter((item) => shareInside(item.box, region.box) >= MIN_SHARE);
    for (const line of toLines(held)) {
      const height = median(line.map((item) => item.box.height));
      const box = unionBox(line.map((item) => item.box));
      lines.push({ items: line, box, height, parts: split(line, height, []) });
    }
  }
  return lines.sort((a, b) => a.box.y - b.box.y);
}

/** Column of each part of a line, or null when a part is not at a column or runs into the next one. */
function columnsOf(line: Line, columns: readonly number[]): number[] | null {
  const parts = split(line.items, line.height, columns);
  const found: number[] = [];
  for (const part of parts) {
    const start = part[0].box.x;
    const end = Math.max(...part.map((item) => right(item.box)));
    const column = columns.findIndex((x) => Math.abs(x - start) <= SAME_COLUMN * line.height);
    const crosses = columns.some((x) => x > start + SAME_COLUMN * line.height && x < end);
    if (column < 0 || crosses) return null;
    found.push(column);
  }
  return found;
}

/** A run of lines that share their columns. */
type Run = { lines: { line: Line; columns: number[] }[]; starts: number[] };

/** Group the lines of a run into rows, as [first, last] line indexes. */
function rowsOf({ lines }: Run): [number, number][] {
  const steps = lines.slice(1).map(({ line }, i) => line.box.y - lines[i].line.box.y);
  const smallest = Math.min(...steps);
  const twoSized = steps.length > 0 && Math.max(...steps) >= TWO_SIZED * smallest;
  const rows: [number, number][] = [];
  lines.forEach(({ columns }, i) => {
    const row = rows.at(-1);
    // Rows are apart by the larger steps. With one size of step, a line with
    // an empty first column continues the row above, as a second event of
    // "Week 1" does.
    const joins = twoSized ? steps[i - 1] < TWO_SIZED * smallest : !columns.includes(0);
    if (row && joins) row[1] = i;
    else rows.push([i, i]);
  });
  return rows;
}

/** A grid of cells that do not overlap, over the rows and columns of a run. */
function grid(run: Run): TextTable | null {
  const full = run.lines.filter(({ columns }) => columns.length > 1).length;
  const share = full / run.lines.length;
  if (run.lines.length < MIN_LINES || full < MIN_LINES - 1 || share < MIN_FULL_SHARE) return null;
  const rows = rowsOf(run);
  const boxes = run.lines.map(({ line }) => line.box);
  const all = unionBox(boxes);
  const tops = rows.map(([first]) => boxes[first].y);
  const cells: TableCellSlot[] = [];
  rows.forEach((_, row) => {
    const y = tops[row];
    const rowEnd = tops[row + 1] ?? bottom(all);
    run.starts.forEach((x, column) => {
      const columnEnd = run.starts[column + 1] ?? right(all);
      const box = { x, y, width: columnEnd - x, height: rowEnd - y };
      cells.push({ row, column, rowSpan: 1, columnSpan: 1, header: false, box });
    });
  });
  return {
    region: { label: "table", box: all, score: share },
    structure: { cells, score: share },
    items: run.lines.flatMap(({ line }) => line.items),
  };
}

/**
 * Tables without lines that layout did not find, from the positions of their
 * words. Layout can give each row of such a table a region of its own. A row
 * is a line with wide gaps whose parts start at the same columns as the other
 * rows, and that no line part runs across. Lines beside the table, as in the
 * other column of a page, are skipped.
 *
 * ponytail: rows of several lines are found from line gaps, or from an empty
 * first column. A table with neither, and cells of several lines, gets one row
 * per line. Use the table model on the region if such tables turn up.
 */
export function findTextTables(
  regions: readonly LayoutRegion[],
  items: readonly DocumentItem[]
): TextTable[] {
  const found: TextTable[] = [];
  let run: Run | null = null;
  const finish = (): void => {
    const table = run && grid(run);
    if (table) found.push(table);
    run = null;
  };

  for (const line of candidateLines(regions, items)) {
    if (run) {
      const last = run.lines.at(-1)?.line ?? line;
      const left = run.starts[0] - SAME_COLUMN * line.height;
      const end = right(unionBox(run.lines.map((entry) => entry.line.box)));
      // A line of another column of the page, beside the table.
      if (right(line.box) < left || line.box.x > end) continue;
      const step = line.box.y - last.box.y;
      const near = step <= MAX_LINE_GAP * Math.max(line.height, last.height);
      const columns = near ? columnsOf(line, run.starts) : null;
      if (columns) {
        run.lines.push({ line, columns });
        continue;
      }
      finish();
    }
    if (line.parts.length > 1) {
      run = {
        lines: [{ line, columns: line.parts.map((_, i) => i) }],
        starts: line.parts.map((part) => part[0].box.x),
      };
    }
  }
  finish();
  return found;
}

/**
 * The regions with each table just before the first region that held its
 * words, so that it keeps their place in reading order. A word that is in both
 * goes to the first region, so to the table.
 */
export function withTextTables(
  regions: readonly LayoutRegion[],
  tables: readonly TextTable[]
): LayoutRegion[] {
  const before = new Map<LayoutRegion, LayoutRegion[]>();
  for (const table of tables) {
    const first = regions.find((region) =>
      table.items.some((item) => shareInside(item.box, region.box) >= MIN_SHARE)
    );
    if (first) before.set(first, [...(before.get(first) ?? []), table.region]);
  }
  return regions.flatMap((region) => [...(before.get(region) ?? []), region]);
}
