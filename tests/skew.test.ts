// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { CoreCanvas } from "../src/core/platform.js";
import { addTurns } from "../src/core/orientation/rotate.js";
import { measureSkew, straighten } from "../src/core/orientation/skew.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const platform = new NodePlatformProvider();

function blank(width: number, height: number): CoreCanvas {
  const canvas = platform.createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000000";
  return canvas;
}

/** A page of bars where text lines would be. */
function linedPage(): CoreCanvas {
  const canvas = blank(600, 800);
  const ctx = canvas.getContext("2d");
  for (let y = 80; y < 720; y += 30) ctx.fillRect(60, y, 480 - (y % 7) * 20, 12);
  return canvas;
}

describe("page tilt", () => {
  test.each([-44, -20, -3, 0, 3, 20, 44])("measures a tilt of %i degrees", (degrees) => {
    const tilted = straighten(platform, linedPage(), -degrees, "#ffffff").canvas;
    expect(Math.abs(measureSkew(platform, tilted).degrees - degrees)).toBeLessThan(0.3);
  });

  test("reports no tilt for a page with nothing on it", () => {
    expect(measureSkew(platform, blank(300, 300))).toEqual({ degrees: 0, gain: 1 });
  });

  test.each([-30, 12, 45])("a point keeps its place when turned by %i degrees", (degrees) => {
    const canvas = blank(400, 300);
    canvas.getContext("2d").fillRect(100, 60, 4, 4);
    const turned = straighten(platform, canvas, degrees, "#ffffff");
    const { width, height } = turned.canvas;
    const { data } = turned.canvas.getContext("2d").getImageData(0, 0, width, height);
    let darkest = 0;
    for (let i = 0; i < width * height; i++) {
      if (data[i * 4] < data[darkest * 4]) darkest = i;
    }
    const x = darkest % width;
    const y = Math.floor(darkest / width);
    const back = turned.boxToSource({ x, y, width: 1, height: 1 });

    expect(Math.abs(back.x + back.width / 2 - 102)).toBeLessThan(4);
    expect(Math.abs(back.y + back.height / 2 - 62)).toBeLessThan(4);
  });

  test("a box off the page maps to an empty box on it", () => {
    const turned = straighten(platform, blank(400, 300), 30, "#ffffff");
    const corner = turned.boxToSource({ x: 0, y: 0, width: 2, height: 2 });
    expect(corner).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  test("quarter turns add up", () => {
    expect([addTurns(0, 90), addTurns(270, 180), addTurns(90, 270)]).toEqual([90, 90, 0]);
  });
});
