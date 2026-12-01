// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { labelRepeated } from "./furniture.js";
import { headingLevels } from "./headings.js";
import { blocksToMarkdown } from "./markdown.js";
import type { DocumentBlock, DocumentResult } from "./types.js";

/** One page of a longer document. */
type DocumentPart = DocumentResult & { width: number; height: number };

/**
 * Finish what needs every page: label headers and footers that repeat, give
 * headings one scale of levels, and write the Markdown again.
 */
export function finishPages<T extends DocumentPart>(
  pages: readonly T[],
  includeFurniture: boolean | undefined
): T[] {
  // Positions at the page edge mean nothing on a page that was turned.
  const upright = pages.filter((page) => page.rotation === 0 && page.skew === 0);
  const labelled = labelRepeated(upright);
  const blocksOf = new Map<T, DocumentBlock[]>(upright.map((page, i) => [page, labelled[i]]));

  // Sizes come from the page image, so text-layer and OCR pages compare.
  const levels = headingLevels(
    pages.flatMap((page) =>
      (blocksOf.get(page) ?? page.blocks).filter((block) => block.type === "heading")
    )
  );

  return pages.map((page) => {
    const blocks = (blocksOf.get(page) ?? page.blocks).map((block) =>
      block.type === "heading" ? { ...block, level: levels.get(block) ?? block.level } : block
    );
    return { ...page, blocks, markdown: blocksToMarkdown(blocks, includeFurniture) };
  });
}
