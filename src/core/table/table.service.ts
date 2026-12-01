// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { PixelFormat } from "../document/image-tensor.js";
import {
  IMAGENET_MEAN,
  IMAGENET_STD,
  resizeRegion,
  runImageBatch,
  takeFloatOutput,
  writeCanvasToTensor,
} from "../document/image-tensor.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { TableStructure } from "./structure.js";
import { decodeTableStructure } from "./structure.js";

/** Input size of SLANet and SLANet_plus, in pixels. */
export const SLANET_SIZE = 488;
/** Input size of SLANeXt, in pixels. */
export const SLANEXT_SIZE = 512;
const FORMAT: PixelFormat = { order: "bgr", mean: IMAGENET_MEAN, std: IMAGENET_STD };

/** Reads the structure of a table. */
export type TableReader = {
  /** Structure of the table in `region`, with cell boxes in the pixels of `canvas`. */
  run: (canvas: CoreCanvas, region: Box) => Promise<TableStructure>;
};

/** Reads the rows, columns and spans of a table with a SLANet model. */
export class TableService implements TableReader {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession,
    private readonly inputSize: number
  ) {}

  public async run(canvas: CoreCanvas, region: Box): Promise<TableStructure> {
    const { inputSize } = this;
    const longSide = Math.max(region.width, region.height);
    const scale = inputSize / longSide;
    const width = Math.max(1, Math.round(region.width * scale));
    const height = Math.max(1, Math.round(region.height * scale));
    const resized = resizeRegion(this.platform, canvas, region, width, height);
    const tensor = new Float32Array(3 * inputSize * inputSize);
    writeCanvasToTensor(resized, FORMAT, tensor, inputSize, inputSize);

    const results = await runImageBatch(
      this.platform,
      this.session,
      tensor,
      [1, 3, inputSize, inputSize],
      "Table"
    );
    const [cornersName, scoresName] = this.session.outputNames;
    const structure = decodeTableStructure(
      takeFloatOutput(results, cornersName, "Table"),
      takeFloatOutput(results, scoresName, "Table"),
      longSide
    );
    return {
      ...structure,
      cells: structure.cells.map((cell) => ({
        ...cell,
        box: { ...cell.box, x: cell.box.x + region.x, y: cell.box.y + region.y },
      })),
    };
  }
}
