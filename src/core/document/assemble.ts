// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { LayoutRegion } from "../layout/layout.service.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import { lineDirections } from "../detection/box-geometry.js";
import { groupResultsByLine } from "../recognition/line-grouping.js";
import type { TableCellSlot, TableStructure } from "../table/structure.js";
import { codeText } from "./code.js";
import { intersectionOverUnion, shareInside, unionBox } from "./geometry.js";
import { withHeadingLevels } from "./headings.js";
import { tableHtml } from "./markdown.js";
import { toPhrases } from "./phrases.js";
import { plainFormula } from "./plain-formula.js";
import { orderLine } from "./rtl.js";
import type { DocumentBlock, DocumentItem, TableCell } from "./types.js";

/** Text belongs to a region when at least this share of its box is inside. */
const MIN_SHARE = 0.5;

/** What the table and formula stages read for a region; regions they skipped are absent. */
export type RegionReadings = {
  tables: ReadonlyMap<LayoutRegion, TableStructure>;
  formulas: ReadonlyMap<LayoutRegion, RecognitionResult>;
};

function byPosition(a: { box: Box }, b: { box: Box }): number {
  return a.box.y - b.box.y || a.box.x - b.box.x;
}

const NO_ITEMS: ReadonlySet<DocumentItem> = new Set();

/**
 * Group items into lines, each in reading order. The grouping expects them
 * from the top. Each vertical line is a line of its own, and those come after
 * the others, from the right, as vertical Japanese and Chinese are read.
 */
export function toLines(
  items: readonly DocumentItem[],
  vertical: ReadonlySet<DocumentItem> = NO_ITEMS
): DocumentItem[][] {
  const across = items.filter((item) => !vertical.has(item));
  const byResult = new Map<RecognitionResult, DocumentItem>(across.map((item) => [item, item]));
  const lines = groupResultsByLine([...across].sort(byPosition)).lines.map((line) =>
    orderLine(line.flatMap((result) => byResult.get(result) ?? []))
  );
  const columns = items
    .filter((item) => vertical.has(item))
    .sort((a, b) => right(b.box) - right(a.box));
  return [...lines, ...columns.map((column) => [column])];
}

function right(box: Box): number {
  return box.x + box.width;
}

/** The items that are vertical lines of a vertical page. */
function verticalItems(items: readonly DocumentItem[]): ReadonlySet<DocumentItem> {
  const directions = lineDirections(items.map((item) => item.box));
  return new Set(items.filter((_, i) => directions[i] === "vertical"));
}

/** Lines as plain text, with formulas as bare LaTeX. */
function linesText(lines: readonly DocumentItem[][]): string {
  return lines.map((line) => line.map((item) => item.text).join(" ")).join("\n");
}

function centreDistance(a: Box, b: Box): number {
  return Math.hypot(
    a.x + a.width / 2 - (b.x + b.width / 2),
    a.y + a.height / 2 - (b.y + b.height / 2)
  );
}

/** Text of a cell, with numbers as plain text and any other formula between $ signs. */
function cellText(items: readonly DocumentItem[]): string {
  const shown = items.map((item) =>
    item.kind === "formula" ? { ...item, text: plainFormula(item.text) ?? `$${item.text}$` } : item
  );
  return linesText(toLines(shown));
}

/**
 * Put each phrase in the cell with the highest intersection over union, as
 * PaddleX does, or else in the nearest cell. The share of a phrase inside a
 * cell would favour a cell whose box is too large.
 */
export function fillCells(
  slots: readonly TableCellSlot[],
  items: readonly DocumentItem[]
): TableCell[] {
  const contents = new Map<TableCellSlot, DocumentItem[]>(slots.map((slot) => [slot, []]));
  for (const phrase of toPhrases(items)) {
    let best: TableCellSlot | undefined;
    let bestOverlap = 0;
    for (const slot of slots) {
      const overlap = intersectionOverUnion(phrase.box, slot.box);
      if (overlap > bestOverlap) [best, bestOverlap] = [slot, overlap];
    }
    if (!best) {
      let nearest = Number.POSITIVE_INFINITY;
      for (const slot of slots) {
        const distance = centreDistance(phrase.box, slot.box);
        if (distance < nearest) [best, nearest] = [slot, distance];
      }
    }
    if (best) contents.get(best)?.push(...phrase.items);
  }
  return slots.map((slot) => ({ ...slot, text: cellText(contents.get(slot) ?? []) }));
}

/** Each region's items, and the items no region holds. */
type AssignedItems = { held: Map<LayoutRegion, DocumentItem[]>; loose: DocumentItem[] };

function assignItems(
  regions: readonly LayoutRegion[],
  items: readonly DocumentItem[]
): AssignedItems {
  const held = new Map<LayoutRegion, DocumentItem[]>(regions.map((region) => [region, []]));
  const loose: DocumentItem[] = [];
  for (const item of items) {
    let best: LayoutRegion | undefined;
    let bestShare = 0;
    for (const region of regions) {
      const share = shareInside(item.box, region.box);
      if (share > bestShare) [best, bestShare] = [region, share];
    }
    if (best && bestShare >= MIN_SHARE) held.get(best)?.push(item);
    else loose.push(item);
  }
  return { held, loose };
}

