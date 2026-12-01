// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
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
import type { QuarterTurn } from "./rotate.js";
import { QUARTER_TURNS, rotateCanvas } from "./rotate.js";

const FORMAT: PixelFormat = { order: "rgb", mean: IMAGENET_MEAN, std: IMAGENET_STD };

/** The page classifier sees the middle 224 px of a page whose short side is 256 px. */
const PAGE_SHORT_SIDE = 256;
const PAGE_INPUT = 224;

const LINE_WIDTH = 160;
const LINE_HEIGHT = 80;
/** Lines classified per inference. */
const LINE_BATCH = 16;
/** Class index of an upside-down line. */
const UPSIDE_DOWN = 1;

/** A line may be upside down from this score on; reading it both ways decides. */
const SUSPECT_SCORE = 0.5;

/** The turn that makes a page upright, and the classifier's score for it. */
export type PageOrientation = {
  /** Degrees counter-clockwise to turn the page. */
  turn: QuarterTurn;
  /** Classifier score (0-1). */
  score: number;
};

/** Finds the quarter turn that makes a page upright. */
export class PageOrientationService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  public async classify(canvas: CoreCanvas): Promise<PageOrientation> {
    const side = (Math.min(canvas.width, canvas.height) * PAGE_INPUT) / PAGE_SHORT_SIDE;
    const middle = {
      x: (canvas.width - side) / 2,
      y: (canvas.height - side) / 2,
      width: side,
      height: side,
    };
    const input = resizeRegion(this.platform, canvas, middle, PAGE_INPUT, PAGE_INPUT);
    const tensor = new Float32Array(3 * PAGE_INPUT * PAGE_INPUT);
    writeCanvasToTensor(input, FORMAT, tensor, PAGE_INPUT, PAGE_INPUT);

    const results = await runImageBatch(
      this.platform,
      this.session,
      tensor,
      [1, 3, PAGE_INPUT, PAGE_INPUT],
      "Page orientation"
    );
    const scores = takeFloatOutput(results, this.session.outputNames[0], "Page orientation").data;
    if (scores.length !== QUARTER_TURNS.length) {
      throw new Error(`Page orientation model returned ${scores.length} scores, expected 4.`);
    }
    let best = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
    return { turn: QUARTER_TURNS[best], score: scores[best] };
  }
}

/**
 * Finds text lines that may be upside down.
 *
 * The classifier alone cannot decide: it scored upright Thai lines 0.98
 * upside down, so no threshold separates them from turned lines. The caller
 * reads a suspect line both ways and keeps the more confident reading.
 */
export class TextlineOrientationService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  /** Each suspect crop turned by 180 degrees and null for the others, aligned with `crops`. */
  public async alternates(crops: readonly CoreCanvas[]): Promise<(CoreCanvas | null)[]> {
    const result: (CoreCanvas | null)[] = [];
    for (let start = 0; start < crops.length; start += LINE_BATCH) {
      const batch = crops.slice(start, start + LINE_BATCH);
      const scores = await this.scoreBatch(batch);
      batch.forEach((crop, i) => {
        const suspect = scores[i * 2 + UPSIDE_DOWN] >= SUSPECT_SCORE;
        result.push(suspect ? rotateCanvas(this.platform, crop, 180) : null);
      });
    }
    return result;
  }

  private async scoreBatch(crops: readonly CoreCanvas[]): Promise<Float32Array> {
    const tensor = new Float32Array(crops.length * 3 * LINE_WIDTH * LINE_HEIGHT);
    crops.forEach((crop, i) => {
      const whole = { x: 0, y: 0, width: crop.width, height: crop.height };
      const input = resizeRegion(this.platform, crop, whole, LINE_WIDTH, LINE_HEIGHT);
      writeCanvasToTensor(input, FORMAT, tensor, LINE_WIDTH, LINE_HEIGHT, i);
    });
    const results = await runImageBatch(
      this.platform,
      this.session,
      tensor,
      [crops.length, 3, LINE_HEIGHT, LINE_WIDTH],
      "Text line orientation"
    );
    const scores = takeFloatOutput(
      results,
      this.session.outputNames[0],
      "Text line orientation"
    ).data;
    if (scores.length !== crops.length * 2) {
      throw new Error(
        `Text line orientation model returned ${scores.length} scores for ${crops.length} lines.`
      );
    }
    return scores;
  }
}
