// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Contours, cv } from "ppu-ocv";
import type { Box } from "../../interface.js";

/** New pixel dimensions plus the scale ratio that produced them. */
export type ResizeDimensions = { width: number; height: number; ratio: number };

/**
 * Resolves the effective detection size cap for an input image.
 *
 * `"auto"` scales the cap with the input - `clamp(0.75 * longestSide, 960,
 * 1920)` - so inputs up to ~1280px behave exactly like the proven fixed 960
 * (a slight downscale also denoises busy backgrounds for the tiny detector),
 * while large photos keep enough pixels for small text instead of being
 * crushed to a fraction of their size.
 */
export function resolveMaxSideLength(maxSideLength: number | "auto", longestSide: number): number {
  if (maxSideLength !== "auto") return maxSideLength;
  return Math.min(1920, Math.max(960, Math.round((longestSide * 0.75) / 32) * 32));
}

/**
 * Calculates resize dimensions keeping the longest side at or below `maxSideLength`.
 *
 * Returns the new dimensions and the scale ratio applied.
 */
export function calculateResizeDimensions(
  originalWidth: number,
  originalHeight: number,
  maxSideLength: number
): ResizeDimensions {
  let resizeW = originalWidth;
  let resizeH = originalHeight;
  let ratio = 1.0;

  if (Math.max(resizeH, resizeW) > maxSideLength) {
    ratio = maxSideLength / (resizeH > resizeW ? resizeH : resizeW);
    resizeW = Math.round(resizeW * ratio);
    resizeH = Math.round(resizeH * ratio);
  }

  return { width: resizeW, height: resizeH, ratio };
}

/**
 * A box at least this many times taller than wide is a vertical line of text
 * (upstream PaddleOCR's convention for rotating crops).
 */
export const VERTICAL_LINE_RATIO = 1.5;

/** Which way a line of text runs. */
export type LineDirection = "horizontal" | "vertical";

/**
 * A padded box with its direction, decided on the box before padding. Later
 * steps read the direction here: padding with the caller's values, or
 * clamped at the image edge, can leave a horizontal box as tall as a
 * vertical one.
 */
export type ResolvedLine = { box: Box; direction: LineDirection };

/**
 * A tall box that shape cannot decide: a column of two characters and a
 * lone "1" have the same shape. `box` is padded as horizontal text, as
 * detect() returns it, and `verticalBox` as a vertical line. Recognition
 * reads the vertical crop to decide.
 */
export type AmbiguousLine = { box: Box; direction: "ambiguous"; verticalBox: Box };

/** A line as detection finds it. */
export type DetectedLine = ResolvedLine | AmbiguousLine;

/**
 * A page holds more than this share of its text area in vertical lines when
 * it is set vertically, as Japanese and Chinese often are.
 */
const VERTICAL_PAGE_SHARE = 0.5;

/**
 * A vertical page has at least this many vertical lines. One tall box can be
 * a single letter: an image of "i" alone read as "1" when its box was taken
 * for a vertical line.
 */
const MIN_VERTICAL_LINES = 3;

/**
 * A box at least this many times taller than wide is a vertical line on any
 * page, beside horizontal text or alone. Unpadded detector boxes of lone
 * glyphs (i, 1, l, I, !, |, j, t, f in five fonts at 16 to 96 px) were at
 * most 3.58 times taller than wide; columns of three or more CJK characters
 * were at least 4.64.
 *
 * ponytail: a lone column of two characters (2.7 to 3.0) is still padded as
 * horizontal text and lost, because glyphs reach that shape too.
 */
const COLUMN_RATIO = 4;

function isTall(rect: Box): boolean {
  return rect.height >= VERTICAL_LINE_RATIO * rect.width;
}

/**
 * The direction of each line by the page alone: on a vertical page, tall
 * boxes are vertical lines, and elsewhere every box is horizontal. The
 * document pipeline uses it on any boxes, including a PDF text layer's tight
 * word boxes, where a one-letter word is as tall as a column.
 */
export function lineDirections(rects: readonly Box[]): LineDirection[] {
  const verticalPage = isVerticalPage(rects);
  return rects.map((rect) => (verticalPage && isTall(rect) ? "vertical" : "horizontal"));
}

/**
 * The direction of each unpadded detector box, which decides its padding:
 * {@link lineDirections}, and on any page a box {@link COLUMN_RATIO} times
 * taller than wide. The detector's own box expansion keeps a lone glyph
 * under that shape, which a PDF's tight word boxes do not.
 */
