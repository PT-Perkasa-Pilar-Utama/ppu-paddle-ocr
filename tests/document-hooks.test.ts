// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { DocumentTextLine } from "../src/core/document/hooks.js";
import type { DocumentTextSource } from "../src/core/document/pipeline.js";
import { DocumentPipeline } from "../src/core/document/pipeline.js";
import type { FormulaService } from "../src/core/formula/formula.service.js";
import type { LayoutRegion, LayoutService } from "../src/core/layout/layout.service.js";
import type { Box } from "../src/interface.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const platform = new NodePlatformProvider();
const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});

const REGIONS: LayoutRegion[] = [
  { label: "text", box: box(0, 0, 400, 100), score: 0.9 },
  { label: "inline_formula", box: box(300, 40, 60, 20), score: 0.9 },
  { label: "display_formula", box: box(100, 200, 200, 60), score: 0.9 },
];

/** A pipeline whose layout finds {@link REGIONS} and whose formula reader logs what it reads. */
function pipeline(formulasRead: Box[]): DocumentPipeline {
  // SAFETY: the pipeline calls only run() on both stages.
  const layout = { run: async () => REGIONS } as unknown as LayoutService;
  const formulas = {
    run: async (_canvas: unknown, region: Box) => {
      formulasRead.push(region);
      return { latex: "x^2", confidence: 0.9 };
    },
  } as unknown as FormulaService;
  return new DocumentPipeline(platform, {
    layout,
    orientation: null,
    textlineOrientation: null,
    tables: null,
    formulas,
    deskew: false,
  });
}

/** A text source that must not detect, and logs the boxes it is asked to read. */
function source(read: Box[][]): DocumentTextSource {
  return {
    known: null,
    unwarp: async () => null,
    detect: async () => {
      throw new Error("the detector ran");
    },
    read: async (_canvas, lines) => {
      read.push(lines.map(({ box }) => box));
      return lines.map(({ box, direction }) => ({
        text: "recognized",
        confidence: 0.9,
        box,
        direction: direction === "vertical" ? direction : "horizontal",
      }));
    },
  };
}

describe("document hooks", () => {
  test("the recognizer reads only the lines that came without text", async () => {
    const read: Box[][] = [];
    const formulasRead: Box[] = [];
    const given = { text: "given", confidence: 0.95, box: box(10, 10, 200, 20) };
    const bare = box(10, 50, 200, 20);
    const asked: { sameFrame: boolean; regions: number; formulas: readonly Box[] }[] = [];
    const image = platform.createCanvas(400, 300);

    const page = await pipeline(formulasRead).run(image, source(read), {
      textLines: async ({ canvas, sameFrame, regions, formulasRead: painted }) => {
        expect([canvas.width, canvas.height]).toEqual([400, 300]);
        asked.push({ sameFrame, regions: regions.length, formulas: painted });
        return [given, { box: bare }];
      },
    });

    expect(read).toEqual([[bare]]);
    expect(page.text).toContain("given");
    expect(page.text).toContain("recognized");
    expect(asked).toEqual([{ sameFrame: true, regions: 3, formulas: formulasRead }]);
  });

  test("a given line on a formula that was read is dropped, so the formula is not read twice", async () => {
    const read: Box[][] = [];
    const formulasRead: Box[] = [];
    const display = REGIONS[2]?.box;
    if (!display) throw new Error("no display formula");
    const onFormula = { text: "x 2", confidence: 0.9, box: { ...display } };
    const page = await pipeline(formulasRead).run(platform.createCanvas(400, 300), source(read), {
      textLines: async () => [onFormula, { box: { ...display } }],
    });

    expect(read).toEqual([]);
    expect(page.text).not.toContain("x 2");
  });

  test("readFormula skips a formula region, which is then read as text", async () => {
    const formulasRead: Box[] = [];
    const seen: string[] = [];
    await pipeline(formulasRead).run(platform.createCanvas(400, 300), source([]), {
      textLines: async () => [],
      readFormula: ({ region, regions, sameFrame }) => {
        seen.push(`${region.label} of ${regions.length}, same frame ${sameFrame}`);
        return region.label === "display_formula";
      },
    });

    expect(seen).toEqual([
      "inline_formula of 3, same frame true",
      "display_formula of 3, same frame true",
    ]);
    expect(formulasRead).toEqual([REGIONS[2]?.box]);
  });

  test("a line without a finite box, or with text but no confidence, is an error", async () => {
    const read = (line: DocumentTextLine) =>
      pipeline([]).run(platform.createCanvas(400, 300), source([]), {
        textLines: async () => [line],
      });
    await expect(read({ box: box(0, Number.NaN, 10, 10) })).rejects.toThrow(
      "textLines returned a line whose box is not finite"
    );
    // SAFETY: a JavaScript caller can leave the confidence out, which the type forbids.
    const noConfidence = { box: box(0, 0, 10, 10), text: "x" } as unknown as DocumentTextLine;
    await expect(read(noConfidence)).rejects.toThrow('the line "x" without a confidence');
  });
});
