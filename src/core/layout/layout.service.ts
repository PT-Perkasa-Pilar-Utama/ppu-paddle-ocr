// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import { clipBox, intersectionOverUnion, shareInside } from "../document/geometry.js";
import type { FloatOutput, PixelFormat } from "../document/image-tensor.js";
import { resizeRegion, takeFloatOutput, writeCanvasToTensor } from "../document/image-tensor.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

/** PP-DocLayout's classes, in the order of the model's class ids. */
export const LAYOUT_LABELS = [
  "abstract",
  "algorithm",
  "aside_text",
  "chart",
  "content",
  "display_formula",
  "doc_title",
  "figure_title",
  "footer",
  "footer_image",
  "footnote",
  "formula_number",
  "header",
  "header_image",
  "image",
  "inline_formula",
  "number",
  "paragraph_title",
  "reference",
  "reference_content",
  "seal",
  "table",
  "text",
  "vertical_text",
  "vision_footnote",
] as const;

/** What a region of the page holds. */
export type LayoutLabel = (typeof LAYOUT_LABELS)[number];

/** One region of the page. */
export type LayoutRegion = {
  label: LayoutLabel;
  /** Region in image pixels. */
  box: Box;
  /** Detection score (0-1). */
  score: number;
};

const INPUT_SIZE = 800;
const FORMAT: PixelFormat = { order: "rgb", mean: [0, 0, 0], std: [1, 1, 1] };
const MIN_SCORE = 0.5;
/** Two regions of one label merge when this share of the smaller lies in the larger. */
const CONTAINED_SHARE = 0.6;
/** Two regions of any label are the same region above this overlap. */
const DUPLICATE_IOU = 0.8;
/** Class, score, four corners and the reading-order rank; PP-DocLayoutV2 adds an eighth column. */
const MIN_COLUMNS = 7;

/** Turn the model's rows into regions in reading order, without duplicates. */
export function decodeLayout(
  output: FloatOutput,
  image: { width: number; height: number }
): LayoutRegion[] {
  const [rows = 0, columns = 0] = output.dims;
  if (output.dims.length !== 2 || columns < MIN_COLUMNS) {
    throw new Error(
      `Layout model returned [${output.dims}], expected [regions, ${MIN_COLUMNS} or more]. Use PP-DocLayoutV2 or V3.`
    );
  }

  const ranked: { region: LayoutRegion; rank: number }[] = [];
  for (let at = 0; at < rows * columns; at += columns) {
    const [id, score, x1, y1, x2, y2, rank] = output.data.subarray(at, at + MIN_COLUMNS);
    if (score < MIN_SCORE) continue;
    const label = LAYOUT_LABELS[Math.round(id)];
    if (label === undefined) throw new Error(`Layout model returned unknown class ${id}.`);
    const box = clipBox({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 }, image);
    if (box) ranked.push({ region: { label, box, score }, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return dropDuplicates(ranked.map((entry) => entry.region));
}

function dropDuplicates(regions: readonly LayoutRegion[]): LayoutRegion[] {
  const dropped = new Set<LayoutRegion>();
  for (const [i, a] of regions.entries()) {
    for (const b of regions.slice(i + 1)) {
      if (dropped.has(a)) break;
      if (dropped.has(b)) continue;
      const [small, large] =
        a.box.width * a.box.height < b.box.width * b.box.height ? [a, b] : [b, a];
      if (a.label === b.label && shareInside(small.box, large.box) > CONTAINED_SHARE) {
        dropped.add(small);
      } else if (intersectionOverUnion(a.box, b.box) > DUPLICATE_IOU) {
        dropped.add(a.score < b.score ? a : b);
      }
    }
  }
  return regions.filter((region) => !dropped.has(region));
}

/** Finds the regions of a page and their reading order with PP-DocLayout. */
export class LayoutService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  /** Regions of the page, in reading order. */
  public async run(canvas: CoreCanvas): Promise<LayoutRegion[]> {
    const { width, height } = canvas;
    const whole = { x: 0, y: 0, width, height };
    const resized = resizeRegion(this.platform, canvas, whole, INPUT_SIZE, INPUT_SIZE);
    const pixels = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
    writeCanvasToTensor(resized, FORMAT, pixels, INPUT_SIZE, INPUT_SIZE);

    const { Tensor } = this.platform.ort;
    const feeds = {
      image: new Tensor("float32", pixels, [1, 3, INPUT_SIZE, INPUT_SIZE]),
      im_shape: new Tensor("float32", Float32Array.of(INPUT_SIZE, INPUT_SIZE), [1, 2]),
      scale_factor: new Tensor(
        "float32",
        Float32Array.of(INPUT_SIZE / height, INPUT_SIZE / width),
        [1, 2]
      ),
    };
    try {
      // V3 also returns a 200x200 mask per region; only the rows are fetched.
      const rows = this.session.outputNames[0];
      if (rows === undefined) throw new Error("Layout model declares no output.");
      const results = await this.session.run(feeds, [rows]);
      return decodeLayout(takeFloatOutput(results, rows, "Layout"), { width, height });
    } finally {
      for (const tensor of Object.values(feeds)) tensor.dispose();
    }
  }
}
