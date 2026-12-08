// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Box } from "../src/interface.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";

const receipt = await Bun.file(`${import.meta.dir}/../assets/receipt.jpg`).arrayBuffer();

describe("recognizeBoxes", () => {
  const service = new PaddleOcrService();
  let boxes: Box[];

  beforeAll(async () => {
    await service.initialize();
    ({ boxes } = await service.detect(receipt));
  }, 60_000);

  afterAll(async () => {
    await service.destroy();
  });

  test("reads one result per box, in the order given, with the box given", async () => {
    const forward = await service.recognizeBoxes(receipt, boxes);
    const backward = await service.recognizeBoxes(receipt, boxes.toReversed());

    expect(forward).toHaveLength(boxes.length);
    forward.forEach((result, i) => expect(result.box).toBe(boxes[i]));
    expect(backward.map((result) => result.text)).toEqual(
      forward.map((result) => result.text).toReversed()
    );
    expect(forward.some((result) => result.text.includes("NPWP"))).toBe(true);
  }, 60_000);

  test("reads as recognize() does with the same boxes, and keeps what it would drop", async () => {
    const read = await service.recognizeBoxes(receipt, boxes);
    const recognized = await service.recognize(receipt, {
      strategy: "per-box",
      flatten: true,
      noCache: true,
    });
    // recognize() sorts its results; the same text is in both.
    for (const { text } of recognized.results) {
      expect(read.map((result) => result.text)).toContain(text);
    }
    // recognize() drops low-confidence readings; recognizeBoxes keeps every box.
    expect(read.length).toBeGreaterThanOrEqual(recognized.results.length);
  }, 60_000);

  test("a box with no area reads as empty, and one that is not a number throws", async () => {
    const empty = { x: 10, y: 10, width: 0, height: 20 };
    const [first, second] = await service.recognizeBoxes(receipt, [empty, boxes[0] ?? empty]);
    expect(first).toEqual({ text: "", confidence: 0, box: empty });
    expect(second?.text.length).toBeGreaterThan(0);

    await expect(
      service.recognizeBoxes(receipt, [{ x: 0, y: Number.NaN, width: 10, height: 10 }])
    ).rejects.toThrow("not finite numbers");
    expect(await service.recognizeBoxes(receipt, [])).toEqual([]);
  }, 60_000);
});
