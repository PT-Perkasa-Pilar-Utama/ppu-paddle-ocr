// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import { clipBox, unionBox } from "../document/geometry.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

/** Longest side of the copy the tilt is measured on, in pixels. */
const MEASURE_SIDE = 1000;
/** Largest tilt looked for, in degrees. */
const MAX_TILT = 45;
const COARSE_STEP = 1;
/** Each pass searches around the best angle so far with a smaller step. */
const FINE_STEPS: readonly number[] = [0.2, 0.05];
/** Pixel pairs that differ by more than this, of 255, are an edge of ink. */
const EDGE_CONTRAST = 40;
/** With fewer edges the page is too empty to measure. */
const MIN_EDGES = 200;

type Size = { width: number; height: number };

/** Places where ink starts or ends going down the page, relative to its middle. */
type Edges = { x: Float32Array; y: Float32Array };

function findEdges(rgba: Uint8ClampedArray, { width, height }: Size): Edges {
  const x: number[] = [];
  const y: number[] = [];
  // Green carries most of the brightness and avoids a grey conversion.
  for (let row = 0; row + 1 < height; row++) {
    for (let column = 0; column < width; column++) {
      const at = (row * width + column) * 4 + 1;
      if (Math.abs(rgba[at] - rgba[at + width * 4]) > EDGE_CONTRAST) {
        x.push(column - width / 2);
        y.push(row - height / 2);
      }
    }
  }
  return { x: Float32Array.from(x), y: Float32Array.from(y) };
}

/**
 * How well edges line up in rows after a turn. Text lines have sharp tops and
 * baselines, so the right angle puts many edges in a few rows.
 */
function rowSharpness(edges: Edges, degrees: number, rows: Float64Array): number {
  const radians = (degrees * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const middle = rows.length / 2;
  rows.fill(0);
  for (let i = 0; i < edges.x.length; i++) {
    rows[Math.floor(middle - edges.x[i] * sin + edges.y[i] * cos)]++;
  }
  let sum = 0;
  for (const count of rows) sum += count * count;
  return sum;
}

/** A measured tilt, and how clear it is. */
export type SkewMeasurement = {
  /** Degrees clockwise the text is tilted, from -45 to 45. */
  degrees: number;
  /** Row sharpness at that angle over the sharpness when left alone (1 or more). */
  gain: number;
};

/** Measure how far the text lines of a page are from level. */
export function measureSkew(platform: PlatformProvider, canvas: CoreCanvas): SkewMeasurement {
  const scale = Math.min(1, MEASURE_SIDE / Math.max(canvas.width, canvas.height));
  const size = {
    width: Math.max(1, Math.round(canvas.width * scale)),
    height: Math.max(1, Math.round(canvas.height * scale)),
  };
  const copy = platform.createCanvas(size.width, size.height);
  const ctx = copy.getContext("2d");
  ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, size.width, size.height);
  const edges = findEdges(ctx.getImageData(0, 0, size.width, size.height).data, size);
  if (edges.x.length < MIN_EDGES) return { degrees: 0, gain: 1 };

  const rows = new Float64Array(Math.ceil(Math.hypot(size.width, size.height)) + 2);
  const level = rowSharpness(edges, 0, rows);
  let best = 0;
  let bestSharpness = level;
  const search = (from: number, to: number, step: number): void => {
    for (let angle = from; angle <= to; angle += step) {
      const sharpness = rowSharpness(edges, angle, rows);
      if (sharpness > bestSharpness) [best, bestSharpness] = [angle, sharpness];
    }
  };
  search(-MAX_TILT, MAX_TILT, COARSE_STEP);
  let range = COARSE_STEP;
  for (const step of FINE_STEPS) {
    search(best - range, best + range, step);
    range = step;
  }
  return { degrees: best, gain: bestSharpness / level };
}

/** A straightened page, and the way back to the page before. */
export type StraightenedPage = { canvas: CoreCanvas; boxToSource: (box: Box) => Box };

/** Turn a page counter-clockwise by `degrees`, on a canvas that holds all of it. */
export function straighten(
  platform: PlatformProvider,
  canvas: CoreCanvas,
  degrees: number,
  background: string
): StraightenedPage {
  const radians = (degrees * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const source: Size = { width: canvas.width, height: canvas.height };
  const width = Math.ceil(source.width * cos + source.height * Math.abs(sin));
  const height = Math.ceil(source.width * Math.abs(sin) + source.height * cos);

  const turned = platform.createCanvas(width, height);
  const ctx = turned.getContext("2d");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-radians);
  ctx.drawImage(canvas, -source.width / 2, -source.height / 2);

  const toSource = (x: number, y: number): Box => {
    const dx = x - width / 2;
    const dy = y - height / 2;
    return {
      x: dx * cos - dy * sin + source.width / 2,
      y: dx * sin + dy * cos + source.height / 2,
      width: 0,
      height: 0,
    };
  };
  return {
    canvas: turned,
    boxToSource: (box) => {
      const outline = unionBox([
        toSource(box.x, box.y),
        toSource(box.x + box.width, box.y),
        toSource(box.x, box.y + box.height),
        toSource(box.x + box.width, box.y + box.height),
      ]);
      return clipBox(outline, source) ?? { x: 0, y: 0, width: 0, height: 0 };
    },
  };
}
