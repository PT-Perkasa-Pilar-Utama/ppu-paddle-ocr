// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { assembleBlocks } from "../src/core/document/assemble.js";
import { labelPageNumbers } from "../src/core/document/furniture.js";
import { headingLevels } from "../src/core/document/headings.js";
import { blocksToMarkdown } from "../src/core/document/markdown.js";
import { finishPages } from "../src/core/document/multi-page.js";
import type {
  DocumentBlock,
  DocumentItem,
  HeadingBlock,
  TextBlock,
} from "../src/core/document/types.js";
import type { Box } from "../src/interface.js";

const PAGE = { width: 1000, height: 1000 };
const at = (y: number, height = 20): Box => ({ x: 100, y, width: 400, height });
const piece = (text: string, box: Box, kind: DocumentItem["kind"] = "text"): DocumentItem => ({
  text,
  box,
  confidence: 1,
  kind,
});
const paragraph = (value: string, box: Box, label: TextBlock["label"] = "text"): TextBlock => ({
  type: "text",
  label,
  box,
  text: value,
  lines: [[piece(value, box)]],
});
const heading = (
  value: string,
  textHeight: number,
  label: "doc_title" | "paragraph_title" = "paragraph_title",
  box = at(200)
): HeadingBlock => ({
  type: "heading",
  label,
  box,
  text: value,
  level: 2,
  textHeight,
  lines: [[piece(value, box)]],
});
const levelsOf = (...headings: HeadingBlock[]): (number | undefined)[] => {
  const levels = headingLevels(headings);
  return headings.map((h) => levels.get(h));
};

describe("heading levels", () => {
  test("section numbers decide, even without the space OCR dropped", () => {
    const sections = ["1 Introduction", "2Method", "2.1 Sensors", "2.1.3. Gauges", "3) Results"];
    expect(levelsOf(...sections.map((s) => heading(s, 30)))).toEqual([2, 2, 3, 4, 2]);
  });

  test("a number that is not a section number does not", () => {
    expect(
      levelsOf(heading("Parts", 30), heading("3D model", 20), heading("2020 sales", 20))
    ).toEqual([1, 2, 2]);
  });

  test("a much taller first heading is the title, unless layout found one", () => {
    expect(levelsOf(heading("Report", 50), heading("Costs", 30))).toEqual([1, 2]);
    expect(levelsOf(heading("Report", 32), heading("Costs", 30))).toEqual([2, 2]);
    expect(
      levelsOf(heading("Intro", 50), heading("Report", 40, "doc_title"), heading("Costs", 30))
    ).toEqual([2, 1, 3]);
  });

  test("an unnumbered heading takes the level of a numbered one of its size", () => {
    const list = [heading("1 Scope", 30), heading("1.1 Terms", 24), heading("Notes", 24)];
    expect(levelsOf(...list)).toEqual([2, 3, 3]);
    expect(levelsOf(heading("Alone", 30))).toEqual([2]);
  });
});

describe("code blocks", () => {
  const region = { label: "algorithm" as const, box: at(0, 200), score: 0.9 };
  const code = (value: string, x: number, y: number): DocumentItem =>
    piece(value, { x, y, width: value.length * 10, height: 20 });
  const none = { tables: new Map(), formulas: new Map() };

  test("keep their indentation and are not escaped", () => {
    const blocks = assembleBlocks(
      [region],
      [code("if a_b < 2:", 100, 10), code("print(`*`)", 140, 40), code("done()", 100, 70)],
      none
    );

    expect(blocks).toMatchObject([{ type: "code", code: "if a_b < 2:\n    print(`*`)\ndone()" }]);
    expect(blocksToMarkdown(blocks)).toBe("```\nif a_b < 2:\n    print(`*`)\ndone()\n```");
  });

  test("use a longer fence around backticks, and stay text around a formula", () => {
    const fence = assembleBlocks([region], [code("```js", 100, 10)], none);
    expect(blocksToMarkdown(fence)).toBe("````\n```js\n````");

    const formula = piece("x^2", { x: 100, y: 40, width: 30, height: 20 }, "formula");
    const mixed = assembleBlocks([region], [code("set y to", 100, 10), formula], none);
    expect(mixed).toMatchObject([{ type: "text", label: "algorithm" }]);
    expect(blocksToMarkdown(mixed)).toContain("$x^2$");
  });
});