export function paddingDirections(rects: readonly Box[]): LineDirection[] {
  const directions = lineDirections(rects);
  return rects.map((rect, i) =>
    directions[i] === "vertical" || (isTall(rect) && rect.height >= COLUMN_RATIO * rect.width)
      ? "vertical"
      : "horizontal"
  );
}

/**
 * Whether the lines are those of a vertical page: at least
 * {@link MIN_VERTICAL_LINES} tall boxes, holding most of the text area.
 */
function isVerticalPage(rects: readonly Box[]): boolean {
  const area = (rect: Box): number => rect.width * rect.height;
  const total = rects.reduce((sum, rect) => sum + area(rect), 0);
  const tallRects = rects.filter(isTall);
  const tall = tallRects.reduce((sum, rect) => sum + area(rect), 0);
  return tallRects.length >= MIN_VERTICAL_LINES && total > 0 && tall / total > VERTICAL_PAGE_SHARE;
}

/**
 * Lines in reading order: horizontal lines from the top, each left to right,
 * then the vertical lines as columns from the right, as vertical Japanese
 * and Chinese are read.
 */
export function inReadingOrder<T extends { box: Box; direction: DetectedLine["direction"] }>(
  items: readonly T[]
): T[] {
  const across = items.filter((item) => item.direction !== "vertical");
  const columns = items.filter((item) => item.direction === "vertical");
  return [
    ...[...across].sort((a, b) =>
      // Items whose tops differ by less than a quarter of their summed heights share a line.
      Math.abs(a.box.y - b.box.y) < (a.box.height + b.box.height) / 4
        ? a.box.x - b.box.x
        : a.box.y - b.box.y
    ),
    ...[...columns].sort(byColumnFromRight),
  ];
}

/** Orders vertical lines as columns from the right, as vertical Japanese and Chinese are read. */
export function byColumnFromRight(a: { box: Box }, b: { box: Box }): number {
  return b.box.x + b.box.width - (a.box.x + a.box.width) || a.box.y - b.box.y;
}

/**
 * Expands a bounding rect by padding derived from its text height, clamped to
 * canvas bounds. A vertical line's text height is its width, and its padding
 * along the line is the horizontal padding.
 */
export function applyPaddingToRect(
  rect: Box,
  maxWidth: number,
  maxHeight: number,
  paddingVertical: number,
  paddingHorizontal: number,
  direction: LineDirection = "horizontal"
): Box {
  const vertical = direction === "vertical";
  const textHeight = vertical ? rect.width : rect.height;
  const verticalPadding = Math.round(textHeight * (vertical ? paddingHorizontal : paddingVertical));
  const horizontalPadding = Math.round(
    textHeight * (vertical ? paddingVertical : paddingHorizontal)
  );

  let x = rect.x - horizontalPadding;
  let y = rect.y - verticalPadding;

  x = Math.max(0, x);
  y = Math.max(0, y);

  const rightEdge = Math.min(maxWidth, rect.x + rect.width + horizontalPadding);
  const bottomEdge = Math.min(maxHeight, rect.y + rect.height + verticalPadding);
  const width = rightEdge - x;
  const height = bottomEdge - y;

  return { x, y, width, height };
}

/**
 * Maps a rect from the resized/padded tensor space back to original image coordinates.
 */
export function convertToOriginalCoordinates(
  rect: Box,
  resizeRatio: number,
  originalWidth: number,
  originalHeight: number
): Box {
  const scaledX = rect.x / resizeRatio;
  const scaledY = rect.y / resizeRatio;
  const scaledWidth = rect.width / resizeRatio;
  const scaledHeight = rect.height / resizeRatio;

  const x = Math.max(0, Math.round(scaledX));
  const y = Math.max(0, Math.round(scaledY));
  const width = Math.min(originalWidth - x, Math.round(scaledWidth));
  const height = Math.min(originalHeight - y, Math.round(scaledHeight));

  return { x, y, width, height };
}

/**
 * Pads boxes found on the detection map, each by its line direction, and maps
 * them to the original image. Boxes of 5 pixels or less on a side are dropped.
 */
