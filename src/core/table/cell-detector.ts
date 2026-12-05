// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import { intersectionOverUnion } from "../document/geometry.js";
import type { FloatOutput } from "../document/image-tensor.js";
import { runPaddleDetector } from "../document/paddle-detector.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

const INPUT_SIZE = 640;
/** Class, score and four corners. */
const COLUMNS = 6;
/** Both limits are PaddleX's. */
const MIN_SCORE = 0.3;
const MAX_OVERLAP = 0.3;

/** Turn the model's rows into cell boxes, without a box that overlaps a surer one. */
export function decodeCellBoxes(output: FloatOutput): Box[] {
  const [rows = 0, columns = 0] = output.dims;
  if (output.dims.length !== 2 || columns !== COLUMNS) {
    throw new Error(
      `Table cell model returned [${output.dims}], expected [cells, ${COLUMNS}]. Use an RT-DETR-L table_cell_det model.`
    );
  }
  const found: { box: Box; score: number }[] = [];
  for (let at = 0; at < rows * columns; at += columns) {
    const [, score, x1, y1, x2, y2] = output.data.subarray(at, at + columns);
    if (score < MIN_SCORE) continue;
    found.push({ score, box: { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } });
  }
  const kept: Box[] = [];
  for (const { box } of found.sort((a, b) => b.score - a.score)) {
    if (kept.every((other) => intersectionOverUnion(other, box) <= MAX_OVERLAP)) kept.push(box);
  }
  return kept;
}

/** Finds the cells of a table, at most 300, with an RT-DETR-L table_cell_det model. */
export class TableCellDetector {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  /** Boxes of the cells in `region`, in the pixels of `canvas`. */
  public async run(canvas: CoreCanvas, region: Box): Promise<Box[]> {
    const { rows } = await runPaddleDetector(
      this.platform,
      this.session,
      canvas,
      region,
      INPUT_SIZE,
      "Table cell"
    );
    return decodeCellBoxes(rows).map((box) => ({
      ...box,
      x: box.x + region.x,
      y: box.y + region.y,
    }));
  }
}