describe("page numbers", () => {
  const labels = (...blocks: DocumentBlock[]): string[] =>
    labelPageNumbers(blocks, PAGE).map((block) => block.label);
  const body = paragraph("Some text", at(400));

  test.each(["7", "- 7 -", "Page 7", "7 / 12", "page 7 of 12"])(
    "%p at the bottom is one",
    (value) => {
      expect(labels(body, paragraph(value, at(960), "unassigned"))).toEqual(["text", "number"]);
    }
  );

  test.each(["44,900", "Total 7", "12345", "7 apples"])("%p is not", (value) => {
    expect(labels(body, paragraph(value, at(960)))).toEqual(["text", "text"]);
  });

  test("a number in the page, or next to other text, is not one", () => {
    expect(labels(body, paragraph("7", at(700)))).toEqual(["text", "text"]);
    expect(labels(paragraph("Quantity", at(930)), paragraph("7", at(955)))).toEqual([
      "text",
      "text",
    ]);
  });
});

describe("documents with several pages", () => {
  const part = (blocks: DocumentBlock[], change: { rotation?: 0 | 90 } = {}) => ({
    ...PAGE,
    blocks,
    markdown: "",
    text: "",
    rotation: 0 as const,
    skew: 0,
    ...change,
  });
  const body = (page: number): DocumentBlock => paragraph(`Body of page ${page}`, at(500));

  test("leave repeated headers and footers out of the Markdown, not out of the blocks", () => {
    const pages = [1, 2, 3].map((n) =>
      part([
        paragraph("ACME Confidential", at(30)),
        body(n),
        paragraph(`Printed 0${n}/12/2026`, at(950)),
      ])
    );
    const done = finishPages(pages, undefined);

    expect(done.map((page) => page.markdown)).toEqual([1, 2, 3].map((n) => `Body of page ${n}`));
    expect(done[0]?.blocks.map((block) => block.label)).toEqual(["header", "text", "footer"]);
    expect(finishPages(pages, true)[0]?.markdown).toStartWith("ACME Confidential");
  });

  test("keep the first copy of a repeated title", () => {
    const pages = [1, 2, 3].map((n) =>
      part([heading("Invoice", 40, "doc_title", at(40)), body(n)])
    );
    const markdown = finishPages(pages, undefined).map((page) => page.markdown);

    expect(markdown[0]).toBe("# Invoice\n\nBody of page 1");
    expect(markdown[1]).toBe("Body of page 2");
  });

  test("keep text that repeats on two pages, in the body, or on turned pages", () => {
    const top = paragraph("Same words", at(30));
    const middle = paragraph("Same words", at(500));
    const kept = (pages: ReturnType<typeof part>[]): boolean =>
      finishPages(pages, undefined).every((page) => page.markdown.includes("Same words"));

    expect(kept([part([top]), part([top])])).toBe(true);
    expect(kept([1, 2, 3].map(() => part([middle])))).toBe(true);
    expect(kept([1, 2, 3].map(() => part([top], { rotation: 90 })))).toBe(true);
  });

  test("give headings one scale of levels", () => {
    const done = finishPages(
      [
        part([heading("Report", 60), heading("Costs", 30)]),
        part([heading("Travel", 30), heading("Trains", 20)]),
        part([heading("Appendix", 30)]),
      ],
      undefined
    );
    const levels = done.map((page) =>
      page.blocks.map((block) => (block.type === "heading" ? block.level : 0))
    );

    expect(levels).toEqual([[1, 2], [2, 3], [2]]);
  });
});
