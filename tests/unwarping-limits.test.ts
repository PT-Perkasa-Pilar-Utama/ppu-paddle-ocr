// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";

import { UnwarpingService } from "../src/core/unwarping/unwarping.service.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";
import type { ReceiptFixture } from "./unwarping-fixture.js";
import { loadReceiptFixture } from "./unwarping-fixture.js";

describe("the flat limit", () => {
  const usual = new PaddleOcrService({ unwarping: { enabled: true } });
  const strict = new PaddleOcrService({ unwarping: { enabled: true, flatLimitDegrees: 90 } });
  let photo: ReceiptFixture;

  beforeAll(async () => {
    photo = await loadReceiptFixture();
    await Promise.all([usual.initialize(), strict.initialize()]);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([usual.destroy(), strict.destroy()]);
  });

  test("a curled page is flattened, and its distortion is reported", async () => {
    const result = await usual.unwarp(photo.curled);
    expect(result.status).toBe("unwarped");
    expect(result.distortion).toBeGreaterThan(1);
  }, 30_000);

  test("below a raised limit, the same page is left alone with the same distortion", async () => {
    const [usualRead, strictRead] = [
      await usual.unwarp(photo.curled),
      await strict.unwarp(photo.curled),
    ];
    expect(strictRead).toMatchObject({ status: "skipped", reason: "flat" });
    expect(strictRead.distortion).toBeCloseTo(usualRead.distortion ?? Number.NaN, 6);
  }, 30_000);
});

describe("landscape pages", () => {
  const platform = new NodePlatformProvider();
  // SAFETY: the service reads only these members; run() fails the test if reached.
  const session = {
    inputNames: ["image"],
    outputNames: ["grid"],
    run: async () => {
      throw new Error("the model ran");
    },
  } as unknown as InferenceSession;

  test("are left alone without running the model when skipLandscape is set", async () => {
    const service = new UnwarpingService(platform, session, {}, { skipLandscape: true });
    const result = await service.run(platform.createCanvas(300, 200));
    expect(result).toMatchObject({ status: "skipped", reason: "landscape", distortion: null });
    // A portrait page is still measured.
    await expect(service.run(platform.createCanvas(200, 300))).rejects.toThrow("the model ran");
  });

  test("are measured by default", async () => {
    const service = new UnwarpingService(platform, session);
    await expect(service.run(platform.createCanvas(300, 200))).rejects.toThrow("the model ran");
  });

  test("a bad limit stops the service before any model is loaded", () => {
    expect(
      () => new PaddleOcrService({ unwarping: { enabled: true, flatLimitDegrees: -1 } })
    ).toThrow("unwarping.flatLimitDegrees must be a number of 0 or more, got -1.");
  });

  test("a limit that is not a number of 0 or more is an error", () => {
    for (const flatLimitDegrees of [-1, Number.NaN]) {
      expect(() => new UnwarpingService(platform, session, {}, { flatLimitDegrees })).toThrow(
        "unwarping.flatLimitDegrees must be a number of 0 or more"
      );
    }
  });
});
