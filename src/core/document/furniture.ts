// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { DocumentBlock } from "./types.js";

type Size = { width: number; height: number };

/** A page number: "7", "- 7 -", "Page 7", "7 / 12", "Page 7 of 12". */
const PAGE_NUMBER =
  /^[^\p{L}\p{N}]*(?:page\s*)?\d{1,4}(?:\s*(?:\/|of)\s*\d{1,4})?[^\p{L}\p{N}]*$/iu;

/** A page number lies in this share of the page, at its top or bottom. */
const NUMBER_BAND = 0.08;
/** A page number is at least this many times its own height from other blocks. */
const NUMBER_GAP = 1;

/** A repeated header or footer lies in this share of the page, at its top or bottom. */
const REPEAT_BAND = 0.12;
/** A header or footer repeats on at least this many pages, and on half of them. */
const MIN_REPEATS = 3;
const MAX_REPEAT_LINES = 2;

const DIGITS = /\d+/g;
const SPACES = /\s+/g;

function edgeOf(box: Box, height: number, band: number): "header" | "footer" | null {
  if (box.y + box.height <= height * band) return "header";
  return box.y >= height * (1 - band) ? "footer" : null;
}

function verticalGap(a: Box, b: Box): number {
  return Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height));
}

/**
 * Label page numbers the layout model missed. The boxes must be those of the
 * upright page.
 */
export function labelPageNumbers(blocks: readonly DocumentBlock[], page: Size): DocumentBlock[] {
  return blocks.map((block) => {
    const missed = block.label === "unassigned" || block.label === "text";
    if (block.type !== "text" || !missed || !PAGE_NUMBER.test(block.text)) return block;
    const { box } = block;
    const alone = blocks.every(
      (other) => other === block || verticalGap(box, other.box) >= box.height * NUMBER_GAP
    );
    return alone && edgeOf(box, page.height, NUMBER_BAND)
      ? { ...block, label: "number" as const }
      : block;
  });
}

/** Blocks of an upright page, with its size. */
export type PageBlocks = Size & { blocks: DocumentBlock[] };

/** What a block must share with blocks of other pages to count as repeated. */
function repeatKey(block: DocumentBlock, height: number): string | null {
  if (block.type !== "text" && block.type !== "heading") return null;
  const edge = edgeOf(block.box, height, REPEAT_BAND);
  if (!edge || block.lines.length > MAX_REPEAT_LINES) return null;
  // Page numbers and dates change from page to page.
  const text = block.text.toLowerCase().replace(DIGITS, "#").replace(SPACES, " ").trim();
  return text === "" ? null : `${edge}:${text}`;
}

/**
 * Label headers and footers that repeat from page to page.
 *
 * The first copy of a repeated heading keeps its label: it can be the title
 * of the document, such as "Invoice" at the top of each page.
 */
export function labelRepeated(pages: readonly PageBlocks[]): DocumentBlock[][] {
  const counts = new Map<string, number>();
  for (const { blocks, height } of pages) {
    const keys = new Set(blocks.flatMap((block) => repeatKey(block, height) ?? []));
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const enough = Math.max(MIN_REPEATS, Math.ceil(pages.length / 2));
  const keptHeadings = new Set<string>();
  return pages.map(({ blocks, height }) =>
    blocks.map((block) => {
      const key = repeatKey(block, height);
      if (key === null || (counts.get(key) ?? 0) < enough) return block;
      if (block.type === "heading" && !keptHeadings.has(key)) {
        keptHeadings.add(key);
        return block;
      }
      if (block.type !== "text" && block.type !== "heading") return block;
      const { box, text, lines } = block;
      const label = edgeOf(box, height, REPEAT_BAND) ?? "header";
      return { type: "text" as const, label, box, text, lines };
    })
  );
}
