// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { LineDirection } from "../src/core/detection/box-geometry.js";
import { inReadingOrder } from "../src/core/detection/box-geometry.js";
import { groupBoxesIntoLines, groupResultsByLine } from "../src/core/recognition/line-grouping.js";
import type { DirectedResult } from "../src/core/recognition/line-grouping.js";
import type { Box } from "../src/interface.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";

/** A vertical page: four 40 x 200 columns, the first read on the right. */
const COLUMNS: Box[] = [280, 210, 140, 70].map((x) => ({ x, y: 40, width: 40, height: 200 }));
const vertical = (box: Box) => ({ box, direction: "vertical" as LineDirection });
const horizontal = (box: Box) => ({ box, direction: "horizontal" as LineDirection });
const result = (text: string, box: Box, direction: LineDirection): DirectedResult => ({
  text,
  box,
  confidence: 1,
  direction,
});

describe("reading order without a model", () => {
  test("vertical lines read as columns from the right", () => {
    const shuffled = [COLUMNS[2], COLUMNS[0], COLUMNS[3], COLUMNS[1]] as Box[];
    expect(inReadingOrder(shuffled.map(vertical)).map(({ box }) => box)).toEqual(COLUMNS);
  });

  test("a horizontal title comes before the columns", () => {
    const title = { x: 60, y: 0, width: 260, height: 30 };
    const order = inReadingOrder([...COLUMNS.map(vertical), horizontal(title)].reverse());
    expect(order.map(({ box }) => box)).toEqual([title, ...COLUMNS]);
  });

  test("lines from the top, each left to right, when the page is horizontal", () => {
    const boxes = [
      { x: 200, y: 52, width: 100, height: 20 },
      { x: 0, y: 50, width: 150, height: 20 },
      { x: 0, y: 0, width: 300, height: 20 },
    ];
    expect(inReadingOrder(boxes.map(horizontal)).map(({ box }) => box.y)).toEqual([0, 50, 52]);
  });

  test("grouped results put each column on a line of its own", () => {
    const grouped = groupResultsByLine(
      ["A", "B", "C", "D"].map((text, i) => result(text, COLUMNS[i] as Box, "vertical")).reverse()
    );
    expect(grouped.text).toBe("A\nB\nC\nD");
  });

  test("columns stay columns when the confidence filter dropped one", () => {
    const kept = ["A", "B"].map((text, i) => result(text, COLUMNS[i] as Box, "vertical"));
    expect(groupResultsByLine(kept).text).toBe("A\nB");
  });

  test("columns are never merged into one crop", () => {
    const lines = groupBoxesIntoLines(COLUMNS.map((box, index) => ({ ...vertical(box), index })));
    expect(lines.map((line) => line.map(({ index }) => index))).toEqual([[0], [1], [2], [3]]);
  });

  test("a column beside a horizontal line is not merged into it", () => {
    const line = { ...horizontal({ x: 0, y: 40, width: 400, height: 36 }), index: 0 };
    const column = { ...vertical({ x: 500, y: 30, width: 45, height: 150 }), index: 1 };
    expect(groupBoxesIntoLines([line, column])).toEqual([[line], [column]]);
  });

  // With little horizontal padding a lone digit stays tall; detection called
  // it horizontal, so it stays in its line and in place.
  test("a tall box detection called horizontal stays in its line", () => {
    const word = { ...horizontal({ x: 0, y: 40, width: 200, height: 36 }), index: 0 };
    const digit = { ...horizontal({ x: 230, y: 38, width: 18, height: 40 }), index: 1 };
    expect(groupBoxesIntoLines([digit, word])).toEqual([[word, digit]]);
    const grouped = groupResultsByLine([
      result("0", digit.box, "horizontal"),
      result("Kembalian", word.box, "horizontal"),
    ]);
    expect(grouped.text).toBe("Kembalian 0");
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

  // Fewer than three columns, or a column beside horizontal lines, were
  // padded as horizontal text and read as nothing.
  test("two columns alone, and a vertical title beside lines", async () => {
    const two = await Bun.file(
      `${import.meta.dir}/fixtures/vertical-two-columns.png`
    ).arrayBuffer();
    expect((await service.recognize(two, { noCache: true })).text).toBe(
      POEM.split("\n").slice(0, 2).join("\n")
    );
    const titled = await Bun.file(
      `${import.meta.dir}/fixtures/vertical-title-beside-lines.png`
    ).arrayBuffer();
    expect((await service.recognize(titled, { noCache: true })).text).toBe(
      `${POEM.split("\n").slice(0, 2).join("")}\n${POEM.split("\n").slice(2).join("")}\n\u9759\u591c\u601d`
    );
  }, 60_000);

  // A two-character label has the shape of a lone "1": its turned reading
  // decides, and the line keeps that reading.
  test("a two-character vertical label beside lines, with every strategy", async () => {
    const image = await Bun.file(
      `${import.meta.dir}/fixtures/vertical-two-characters.png`
    ).arrayBuffer();
    const want = `${POEM.split("\n").slice(0, 2).join("")}\n${POEM.split("\n").slice(2).join("")}\n\u51fa\u53e3`;
    for (const strategy of ["per-line", "cross-line", "per-box"] as const) {
      const { text } = await service.recognize(image, { strategy, noCache: true });
      expect({ strategy, text }).toEqual({ strategy, text: want });
    }
  }, 60_000);

  test("detect() gives boxes in reading order, for recognizeBoxes()", async () => {
    const { boxes } = await service.detect(page);
    const read = await service.recognizeBoxes(page, boxes);
    expect(read.map((r) => r.text).join("\n")).toBe(POEM);
  }, 60_000);
});
