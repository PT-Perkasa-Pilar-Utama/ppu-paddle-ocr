// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { DocumentItem } from "./types.js";

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
}

/**
 * Lines of code with their indentation, which OCR gives only as positions.
 * One level of position is the usual width of a character in the block.
 */
export function codeText(lines: readonly (readonly DocumentItem[])[]): string {
  const widths = lines
    .flat()
    .flatMap(({ text, box }) => (text.length > 0 ? [box.width / text.length] : []));
  const characterWidth = median(widths);
  const starts = lines.map((line) => Math.min(...line.map((item) => item.box.x)));
  const left = Math.min(...starts);
  return lines
    .map((line, i) => {
      const indent = characterWidth > 0 ? Math.round((starts[i] - left) / characterWidth) : 0;
      return " ".repeat(indent) + line.map((item) => item.text).join(" ");
    })
    .join("\n");
}
