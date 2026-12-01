// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { FloatOutput, PixelFormat } from "./image-tensor.js";
import { resizeRegion, takeFloatOutput, writeCanvasToTensor } from "./image-tensor.js";

const FORMAT: PixelFormat = { order: "rgb", mean: [0, 0, 0], std: [1, 1, 1] };

/**
 * Run one of PaddleDetection's RT-DETR models on a region, stretched to a
 * square of `size` pixels. The first output has one row per box, which starts
 * with the class, the score and the corners in pixels of the region.
 */
export async function runPaddleDetector(
  platform: PlatformProvider,
  session: InferenceSession,
  canvas: CoreCanvas,
  region: Box,
  size: number,
  model: string
): Promise<FloatOutput> {
  const resized = resizeRegion(platform, canvas, region, size, size);
  const pixels = new Float32Array(3 * size * size);
  writeCanvasToTensor(resized, FORMAT, pixels, size, size);

  const { Tensor } = platform.ort;
  const feeds = {
    image: new Tensor("float32", pixels, [1, 3, size, size]),
    im_shape: new Tensor("float32", Float32Array.of(size, size), [1, 2]),
    scale_factor: new Tensor(
      "float32",
      Float32Array.of(size / region.height, size / region.width),
      [1, 2]
    ),
  };
  try {
    // Models can have more outputs, such as a mask per box; only the rows are fetched.
    const rows = session.outputNames[0];
    if (rows === undefined) throw new Error(`${model} model declares no output.`);
    const results = await session.run(feeds, [rows]);
    return takeFloatOutput(results, rows, model);
  } finally {
    for (const tensor of Object.values(feeds)) tensor.dispose();
  }
}
