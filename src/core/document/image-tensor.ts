// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession, Tensor } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

/** How a model expects its input pixels: channel order, then per-channel mean and deviation. */
export type PixelFormat = {
  /** Order of the three channel planes. */
  order: "rgb" | "bgr";
  /** Subtracted from each 0..1 value, by plane position (not by colour). */
  mean: readonly [number, number, number];
  /** Divides each value after the mean, by plane position. */
  std: readonly [number, number, number];
};

/** PaddlePaddle's ImageNet statistics, applied by plane position. */
export const IMAGENET_MEAN: readonly [number, number, number] = [0.485, 0.456, 0.406];
export const IMAGENET_STD: readonly [number, number, number] = [0.229, 0.224, 0.225];

/** Draw `region` of `source` onto a new canvas of the given size. */
export function resizeRegion(
  platform: PlatformProvider,
  source: CoreCanvas,
  region: Box,
  width: number,
  height: number
): CoreCanvas {
  const resized = platform.createCanvas(width, height);
  resized
    .getContext("2d")
    .drawImage(source, region.x, region.y, region.width, region.height, 0, 0, width, height);
  return resized;
}

/**
 * Write a canvas into the top-left corner of one CHW image inside `tensor`.
 *
 * `planeWidth` x `planeHeight` is the model's input size. When the canvas is
 * smaller, the rest of each plane keeps its zeros, which is how PaddleX pads.
 */
export function writeCanvasToTensor(
  canvas: CoreCanvas,
  format: PixelFormat,
  tensor: Float32Array,
  planeWidth: number,
  planeHeight: number,
  imageIndex = 0
): void {
  const { width, height } = canvas;
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const plane = planeWidth * planeHeight;
  const base = imageIndex * 3 * plane;

  for (let c = 0; c < 3; c++) {
    const channel = format.order === "rgb" ? c : 2 - c;
    const scale = 1 / (255 * format.std[c]);
    const offset = format.mean[c] / format.std[c];
    for (let y = 0; y < height; y++) {
      let out = base + c * plane + y * planeWidth;
      let at = y * width * 4 + channel;
      for (let x = 0; x < width; x++, out++, at += 4) {
        tensor[out] = rgba[at] * scale - offset;
      }
    }
  }
}

/** Float output of a model, copied out of the runtime. */
export type FloatOutput = { data: Float32Array; dims: readonly number[] };

/** Copy a named float32 output and release the runtime's tensor. */
export function takeFloatOutput(
  results: InferenceSession.OnnxValueMapType,
  name: string | undefined,
  model: string
): FloatOutput {
  const tensor = name === undefined ? undefined : results[name];
  if (!tensor || !(tensor.data instanceof Float32Array)) {
    throw new Error(`${model} model output "${name}" is missing or not float32.`);
  }
  const output = { data: Float32Array.from(tensor.data), dims: [...tensor.dims] };
  tensor.dispose();
  return output;
}

/** Run a session that takes one image batch, and release the input afterwards. */
export async function runImageBatch(
  platform: PlatformProvider,
  session: InferenceSession,
  tensor: Float32Array,
  dims: readonly number[],
  model: string
): Promise<InferenceSession.OnnxValueMapType> {
  const inputName = session.inputNames[0];
  if (inputName === undefined) throw new Error(`${model} model declares no input.`);
  const input: Tensor = new platform.ort.Tensor("float32", tensor, dims);
  try {
    return await session.run({ [inputName]: input });
  } finally {
    input.dispose();
  }
}
