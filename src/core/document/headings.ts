// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { DocumentBlock, HeadingBlock, HeadingLevel } from "./types.js";

/**
 * A section number such as "2" or "2.1", then the heading. OCR can drop the
 * space ("2Method"), but "3D model" is not section 3.
 */
const SECTION_NUMBER = /^(\d{1,2}(?:\.\d{1,2}){0,4})[.)]?(?:\s+\p{L}|\p{Lu}\p{Ll})/u;

/** Headings whose text heights differ by less than this ratio look the same size. */
const SAME_SIZE = 1.15;

/** The page's first heading is its title when it is this much taller than every other. */
const TITLE_SIZE = 1.25;

const LEVELS: readonly HeadingLevel[] = [1, 2, 3, 4, 5, 6];

function toLevel(level: number): HeadingLevel {
  return LEVELS[Math.min(level, LEVELS.length) - 1];
}

function numberedLevel(heading: HeadingBlock): HeadingLevel | null {
  const number = SECTION_NUMBER.exec(heading.text)?.[1];
  return number === undefined ? null : toLevel(number.split(".").length + 1);
}

function findTitle(headings: readonly HeadingBlock[]): HeadingBlock | null {
  if (headings.some((heading) => heading.label === "doc_title")) return null;
  const [first, ...others] = headings;
  if (!first || others.length === 0 || numberedLevel(first) !== null) return null;
  const tallest = Math.max(...others.map((heading) => heading.textHeight));
  return first.textHeight >= tallest * TITLE_SIZE ? first : null;
}

/**
 * Give every heading its level. Pass the headings of one page, or of every
 * page of a document rendered at one resolution, so that sizes compare.
 *
 * The document title is level 1. A section number decides the level of its
 * heading. Any other heading takes the level of a numbered one of its size, or
 * else its rank by size.
 */
export function headingLevels(headings: readonly HeadingBlock[]): Map<HeadingBlock, HeadingLevel> {
  const levels = new Map<HeadingBlock, HeadingLevel>();
  const title = findTitle(headings);
  const unnumbered: HeadingBlock[] = [];
  for (const heading of headings) {
    const level = heading === title || heading.label === "doc_title" ? 1 : numberedLevel(heading);
    if (level === null) unnumbered.push(heading);
    else levels.set(heading, level);
  }

  const numbered = [...levels].filter(([, level]) => level > 1);
  let size = Number.POSITIVE_INFINITY;
  let rank = 1;
  for (const heading of [...unnumbered].sort((a, b) => b.textHeight - a.textHeight)) {
    if (size > heading.textHeight * SAME_SIZE) {
      rank++;
      size = heading.textHeight;
    }
    const sameSize = numbered.find(([other]) => {
      const ratio = other.textHeight / heading.textHeight;
      return ratio < SAME_SIZE && ratio > 1 / SAME_SIZE;
    });
    levels.set(heading, sameSize ? sameSize[1] : toLevel(rank));
  }
  return levels;
}

/** Copies of the blocks, with the levels of their headings set. */
export function withHeadingLevels(blocks: readonly DocumentBlock[]): DocumentBlock[] {
  const levels = headingLevels(blocks.filter((block) => block.type === "heading"));
  return blocks.map((block) =>
    block.type === "heading" ? { ...block, level: levels.get(block) ?? block.level } : block
  );
}