function padAndMap(
  rects: readonly Box[],
  width: number,
  height: number,
  paddingVertical: number,
  paddingHorizontal: number,
  toOriginal: (padded: Box) => Box
): DetectedLine[] {
  const directions = paddingDirections(rects);
  const pad = (rect: Box, direction: LineDirection): Box =>
    toOriginal(
      applyPaddingToRect(rect, width, height, paddingVertical, paddingHorizontal, direction)
    );
  const isKept = (box: Box): boolean => box.width > 5 && box.height > 5;
  return rects
    .map((rect, i): DetectedLine => {
      const direction = directions[i] ?? "horizontal";
      const box = pad(rect, direction);
      if (direction === "vertical" || !isTall(rect)) return { box, direction };
      const verticalBox = pad(rect, "vertical");
      return isKept(verticalBox)
        ? { box, direction: "ambiguous", verticalBox }
        : { box, direction: "horizontal" };
    })
    .filter(({ box }) => isKept(box));
}

/**
 * Lines for boxes that carry no direction, such as the document pipeline's:
 * the page rule ({@link lineDirections}) decides.
 */
export function pageLines(boxes: readonly Box[]): ResolvedLine[] {
  const directions = lineDirections(boxes);
  return boxes.map((box, i) => ({ box, direction: directions[i] ?? "horizontal" }));
}

/**
 * Iterates OpenCV contours and converts each to a padded, coordinate-mapped `Box`.
 */
export function extractBoxesFromContours(
  contours: Contours,
  width: number,
  height: number,
  resizeRatio: number,
  originalWidth: number,
  originalHeight: number,
  minBoxArea: number,
  paddingVertical: number,
  paddingHorizontal: number
): DetectedLine[] {
  const rects: Box[] = [];

  // iterate() hands out a new cv.Mat per contour that neither the GC nor
  // contours.destroy() frees, so each one is deleted here. Without this the
  // OpenCV WASM heap fills after a few thousand pages (issue #163).
  contours.iterate((contour: cv.Mat) => {
    try {
      const rect = contours.getRect(contour);
      if (rect.width * rect.height > minBoxArea) rects.push(rect);
    } finally {
      contour.delete();
    }
  });

  return padAndMap(rects, width, height, paddingVertical, paddingHorizontal, (padded) =>
    convertToOriginalCoordinates(padded, resizeRatio, originalWidth, originalHeight)
  );
}

/**
 * Converts the unpadded region bboxes from `findRegions`, on the detection
 * map, into padded `Box` objects on the original image.
 */
export function extractBoxesFromRegions(
  regions: Array<{ bbox: { x0: number; y0: number; x1: number; y1: number } }>,
  width: number,
  height: number,
  resizeRatio: number,
  originalWidth: number,
  originalHeight: number,
  paddingVertical: number,
  paddingHorizontal: number
): DetectedLine[] {
  const rects = regions.map(({ bbox }) => ({
    x: bbox.x0,
    y: bbox.y0,
    width: bbox.x1 - bbox.x0,
    height: bbox.y1 - bbox.y0,
  }));
  // Corners are scaled and rounded as findRegions did when it padded, so
  // boxes stay where they were.
  const scale = 1 / resizeRatio;
  return padAndMap(rects, width, height, paddingVertical, paddingHorizontal, (padded) => {
    const x = Math.max(0, Math.round(padded.x * scale));
    const y = Math.max(0, Math.round(padded.y * scale));
    const x1 = Math.min(originalWidth, Math.round((padded.x + padded.width) * scale));
    const y1 = Math.min(originalHeight, Math.round((padded.y + padded.height) * scale));
    return { x, y, width: x1 - x, height: y1 - y };
  });
}

/**
 * Scales a box's coordinates and dimensions by `ratio`, rounding to whole pixels.
 *
 * Width/height clamp to a 1px floor: an aggressive `maxCropSourceSideLength`
 * on a very large source (e.g. 300 on a 10000px scan, ratio 0.03) can round a
 * thin box to zero, and a zero-size crop throws inside the strategy - which
 * `run()`'s catch-all would turn into an empty result for the whole image.
 */
export function scaleBox(box: Box, ratio: number): Box {
  return {
    x: Math.round(box.x * ratio),
    y: Math.round(box.y * ratio),
    width: Math.max(1, Math.round(box.width * ratio)),
    height: Math.max(1, Math.round(box.height * ratio)),
  };
}

/** A line with its boxes scaled to the crop source. */
export function scaleLine<T extends DetectedLine>(line: T, ratio: number): T {
  return line.direction === "ambiguous"
    ? { ...line, box: scaleBox(line.box, ratio), verticalBox: scaleBox(line.verticalBox, ratio) }
    : { ...line, box: scaleBox(line.box, ratio) };
}
