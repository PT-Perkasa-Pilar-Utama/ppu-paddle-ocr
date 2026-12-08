// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";

import type { UnwarpGrid } from "../src/core/unwarping/grid.js";
import { sampleGrid } from "../src/core/unwarping/grid.js";
import {
  affineFromGrid,
  affineGrid,
  composeReflected,
} from "../src/core/unwarping/arbdr-geometry.js";
import { ArbdrUnwarpingService } from "../src/core/unwarping/arbdr.service.js";
import { loadUnwarper } from "../src/core/unwarping/load.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";
import type { ReceiptFixture } from "./unwarping-fixture.js";
import { loadReceiptFixture } from "./unwarping-fixture.js";

const platform = new NodePlatformProvider();

/** A straight lattice of `columns` x `rows` nodes over the whole image, as fractions. */
function lattice(columns: number, rows: number): UnwarpGrid {
  const x = new Float32Array(columns * rows);
  const y = new Float32Array(columns * rows);
  for (let j = 0, n = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++, n++) {
      x[n] = i / (columns - 1);
      y[n] = j / (rows - 1);
    }
  }
  return { columns, rows, x, y };
}

describe("ArbDR geometry", () => {
  test("a page that fills the photo is framed with the 3% margin", () => {
    const affine = affineFromGrid(lattice(31, 45));
    const expected = [1 / 0.94, 0, 0, 0, 1 / 0.94, 0];
    affine.forEach((value, i) => expect(value).toBeCloseTo(expected[i] ?? Number.NaN, 5));
  });

  test("an affine grid maps the corners of the view through the map", () => {
    const grid = affineGrid([0.5, 0, 0.25, 0, 0.5, 0], 2, 2);
    // u = -1 maps to 0.5 * -1 + 0.25 = -0.25, a fraction of 0.375.
    expect(grid.x[0]).toBeCloseTo(0.375, 6);
    expect(grid.x[1]).toBeCloseTo(0.875, 6);
    expect(grid.y[3]).toBeCloseTo(0.75, 6);
  });

  test("composing with a straight local grid keeps the first grid", () => {
    const first = lattice(31, 45);
    first.x[40] += 0.01;
    const composed = composeReflected(first, lattice(31, 45));
    expect(Array.from(composed.x)).toEqual(Array.from(first.x).map((v) => expect.closeTo(v, 6)));
  });

  test("a local node past the edge samples the grid reflected", () => {
    const first = lattice(3, 3);
    first.x[1] = 0.6;
    // x = -0.25 of the 3 columns is column -0.5, which reflects onto column 0.5.
    const local: UnwarpGrid = {
      columns: 1,
      rows: 1,
      x: Float32Array.of(-0.25),
      y: Float32Array.of(0),
    };
    expect(composeReflected(first, local).x[0]).toBeCloseTo((0 + 0.6) / 2, 6);
  });
});

/** A stage that returns `grid` for every input, or fails the test when it runs. */
function stage(grid: Float32Array | null): InferenceSession {
  const { Tensor } = platform.ort;
  // SAFETY: the service reads only these members of a session.
  return {
    inputNames: ["image"],
    outputNames: ["grid2d"],
    run: async () => {
      if (!grid) throw new Error("the model ran");
      return { grid2d: new Tensor("float32", grid, [1, 2, 45, 31]) };
    },
    release: async () => {},
  } as unknown as InferenceSession;
}

