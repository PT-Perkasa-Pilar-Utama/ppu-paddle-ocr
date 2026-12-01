// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box } from "../../interface.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

/** A whole number of quarter turns, in degrees counter-clockwise. */
export type QuarterTurn = 0 | 90 | 180 | 270;

/** The quarter turns in the order PaddleOCR's page classifier scores them. */
export const QUARTER_TURNS: readonly QuarterTurn[] = [0, 90, 180, 270];

/** The turn that equals turning by `a`, then by `b`. */
export function addTurns(a: QuarterTurn, b: QuarterTurn): QuarterTurn {
  return QUARTER_TURNS[((a + b) / 90) % 4];
}

/** Draw `canvas` turned counter-clockwise; a turn of 0 returns the input itself. */
export function rotateCanvas(
  platform: PlatformProvider,
  canvas: CoreCanvas,
  turn: QuarterTurn
): CoreCanvas {
  if (turn === 0) return canvas;
  const { width, height } = canvas;
  const rotated =
    turn === 180 ? platform.createCanvas(width, height) : platform.createCanvas(height, width);
  const ctx = rotated.getContext("2d");
  if (turn === 90) ctx.translate(0, width);
  else if (turn === 180) ctx.translate(width, height);
  else ctx.translate(height, 0);
  // Canvas angles grow clockwise, so a counter-clockwise turn is negative.
  ctx.rotate((-turn * Math.PI) / 180);
  ctx.drawImage(canvas, 0, 0);
  return rotated;
}

/**
 * Move a box found on a turned image back to the image before the turn.
 *
 * @param source - Size of the image before the turn.
 */
export function boxBeforeTurn(
  box: Box,
  turn: QuarterTurn,
  source: { width: number; height: number }
): Box {
  switch (turn) {
    case 0:
      return box;
    case 90:
      return {
        x: source.width - (box.y + box.height),
        y: box.x,
        width: box.height,
        height: box.width,
      };
    case 180:
      return {
        x: source.width - (box.x + box.width),
        y: source.height - (box.y + box.height),
        width: box.width,
        height: box.height,
      };
    case 270:
      return {
        x: box.y,
        y: source.height - (box.x + box.width),
        width: box.height,
        height: box.width,
      };
  }
}
