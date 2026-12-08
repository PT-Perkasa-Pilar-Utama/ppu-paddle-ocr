// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession, Tensor } from "onnxruntime-common";
import { calculateResizeDimensions } from "../detection/box-geometry.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { PixelSize, UnwarpGrid } from "./grid.js";
import { gridFromTensor } from "./grid.js";
import { UNWARP_INPUT_HEIGHT, UNWARP_INPUT_WIDTH } from "./image-tensor.js";

// Steps that UVDoc and ArbDR share: both take a 488 x 712 image and return a
// 45 x 31 grid, and both redraw the page from a copy of the input.

/** The input, scaled down when it exceeds `maxSideLength`. */
export function buildWorkCanvas(
  platform: PlatformProvider,
  canvas: CoreCanvas,
  maxSideLength?: number
): CoreCanvas {
  if (maxSideLength === undefined) return canvas;
  const { width, height, ratio } = calculateResizeDimensions(
    canvas.width,
    canvas.height,
    maxSideLength
  );
  if (ratio === 1) return canvas;

  const resized = platform.createCanvas(width, height);
  resized
    .getContext("2d")
    .drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, width, height);
  return resized;
}

/** A canvas holding `pixels`, RGBA rows of `size`. */
export function canvasOf(
  platform: PlatformProvider,
  pixels: Uint8ClampedArray,
  size: PixelSize
): CoreCanvas {
  const canvas = platform.createCanvas(size.width, size.height);
  const ctx = canvas.getContext("2d");
  const imageData = ctx.createImageData(size.width, size.height);
  imageData.data.set(pixels);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/** Run a grid model on one [1, 3, 712, 488] input and read its grid. */
export async function predictGrid(
  platform: PlatformProvider,
  session: InferenceSession,
  tensor: Float32Array
): Promise<UnwarpGrid> {
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  if (inputName === undefined || outputName === undefined) {
    throw new Error("Unwarping model declares no input or no output.");
  }

  const input: Tensor = new platform.ort.Tensor("float32", tensor, [
    1,
    3,
    UNWARP_INPUT_HEIGHT,
    UNWARP_INPUT_WIDTH,
  ]);
  try {
    const results = await session.run({ [inputName]: input });
    const output = results[outputName];
    if (!output || !(output.data instanceof Float32Array)) {
      throw new Error(`Unwarping model output "${outputName}" is missing or not float32.`);
    }
    const grid = gridFromTensor(output.data, output.dims);
    output.dispose();
    return grid;
  } finally {
    input.dispose();
  }
}
