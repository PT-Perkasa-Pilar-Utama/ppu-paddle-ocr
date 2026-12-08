// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { UnwarpingOptions } from "../../interface.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import {
  affineFromGrid,
  affineGrid,
  ARBDR_VIEW,
  composeReflected,
  gridToPhoto,
  gridView,
  isFiniteGrid,
  resizedView,
} from "./arbdr-geometry.js";
import type { PixelSize, UnwarpSkipReason } from "./grid.js";
import { gridDefect, gridDistortion } from "./grid.js";
import { paperColour, remapImage } from "./remap.js";
import { buildWorkCanvas, canvasOf, predictGrid } from "./steps.js";
import type { PageUnwarper, UnwarpResult } from "./unwarping.service.js";
import { UnwarpMapping } from "./unwarping.service.js";

/**
 * Below this bend, in degrees, the page counts as flat. The bend is C-Net's
 * grid in the view, where scale, rotation and framing are already removed.
 * It measured a median of 0.73 on 86 flat Benchmars pages and 0.71 on 175 flat
 * OmniDocBench pages, with 4 of the 261 above 2, against 3.92 on 130 DocUNet
 * photos, 112 of them above 2 (issue #183).
 */
const FLAT_BEND_LIMIT = 2;

/** ArbDR's three stages: L-Net finds the page, C-Net its bend, F-Net one correction. */
export type ArbdrSessions = {
  lnet: InferenceSession;
  cnet: InferenceSession;
  fnet: InferenceSession;
};

/**
 * Flattens a photographed page with ArbDR in its fast mode: one F-Net step.
 * The bend after C-Net decides whether the page needs flattening, so a flat
 * page costs two of the three model runs and no redraw.
 */
export class ArbdrUnwarpingService implements PageUnwarper {
  private readonly flatLimit: number;
  private readonly skipLandscape: boolean;

  public constructor(
    private readonly platform: PlatformProvider,
    private readonly sessions: ArbdrSessions,
    options: Pick<UnwarpingOptions, "flatLimitDegrees" | "skipLandscape"> = {}
  ) {
    const { flatLimitDegrees = FLAT_BEND_LIMIT, skipLandscape = false } = options;
    if (!Number.isFinite(flatLimitDegrees) || flatLimitDegrees < 0) {
      throw new Error(
        `unwarping.flatLimitDegrees must be a number of 0 or more, got ${flatLimitDegrees}.`
      );
    }
    this.flatLimit = flatLimitDegrees;
    this.skipLandscape = skipLandscape;
  }

  /**
   * Flatten the page in `canvas`. It is redrawn at the size of its working
   * copy, as ArbDR redraws at the photo's own size.
   *
   * @param maxSideLength - Longest side, in pixels, of the copy the page is
   *   read and redrawn from; omit it to keep the input's full resolution.
   */
  public async run(canvas: CoreCanvas, maxSideLength?: number): Promise<UnwarpResult> {
    const source: PixelSize = { width: canvas.width, height: canvas.height };
    if (this.skipLandscape && source.width > source.height) {
      return skipped(canvas, "landscape", null);
    }
    const work = buildWorkCanvas(this.platform, canvas, maxSideLength);
    const size: PixelSize = { width: work.width, height: work.height };
    const rgba = work.getContext("2d").getImageData(0, 0, size.width, size.height).data;
    const { lnet, cnet, fnet } = this.sessions;

    // Stage 1: where the page is, as an affine map into the view.
    const affine = affineFromGrid(await predictGrid(this.platform, lnet, resizedView(rgba, size)));
    // A blank image gives L-Net nothing to find, and the fit nothing to solve.
    if (!affine.every(Number.isFinite)) return skipped(canvas, "out-of-frame", null);

    // Stage 2: the bend, in the view.
    const bent = await predictGrid(this.platform, cnet, gridView(rgba, size, affineGrid(affine)));
    const bend = gridDistortion(bent, ARBDR_VIEW);
    if (!Number.isFinite(bend)) return skipped(canvas, "out-of-frame", null);
    if (bend < this.flatLimit) return skipped(canvas, "flat", bend);

    // Stage 3: one correction on the page flattened so far.
    const coarse = gridToPhoto(bent, affine);
    const step = await predictGrid(this.platform, fnet, gridView(rgba, size, coarse));
    const grid = composeReflected(coarse, step);
    if (!isFiniteGrid(grid)) return skipped(canvas, "out-of-frame", bend);
    const defect = gridDefect(grid);
    if (defect) return skipped(canvas, defect, bend);

    const pixels = remapImage(rgba, size, grid, size, paperColour(rgba, size, grid));
    return {
      status: "unwarped",
      canvas: canvasOf(this.platform, pixels, size),
      mapping: new UnwarpMapping(grid, size, source),
      distortion: bend,
    };
  }

  public async release(): Promise<void> {
    const { lnet, cnet, fnet } = this.sessions;
    await Promise.all([lnet.release(), cnet.release(), fnet.release()]);
  }
}

function skipped(
  canvas: CoreCanvas,
  reason: UnwarpSkipReason,
  distortion: number | null
): UnwarpResult {
  return { status: "skipped", reason, canvas, distortion };
}
