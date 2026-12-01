// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { DocumentBlock, DocumentItem, TableCell } from "./types.js";

/** Labels that repeat on every page. Markdown leaves them out unless asked. */
const FURNITURE: ReadonlySet<DocumentBlock["label"]> = new Set([
  "header",
  "header_image",
  "footer",
  "footer_image",
  "number",
]);

/** Labels whose line breaks carry meaning, such as a table of contents. */
const KEEP_LINES: ReadonlySet<DocumentBlock["label"]> = new Set([
  "content",
  "algorithm",
  "reference",
  "unassigned",
]);

const HTML_SPECIAL = /[&<>]/g;
const MARKDOWN_SPECIAL = /[\\`*_$<]/g;
const LINE_START = /^(#{1,6}\s|>)/;
/** Round and square bullets: U+2022, U+25CF, U+25AA and U+25E6. */
const BULLET = /^[\u2022\u25CF\u25AA\u25E6]\s*/;
const LIST_ITEM = /^(?:- |\d{1,3}[.)] )/;
const BACKTICKS = /`+/g;
const WRAPPED_WORD = /\p{L}-$/u;
const LOWERCASE_START = /^\p{Ll}/u;
/** Scripts written without spaces between words. */
const UNSPACED_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]$/u;
const UNSPACED_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

function escapeHtml(text: string): string {
  return text.replace(HTML_SPECIAL, (c) => `&${{ "&": "amp", "<": "lt" }[c] ?? "gt"};`);
}

/** A table as HTML. Markdown tables cannot express merged cells. */
export function tableHtml(cells: readonly TableCell[]): string {
  const rows = new Map<number, TableCell[]>();
  for (const cell of cells) rows.set(cell.row, [...(rows.get(cell.row) ?? []), cell]);

  const html = [...rows.values()].map((row) => {
    const columns = row.map((cell) => {
      const tag = cell.header ? "th" : "td";
      const rowSpan = cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : "";
      const columnSpan = cell.columnSpan > 1 ? ` colspan="${cell.columnSpan}"` : "";
      const text = escapeHtml(cell.text).replaceAll("\n", "<br>");
      return `<${tag}${rowSpan}${columnSpan}>${text}</${tag}>`;
    });
    return `<tr>${columns.join("")}</tr>`;
  });
  return `<table>${html.join("")}</table>`;
}

function lineMarkdown(line: readonly DocumentItem[]): string {
  const text = line
    .map((item) =>
      item.kind === "formula"
        ? `$${item.text}$`
        : item.text.replace(MARKDOWN_SPECIAL, (c) => `\\${c}`)
    )
    .join(" ");
  return text.replace(BULLET, "- ").replace(LINE_START, (marker) => `\\${marker}`);
}

/** Join wrapped lines into one paragraph; a list item starts a new line. */
function joinWrapped(lines: readonly string[]): string {
  return lines.reduce((text, line) => {
    if (text === "") return line;
    if (LIST_ITEM.test(line)) return `${text}\n${line}`;
    if (WRAPPED_WORD.test(text) && LOWERCASE_START.test(line)) return text.slice(0, -1) + line;
    if (UNSPACED_END.test(text) && UNSPACED_START.test(line)) return text + line;
    return `${text} ${line}`;
  }, "");
}

/** A code block, with a fence longer than any run of backticks in the code. */
function fenced(code: string): string {
  const runs = code.match(BACKTICKS) ?? [];
  const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
  return `${fence}\n${code}\n${fence}`;
}

function blockMarkdown(block: DocumentBlock): string {
  switch (block.type) {
    case "table":
      return block.html;
    case "formula":
      return `$$\n${block.latex}\n$$`;
    case "heading":
      return `${"#".repeat(block.level)} ${block.lines.map(lineMarkdown).join(" ")}`;
    case "code":
      return fenced(block.code);
    case "text":
    case "figure": {
      const lines = block.lines.map(lineMarkdown);
      // Two trailing spaces are Markdown's line break.
      return KEEP_LINES.has(block.label) ? lines.join("  \n") : joinWrapped(lines);
    }
  }
}

/** Write blocks as Markdown, in the order given. */
export function blocksToMarkdown(
  blocks: readonly DocumentBlock[],
  includeFurniture = false
): string {
  return blocks
    .filter((block) => includeFurniture || !FURNITURE.has(block.label))
    .map(blockMarkdown)
    .filter((text) => text !== "")
    .join("\n\n");
}