describe("ArbDR without the real models", () => {
  test("a landscape page is skipped before any stage runs, when asked", async () => {
    const service = new ArbdrUnwarpingService(
      platform,
      { lnet: stage(null), cnet: stage(null), fnet: stage(null) },
      { skipLandscape: true }
    );
    const result = await service.run(platform.createCanvas(300, 200));
    expect(result).toMatchObject({ status: "skipped", reason: "landscape", distortion: null });
  });

  test("a grid that is not a number is skipped, not drawn", async () => {
    const broken = new Float32Array(2 * 45 * 31).fill(Number.NaN);
    const service = new ArbdrUnwarpingService(platform, {
      lnet: stage(broken),
      cnet: stage(null),
      fnet: stage(null),
    });
    const result = await service.run(platform.createCanvas(200, 300));
    expect(result).toMatchObject({ status: "skipped", reason: "out-of-frame", distortion: null });
  });

  test("a bend that is not a number, or a composed grid that is not, is skipped", async () => {
    const straight = new Float32Array(2 * 45 * 31);
    for (let j = 0, n = 0; j < 45; j++) {
      for (let i = 0; i < 31; i++, n++) {
        straight[n] = -1 + (2 * i) / 30;
        straight[45 * 31 + n] = -1 + (2 * j) / 44;
      }
    }
    const broken = new Float32Array(2 * 45 * 31).fill(Number.NaN);
    const noBend = new ArbdrUnwarpingService(platform, {
      lnet: stage(straight),
      cnet: stage(broken),
      fnet: stage(null),
    });
    expect(await noBend.run(platform.createCanvas(200, 300))).toMatchObject({
      reason: "out-of-frame",
      distortion: null,
    });
    // A limit of 0 lets a straight bend through to F-Net, whose grid is broken.
    const noGrid = new ArbdrUnwarpingService(
      platform,
      { lnet: stage(straight), cnet: stage(straight), fnet: stage(broken) },
      { flatLimitDegrees: 0 }
    );
    expect(await noGrid.run(platform.createCanvas(200, 300))).toMatchObject({
      reason: "out-of-frame",
      distortion: 0,
    });
  });

  test("a folded grid is skipped with its bend", async () => {
    const straight = new Float32Array(2 * 45 * 31);
    for (let j = 0, n = 0; j < 45; j++) {
      for (let i = 0; i < 31; i++, n++) {
        straight[n] = -1 + (2 * i) / 30;
        straight[45 * 31 + n] = -1 + (2 * j) / 44;
      }
    }
    // F-Net's grid mirrored left to right turns every cell inside out.
    const mirrored = straight.slice();
    for (let n = 0; n < 45 * 31; n++) mirrored[n] = -straight[n];
    const service = new ArbdrUnwarpingService(
      platform,
      { lnet: stage(straight), cnet: stage(straight), fnet: stage(mirrored) },
      { flatLimitDegrees: 0 }
    );
    expect(await service.run(platform.createCanvas(200, 300))).toMatchObject({
      status: "skipped",
      reason: "folded",
    });
  });

  test("a limit that is not a number of 0 or more is an error", () => {
    const sessions = { lnet: stage(null), cnet: stage(null), fnet: stage(null) };
    expect(() => new ArbdrUnwarpingService(platform, sessions, { flatLimitDegrees: -1 })).toThrow(
      "unwarping.flatLimitDegrees must be a number of 0 or more"
    );
  });

  test("the UVDoc file cannot be given for ArbDR", async () => {
    const loading = loadUnwarper(
      platform,
      { unwarping: { enabled: true, method: "arbdr" }, model: { unwarping: "uvdoc.onnx" } },
      async () => new ArrayBuffer(0),
      async () => stage(null)
    );
    await expect(loading).rejects.toThrow("model.unwarping is the UVDoc file");
  });

  test("when a stage fails to load, the stages loaded before it are released", async () => {
    let released = 0;
    let opened = 0;
    const loading = loadUnwarper(
      platform,
      { unwarping: { enabled: true, method: "arbdr" } },
      async () => new ArrayBuffer(0),
      async (_data, role) => {
        expect(role).toBe("unwarping");
        if (++opened === 3) throw new Error("bad model");
        // SAFETY: the loader only keeps and releases the session.
        return { release: async () => void released++ } as unknown as InferenceSession;
      }
    );
    await expect(loading).rejects.toThrow("bad model");
    expect(released).toBe(2);
  });
});

describe("ArbDR on the receipt", () => {
  const service = new PaddleOcrService({ unwarping: { enabled: true, method: "arbdr" } });
  let photo: ReceiptFixture;

  beforeAll(async () => {
    photo = await loadReceiptFixture();
    await service.initialize();
  }, 120_000);

  afterAll(async () => {
    await service.destroy();
  });

  test("reads a curled receipt that is unreadable without it", async () => {
    const off = await service.recognize(photo.curled, { noCache: true, unwarp: false });
    const on = await service.recognize(photo.curled, { noCache: true });
    // Measured: 29.8% off, 97.4% on (UVDoc read 98.2%).
    expect(photo.accuracy(off.text)).toBeLessThan(60);
    expect(photo.accuracy(on.text)).toBeGreaterThan(90);
    const stage = await service.unwarp(photo.curled);
    expect(stage.status).toBe("unwarped");
    expect(stage.distortion).toBeGreaterThan(2);
  }, 60_000);

  test("leaves the flat receipt alone after measuring its bend", async () => {
    const stage = await service.unwarp(photo.flat);
    expect(stage).toMatchObject({ status: "skipped", reason: "flat" });
    // Measured 0.739 on macOS arm64, as snow-ocr's port measured it.
    expect(stage.distortion).toBeLessThan(2);
  }, 60_000);

  /** The NPWP line's centre on the curled photo, carried by the curl to the flat one, against where it is there. */
  async function centreOffset(curledBytes: ArrayBuffer, size: { width: number; height: number }) {
    const flat = await service.recognize(photo.flat, {
      noCache: true,
      unwarp: false,
      flatten: true,
    });
    const curled = await service.recognize(curledBytes, { noCache: true, flatten: true });
    const onFlat = flat.results.find((item) => item.text.includes("NPWP"));
    const onCurled = curled.results.find((item) => item.text.includes("NPWP"));
    if (!onFlat || !onCurled) throw new Error("fixture line not recognized");
    const centre = sampleGrid(
      photo.warp,
      (onCurled.box.x + onCurled.box.width / 2) / (size.width - 1),
      (onCurled.box.y + onCurled.box.height / 2) / (size.height - 1)
    );
    return {
      x: Math.abs(centre.x * (photo.width - 1) - (onFlat.box.x + onFlat.box.width / 2)),
      y: Math.abs(centre.y * (photo.height - 1) - (onFlat.box.y + onFlat.box.height / 2)),
    };
  }

  test("returns boxes in the coordinates of the photo that was passed in", async () => {
    const offset = await centreOffset(photo.curled, photo);
    expect(offset.x).toBeLessThan(25);
    expect(offset.y).toBeLessThan(25);
  }, 60_000);

  test("maps boxes back to a photo larger than the crop-source cap", async () => {
    // The stage reads a 2000 px copy; the boxes must be in pixels of the 3x photo.
    const large = await loadReceiptFixture(3);
    const offset = await centreOffset(large.curled, large);
    expect(offset.x).toBeLessThan(25);
    expect(offset.y).toBeLessThan(25);
  }, 60_000);
});
