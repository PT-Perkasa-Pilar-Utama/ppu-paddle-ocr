// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Tensor } from "onnxruntime-common";
import type { Box, DebuggingOptions, RecognitionOptions } from "../../interface.js";
import type { CanvasOps, CoreCanvas, PlatformProvider } from "../platform.js";
import { VERTICAL_LINE_RATIO } from "../detection/box-geometry.js";
import { decodeResults } from "./ctc.js";
import { MIN_CROP_WIDTH } from "./ctc.js";
import { preprocessImage } from "./image-tensor.js";
import { recognizeBestCrops, recognizeCropsBatched } from "./batched.js";
import {
  groupBoxesIntoLines,
  mergeLineCrop,
  packIntoBatches,
  splitTextByPositions,
} from "./line-grouping.js";
import type { RecognitionResult } from "../base-recognition.service.js";

/** Minimal context passed from `BaseRecognitionService` into strategy helpers. */
export type RecognitionContext = {
  platform: PlatformProvider;
  options: RecognitionOptions;
  debugging: DebuggingOptions;
  engine: "opencv" | "canvas-native";
  runInference: (inputTensor: Tensor) => Promise<Tensor>;
  /**
   * Offers a second version of some crops, null for the rest, aligned with
   * `crops`. Applies to the per-box strategy.
   */
  alternateCrops?: (crops: readonly CoreCanvas[]) => Promise<(CoreCanvas | null)[]>;
};

/**
 * Rotates a crop 90 degrees counter-clockwise when it is markedly taller than
 * wide (height/width >= 1.5, upstream PaddleOCR's convention via np.rot90):
 * vertical text lines become horizontal for the recognition model without
 * needing an orientation-classifier model. Controlled by
 * `recognition.rotateVerticalCrops`.
 */
export function rotateTallCropIfNeeded(crop: CoreCanvas, ctx: RecognitionContext): CoreCanvas {
  if (!(ctx.options.rotateVerticalCrops ?? true)) return crop;
  if (crop.height / crop.width < VERTICAL_LINE_RATIO) return crop;
  const rotated = ctx.platform.createCanvas(crop.height, crop.width);
  const c = rotated.getContext("2d");
  c.translate(0, crop.width);
  c.rotate(-Math.PI / 2);
  c.drawImage(crop, 0, 0);
  return rotated;
}

/** Crops one detected box out of the source canvas. */
export function cropRegion(sourceCanvas: CoreCanvas, box: Box, canvasOps: CanvasOps): CoreCanvas {
  return canvasOps.getToolkit().crop({
    bbox: { x0: box.x, y0: box.y, x1: box.x + box.width, y1: box.y + box.height },
    canvas: sourceCanvas,
  });
}

async function recognizeText(
  cropCanvas: CoreCanvas,
  ctx: RecognitionContext,
  charactersDictionary?: string[]
): Promise<{ text: string; confidence: number; positions: number[] }> {
  const targetHeight = ctx.options.imageHeight ?? 48;
  const imageProcessor = ctx.engine === "opencv" ? ctx.platform.imageProcessor : undefined;

  const { imageTensor, tensorWidth, tensorHeight } = await preprocessImage(
    cropCanvas,
    targetHeight,
    imageProcessor,
    ctx.platform.canvas.createProcessor.bind(ctx.platform.canvas)
  );

  let inputTensor: Tensor | undefined;
  try {
    inputTensor = new ctx.platform.ort.Tensor("float32", imageTensor, [
      1,
      3,
      tensorHeight,
      tensorWidth,
    ]);
    const result = await ctx.runInference(inputTensor);
    const dict = charactersDictionary ?? ctx.options.charactersDictionary ?? [];
    return decodeResults(result, dict, tensorWidth, ctx.debugging.verbose);
  } finally {
    inputTensor?.dispose();
  }
}

function sortByReadingOrder(results: RecognitionResult[]): RecognitionResult[] {
  return [...results].sort((a, b) => {
    if (Math.abs(a.box.y - b.box.y) < (a.box.height + b.box.height) / 4) {
      return a.box.x - b.box.x;
    }
    return a.box.y - b.box.y;
  });
}

/**
 * Per-box strategy: recognize each detected box individually.
 */
