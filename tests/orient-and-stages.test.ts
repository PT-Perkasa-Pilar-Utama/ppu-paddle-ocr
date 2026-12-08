// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as ort from "onnxruntime-node";

import type { CoreCanvas } from "../src/core/platform.js";
import { rotateCanvas } from "../src/core/orientation/rotate.js";
import type { PaddleOptions } from "../src/interface.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const platform = new NodePlatformProvider();
const pageBytes = await Bun.file(`${import.meta.dir}/fixtures/document-page.png`).arrayBuffer();

/** The `logId` of every session `options` makes initialize() open, then the service, initialized. */
async function opened(options: PaddleOptions): Promise<(string | undefined)[]> {
  const create = ort.InferenceSession.create;
  const logIds: (string | undefined)[] = [];
  const spy = spyOn(ort.InferenceSession, "create").mockImplementation((async (
    data: Uint8Array,
    sessionOptions: ort.InferenceSession.SessionOptions
  ) => {
    logIds.push(sessionOptions.logId);
    return create(data, sessionOptions);
  }) as typeof create);
  const service = new PaddleOcrService(options);
  try {
    await service.initialize();
    expect(service.isInitialized()).toBe(true);
  } finally {
    spy.mockRestore();
    await service.destroy();
  }
  return logIds;
}

describe("a service without text models", () => {
  const service = new PaddleOcrService({
    text: { enabled: false },
    pageOrientation: { enabled: true },
  });
  let page: CoreCanvas;

  beforeAll(async () => {
    page = await platform.canvas.prepareCanvas(pageBytes);
    await service.initialize();
  }, 60_000);

  afterAll(async () => {
    await service.destroy();
  });

  test("tells which quarter turn makes a turned page upright", async () => {
    for (const turn of [0, 90, 180, 270] as const) {
      const turned = turn === 0 ? page : rotateCanvas(platform, page, turn);
      const { rotation, confidence } = await service.orient(turned);
      // Turning back by the same angle makes the page upright, as DocumentResult.rotation says.
      expect(rotation).toBe(((360 - turn) % 360) as typeof rotation);
      expect(confidence).toBeGreaterThan(0.6);
    }
  }, 30_000);

  test("refuses to detect or recognize, and says how to turn them on", async () => {
    const message = "Text detection and recognition are off on this service";
    await expect(service.recognize(pageBytes)).rejects.toThrow(message);
    await expect(service.detect(pageBytes)).rejects.toThrow(message);
    await expect(service.recognizeBoxes(pageBytes, [])).rejects.toThrow(message);
  });
});

describe("loading only the stages asked for", () => {
  test("text off and page orientation on open only the orientation model", async () => {
    const logIds = await opened({
      text: { enabled: false },
      pageOrientation: { enabled: true },
      sessions: { orientation: { logId: "orientation" } },
    });
    expect(logIds).toEqual(["orientation"]);
  }, 60_000);

  test("text off with unwarping opens only the unwarping model", async () => {
    const logIds = await opened({
      text: { enabled: false },
      unwarping: { enabled: true },
      sessions: { unwarping: { logId: "unwarping" } },
    });
    expect(logIds).toEqual(["unwarping"]);
  }, 60_000);

  test("page orientation reuses the document pipeline's classifier", async () => {
    const logIds = await opened({
      pageOrientation: { enabled: true },
      document: { enabled: true, tables: false, formulas: false, textlineOrientation: false },
      sessions: { orientation: { logId: "orientation" } },
    });
    expect(logIds.filter((id) => id === "orientation")).toHaveLength(1);
  }, 120_000);

  test("the document pipeline needs text, and orient() needs a classifier", async () => {
    expect(
      () => new PaddleOcrService({ text: { enabled: false }, document: { enabled: true } })
    ).toThrow("The document pipeline reads text");
    const service = new PaddleOcrService();
    await expect(service.orient(pageBytes)).rejects.toThrow(
      "Construct it with `pageOrientation: { enabled: true }`"
    );
  });
});
