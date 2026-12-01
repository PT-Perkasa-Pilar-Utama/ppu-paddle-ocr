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

const INPUT_SIZE = 488;
const FORMAT: PixelFormat = { order: "bgr", mean: IMAGENET_MEAN, std: IMAGENET_STD };

/** Reads the rows, columns and spans of a table with SLANet_plus. */
export class TableService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  /** Structure of the table in `region`, with cell boxes in the pixels of `canvas`. */
  public async run(canvas: CoreCanvas, region: Box): Promise<TableStructure> {
    const longSide = Math.max(region.width, region.height);
    const scale = INPUT_SIZE / longSide;
    const width = Math.max(1, Math.round(region.width * scale));
    const height = Math.max(1, Math.round(region.height * scale));
    const resized = resizeRegion(this.platform, canvas, region, width, height);
    const tensor = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
    writeCanvasToTensor(resized, FORMAT, tensor, INPUT_SIZE, INPUT_SIZE);

    const results = await runImageBatch(
      this.platform,
      this.session,
      tensor,
      [1, 3, INPUT_SIZE, INPUT_SIZE],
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