export async function runPerBoxStrategy(
  sourceCanvas: CoreCanvas,
  validBoxes: Array<{ box: Box; index: number }>,
  ctx: RecognitionContext,
  processBox: (
    canvas: CoreCanvas,
    box: Box,
    index: number,
    total: number,
    debugPath: string,
    dict?: string[]
  ) => Promise<RecognitionResult | null>,
  charactersDictionary?: string[]
): Promise<RecognitionResult[]> {
  const cropsDebugPath = ctx.debugging.debugFolder
    ? `${ctx.debugging.debugFolder}${ctx.platform.pathSeparator}crops`
    : "";
  if (ctx.debugging.debug && cropsDebugPath) {
    const toolkit = ctx.platform.canvas.getToolkit();
    if ("clearOutput" in toolkit && typeof toolkit.clearOutput === "function") {
      // SAFETY: guarded by the `in` check and the typeof probe on the line above.
      (toolkit as { clearOutput: (p: string) => void }).clearOutput(cropsDebugPath);
    }
  }

  if (!ctx.debugging.debug) {
    const crops = validBoxes.map(({ box }) =>
      rotateTallCropIfNeeded(cropRegion(sourceCanvas, box, ctx.platform.canvas), ctx)
    );
    const recognized = await recognizeBestCrops(crops, ctx, charactersDictionary);
    const results = validBoxes.map(({ box }, i) => ({
      text: recognized[i]?.text ?? "",
      box,
      confidence: recognized[i]?.confidence ?? 0,
    }));
    return sortByReadingOrder(results);
  }

  // Debug mode keeps the sequential path: it saves each crop to disk with
  // its per-box timing, which batching would interleave.
  const results: RecognitionResult[] = [];
  for (const { box, index } of validBoxes) {
    const result = await processBox(
      sourceCanvas,
      box,
      index,
      validBoxes.length,
      cropsDebugPath,
      charactersDictionary
    );
    if (result !== null) {
      results.push(result);
    }
  }
  return sortByReadingOrder(results);
}

/**
 * Per-line strategy: merge same-line boxes and recognize per line.
 */
export async function runLineStrategy(
  sourceCanvas: CoreCanvas,
  validBoxes: Array<{ box: Box; index: number }>,
  ctx: RecognitionContext,
  charactersDictionary?: string[]
): Promise<RecognitionResult[]> {
  const lines = groupBoxesIntoLines(validBoxes);

  type LineJob = { lineBoxes: typeof validBoxes; cropWidths: number[] | null };
  const jobs: LineJob[] = [];
  const crops: CoreCanvas[] = [];
  for (const lineBoxes of lines) {
    const first = lineBoxes[0];
    if (!first) continue;
    if (lineBoxes.length === 1) {
      crops.push(
        rotateTallCropIfNeeded(cropRegion(sourceCanvas, first.box, ctx.platform.canvas), ctx)
      );
      jobs.push({ lineBoxes, cropWidths: null });
    } else {
      const { mergedCanvas, cropWidths } = mergeLineCrop(
        sourceCanvas,
        lineBoxes,
        ctx.platform.createCanvas.bind(ctx.platform),
        ctx.platform.canvas
      );
      crops.push(mergedCanvas);
      jobs.push({ lineBoxes, cropWidths });
    }
  }

  const recognized = await recognizeCropsBatched(crops, ctx, charactersDictionary);

  const results: RecognitionResult[] = [];
  jobs.forEach((job, i) => {
    const rec = recognized[i];
    if (!rec) return;
    if (job.cropWidths === null) {
      const first = job.lineBoxes[0];
      if (first) results.push({ text: rec.text, box: first.box, confidence: rec.confidence });
    } else {
      const pieces = splitTextByPositions(rec.text, rec.positions, job.cropWidths);
      for (let i2 = 0; i2 < job.lineBoxes.length; i2++) {
        const lb = job.lineBoxes[i2];
        if (!lb) continue;
        results.push({ text: (pieces[i2] ?? "").trim(), box: lb.box, confidence: rec.confidence });
      }
    }
  });

  return sortByReadingOrder(results);
}

/**
 * Cross-line strategy: bin-pack line crops by width to minimize inference count.
 */
