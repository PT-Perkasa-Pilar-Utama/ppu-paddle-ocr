// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { FloatOutput, PixelFormat } from "./image-tensor.js";
import { resizeRegion, takeFloatOutput, writeCanvasToTensor } from "./image-tensor.js";

const FORMAT: PixelFormat = { order: "rgb", mean: [0, 0, 0], std: [1, 1, 1] };

/** A copy of an output of any number type, after the runtime's tensor is released. */
export type NumberOutput = {
  data: Float32Array | Int32Array | BigInt64Array;
  dims: readonly number[];
};

/** The rows of boxes, and the other outputs that were asked for, by position. */
export type DetectorOutputs = { rows: FloatOutput; others: NumberOutput[] };

function takeNumberOutput(
  results: InferenceSession.OnnxValueMapType,
  name: string,
  model: string
): NumberOutput {
  const tensor = results[name];
  const { data } = tensor ?? {};
  if (
    !tensor ||
    !(data instanceof Float32Array || data instanceof Int32Array || data instanceof BigInt64Array)
  ) {
    throw new Error(`${model} model output "${name}" is missing or not a number tensor.`);
  }
  const output = { data: data.slice(), dims: [...tensor.dims] };
  tensor.dispose();
  return output;
}

/**
 * Run one of PaddleDetection's RT-DETR models on a region, stretched to a
 * square of `size` pixels. The first output has one row per box, which starts
 * with the class, the score and the corners in pixels of the region. `others`
 * names the positions of more outputs to return.
 */
export async function runPaddleDetector(
  platform: PlatformProvider,
  session: InferenceSession,
  canvas: CoreCanvas,
  region: Box,
  size: number,
  model: string,
  others: readonly number[] = []
): Promise<DetectorOutputs> {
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
    // Models can have more outputs, such as a mask per box; only those asked for are fetched.
    const rows = session.outputNames[0];
    if (rows === undefined) throw new Error(`${model} model declares no output.`);
    const names = others.map((at) => {
      const name = session.outputNames[at];
      if (name === undefined) throw new Error(`${model} model has no output ${at}.`);
      return name;
    });
    const results = await session.run(feeds, [rows, ...names]);
    return {
      rows: takeFloatOutput(results, rows, model),
      others: names.map((name) => takeNumberOutput(results, name, model)),
    };
  } finally {
    for (const tensor of Object.values(feeds)) tensor.dispose();
  }
}
