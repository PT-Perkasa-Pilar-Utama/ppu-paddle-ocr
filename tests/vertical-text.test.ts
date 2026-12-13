// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { RecognitionResult } from "../src/core/base-recognition.service.js";
import { inReadingOrder } from "../src/core/detection/box-geometry.js";
import { groupBoxesIntoLines, groupResultsByLine } from "../src/core/recognition/line-grouping.js";
import type { Box } from "../src/interface.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";

/** A vertical page: four 40 x 200 columns, the first read on the right. */
const COLUMNS: Box[] = [280, 210, 140, 70].map((x) => ({ x, y: 40, width: 40, height: 200 }));
const result = (text: string, box: Box): RecognitionResult => ({ text, box, confidence: 1 });

describe("reading order without a model", () => {
  test("a vertical page reads as columns from the right", () => {
    const shuffled = [COLUMNS[2], COLUMNS[0], COLUMNS[3], COLUMNS[1]] as Box[];
    expect(inReadingOrder(shuffled.map((box) => ({ box }))).map(({ box }) => box)).toEqual(COLUMNS);
  });

  test("a horizontal title comes before the columns", () => {
    const title = { x: 60, y: 0, width: 260, height: 30 };
    const order = inReadingOrder([...COLUMNS, title].reverse().map((box) => ({ box })));
    expect(order.map(({ box }) => box)).toEqual([title, ...COLUMNS]);
  });

  test("lines from the top, each left to right, when the page is horizontal", () => {
    const boxes = [
      { x: 200, y: 52, width: 100, height: 20 },
      { x: 0, y: 50, width: 150, height: 20 },
      { x: 0, y: 0, width: 300, height: 20 },
    ];
    expect(inReadingOrder(boxes.map((box) => ({ box }))).map(({ box }) => box.y)).toEqual([
      0, 50, 52,
    ]);
  });

  test("grouped results put each column on a line of its own", () => {
    const grouped = groupResultsByLine(
      ["A", "B", "C", "D"].map((text, i) => result(text, COLUMNS[i] as Box)).reverse()
    );
    expect(grouped.text).toBe("A\nB\nC\nD");
  });

  test("columns stay columns when the confidence filter dropped one", () => {
    const kept = ["A", "B"].map((text, i) => result(text, COLUMNS[i] as Box));
    expect(groupResultsByLine(kept, true).text).toBe("A\nB");
  });

  test("columns are never merged into one crop", () => {
    const lines = groupBoxesIntoLines(COLUMNS.map((box, index) => ({ box, index })));
    expect(lines.map((line) => line.map(({ index }) => index))).toEqual([[0], [1], [2], [3]]);
  });

  test("fewer than three tall boxes are not a vertical page", () => {
    const digits = [0, 30].map((x) => ({ box: { x, y: 0, width: 10, height: 30 }, index: x }));
    expect(groupBoxesIntoLines(digits)).toHaveLength(1);
  });
});

describe("vertical Chinese with the default model", () => {
  const service = new PaddleOcrService();
  let page: ArrayBuffer;
  // Li Bai's "Quiet Night Thought", set as four columns read from the right.
  const POEM = "床前明月光\n疑是地上霜\n举头望明月\n低头思故乡";

  beforeAll(async () => {
    page = await Bun.file(`${import.meta.dir}/fixtures/vertical-chinese.png`).arrayBuffer();
    await service.initialize();
  }, 60_000);

  afterAll(() => service.destroy());

  test("every strategy reads each column, from the right", async () => {
    for (const strategy of ["per-line", "cross-line", "per-box"] as const) {
      const { text } = await service.recognize(page, { strategy, noCache: true });
      expect({ strategy, text }).toEqual({ strategy, text: POEM });
    }
  }, 60_000);

  test("detect() gives boxes in reading order, for recognizeBoxes()", async () => {
    const { boxes } = await service.detect(page);
    const read = await service.recognizeBoxes(page, boxes);
    expect(read.map((r) => r.text).join("\n")).toBe(POEM);
  }, 60_000);
});