export async function runCrossLineStrategy(
  sourceCanvas: CoreCanvas,
  validBoxes: Array<{ box: Box; index: number }>,
  ctx: RecognitionContext,
  charactersDictionary?: string[]
): Promise<RecognitionResult[]> {
  const lines = groupBoxesIntoLines(validBoxes);
  const targetHeight = ctx.options.imageHeight ?? 48;
  const SEPARATOR_GAP = 20;

  const lineCrops: Array<{
    canvas: CoreCanvas;
    boxes: Array<{ box: Box; index: number }>;
    cropWidths: number[];
  }> = [];
  for (const lineBoxes of lines) {
    if (lineBoxes.length === 1) {
      const first = lineBoxes[0];
      if (!first) continue;
      const canvas = cropRegion(sourceCanvas, first.box, ctx.platform.canvas);
      lineCrops.push({ canvas, boxes: lineBoxes, cropWidths: [canvas.width] });
    } else {
      const { mergedCanvas, cropWidths } = mergeLineCrop(
        sourceCanvas,
        lineBoxes,
        ctx.platform.createCanvas.bind(ctx.platform),
        ctx.platform.canvas
      );
      lineCrops.push({ canvas: mergedCanvas, boxes: lineBoxes, cropWidths });
    }
  }

  const resized = lineCrops.map(({ canvas, boxes, cropWidths }, i) => {
    const ar = canvas.width / canvas.height;
    const resizedWidth = Math.max(MIN_CROP_WIDTH, Math.round(targetHeight * ar));
    return { canvas, boxes, cropWidths, resizedWidth, originalHeight: canvas.height, index: i };
  });

  const maxWidth = Math.max(...resized.map((r) => r.resizedWidth));
  const widthFactor = ctx.options.crossLineWidthFactor ?? 1.5;
  const batchTargetWidth = Math.round(maxWidth * widthFactor);

  const batches = packIntoBatches(
    resized,
    (item) => item.resizedWidth,
    batchTargetWidth,
    SEPARATOR_GAP
  );

  const results: RecognitionResult[] = [];
  for (const batch of batches) {
    const batchSorted = [...batch].sort((a, b) => a.index - b.index);
    const maxOriginalHeight = Math.max(...batchSorted.map((item) => item.originalHeight));
    const stretchedWidths = batchSorted.map((item) => {
      if (item.originalHeight >= maxOriginalHeight) return item.resizedWidth;
      const heightScale = maxOriginalHeight / item.originalHeight;
      return Math.max(MIN_CROP_WIDTH, Math.round(item.resizedWidth * heightScale));
    });

    const totalCropWidth = stretchedWidths.reduce((sum, w) => sum + w, 0);
    const totalWidth = totalCropWidth + SEPARATOR_GAP * (batchSorted.length - 1);
    const batchCanvas = ctx.platform.createCanvas(totalWidth, targetHeight);
    const bctx = batchCanvas.getContext("2d");
    bctx.fillStyle = "white";
    bctx.fillRect(0, 0, totalWidth, targetHeight);

    let offsetX = 0;
    for (let i = 0; i < batchSorted.length; i++) {
      const item = batchSorted[i];
      const drawWidth = stretchedWidths[i];
      if (item === undefined || drawWidth === undefined) continue;
      bctx.drawImage(
        item.canvas,
        0,
        0,
        item.canvas.width,
        item.canvas.height,
        offsetX,
        0,
        drawWidth,
        targetHeight
      );
      offsetX += drawWidth;
      if (i < batchSorted.length - 1) offsetX += SEPARATOR_GAP;
    }

    const {
      text: batchText,
      confidence: batchConf,
      positions,
    } = await recognizeText(batchCanvas, ctx, charactersDictionary);

    // One flat segment per source box, in batch-canvas pixels: each line's
    // cropWidths scaled to its drawn width, with the inter-line separator
    // attached to the previous line's last box.
    const flatSegments: number[] = [];
    const flatBoxes: Array<{ box: Box; index: number }> = [];
    for (let i = 0; i < batchSorted.length; i++) {
      const item = batchSorted[i];
      const drawWidth = stretchedWidths[i];
      if (!item || drawWidth === undefined) continue;
      const scale = drawWidth / item.canvas.width;
      for (let j = 0; j < item.boxes.length; j++) {
        const lb = item.boxes[j];
        if (!lb) continue;
        let w = (item.cropWidths[j] ?? 0) * scale;
        if (j === item.boxes.length - 1 && i < batchSorted.length - 1) w += SEPARATOR_GAP;
        flatSegments.push(w);
        flatBoxes.push(lb);
      }
    }

    const pieces = splitTextByPositions(batchText, positions, flatSegments);
    for (let k = 0; k < flatBoxes.length; k++) {
      const lb = flatBoxes[k];
      if (!lb) continue;
      results.push({ text: (pieces[k] ?? "").trim(), box: lb.box, confidence: batchConf });
    }
  }

  return sortByReadingOrder(results);
}