function buildBlock(
  region: LayoutRegion,
  items: readonly DocumentItem[],
  readings: RegionReadings,
  vertical: ReadonlySet<DocumentItem>
): DocumentBlock | null {
  const { label, box } = region;
  const formula = readings.formulas.get(region);
  if (formula && formula.text !== "") {
    const { text, confidence } = formula;
    return { type: "formula", label, box, text, latex: text, confidence };
  }

  const lines = toLines(items, vertical);
  const text = linesText(lines);
  const table = readings.tables.get(region);
  if (table && table.cells.length > 0) {
    const cells = fillCells(table.cells, items);
    return {
      type: "table",
      label,
      box,
      text,
      cells,
      html: tableHtml(cells),
      confidence: table.score,
    };
  }
  if (label === "image" || label === "chart" || label === "seal") {
    return { type: "figure", label, box, text, lines };
  }
  if (lines.length === 0) return null;
  if (label === "doc_title" || label === "paragraph_title") {
    // Not the text boxes: they made a title 1.48 times as tall as the other
    // headings look only 1.16 times as tall. The region made it 1.43 times.
    const textHeight = box.height / lines.length;
    // Levels need the page's other headings, so assembleBlocks() sets them.
    const level = label === "doc_title" ? 1 : 2;
    return { type: "heading", label, box, text, level, textHeight, lines };
  }
  // A formula does not render inside a code block.
  if (label === "algorithm" && items.every((item) => item.kind === "text")) {
    return { type: "code", label, box, text, code: codeText(lines), lines };
  }
  return { type: "text", label, box, text, lines };
}

/** True when the two boxes share some horizontal extent, so one is above the other. */
function sameColumn(a: Box, b: Box): boolean {
  return Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x);
}

/**
 * Where text outside every region belongs: after the last block above it in
 * its column, else before the first block of its column, else at the end.
 */
function looseIndex(line: Box, blocks: readonly DocumentBlock[]): number {
  const middle = line.y + line.height / 2;
  const above = blocks.findLastIndex(
    ({ box }) => sameColumn(box, line) && box.y + box.height / 2 <= middle
  );
  if (above >= 0) return above + 1;
  const column = blocks.findIndex(({ box }) => sameColumn(box, line));
  return column >= 0 ? column : blocks.length;
}

/** Where a vertical line outside every region belongs: before the first block to its left. */
function looseColumnIndex(line: Box, blocks: readonly DocumentBlock[]): number {
  const left = blocks.findIndex(
    ({ box }) =>
      right(box) <= line.x &&
      Math.min(box.y + box.height, line.y + line.height) > Math.max(box.y, line.y)
  );
  return left >= 0 ? left : blocks.length;
}

/**
 * Build the page's blocks in reading order.
 *
 * No recognized text is dropped: text outside every region becomes
 * "unassigned" blocks, placed by position.
 */
export function assembleBlocks(
  regions: readonly LayoutRegion[],
  items: readonly DocumentItem[],
  readings: RegionReadings
): DocumentBlock[] {
  // Inline formulas are items of the text around them, not blocks.
  const containers = regions.filter((region) => region.label !== "inline_formula");
  const { held, loose } = assignItems(containers, items);
  const vertical = verticalItems(items);
  const blocks = containers.flatMap(
    (region) => buildBlock(region, held.get(region) ?? [], readings, vertical) ?? []
  );

  const looseAt = new Map<number, DocumentItem[]>();
  for (const line of toLines(loose, vertical)) {
    const box = unionBox(line.map((item) => item.box));
    const index = vertical.has(line[0]) ? looseColumnIndex(box, blocks) : looseIndex(box, blocks);
    looseAt.set(index, [...(looseAt.get(index) ?? []), ...line]);
  }

  const ordered: DocumentBlock[] = [];
  for (let index = 0; index <= blocks.length; index++) {
    const extra = looseAt.get(index);
    if (extra) {
      const lines = toLines(extra, vertical);
      const box = unionBox(extra.map((item) => item.box));
      ordered.push({ type: "text", label: "unassigned", box, text: linesText(lines), lines });
    }
    const block = blocks[index];
    if (block) ordered.push(block);
  }
  return withHeadingLevels(ordered);
}

/** Copy of a block with every box in it moved by `move`. */
export function moveBlock(block: DocumentBlock, move: (box: Box) => Box): DocumentBlock {
  const box = move(block.box);
  switch (block.type) {
    case "text":
    case "heading":
    case "code":
    case "figure":
      return {
        ...block,
        box,
        lines: block.lines.map((line) => line.map((item) => ({ ...item, box: move(item.box) }))),
      };
    case "table":
      return {
        ...block,
        box,
        cells: block.cells.map((cell) => ({ ...cell, box: move(cell.box) })),
      };
    case "formula":
      return { ...block, box };
  }
}
