// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";

import { decodeLayout, LAYOUT_LABELS, LayoutService } from "../src/core/layout/layout.service.js";
import {
  DOCUMENT_MODEL_URLS,
  LAYOUT_MODEL_URL,
  LAYOUT_V4_MODEL_URL,
} from "../src/model-catalogue.js";
import { readingOrder } from "../src/core/layout/reading-order.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

/** A size x size matrix of `fill`, with the given entries set. */
const matrix = (size: number, fill: number, entries: [number, number, number][] = []) => {
  const data = new Float32Array(size * size).fill(fill);
  for (const [i, j, value] of entries) data[i * size + j] = value;
  return { data, size };
};

describe("PP-DocLayoutV4 reading order", () => {
  test("breaks a cycle at its least sure edge", () => {
    // 0 -> 1 -> 2 -> 0: the weakest edge, 2 -> 0, goes.
    const roor = matrix(3, -5, [
      [0, 1, 3],
      [1, 2, 2],
      [2, 0, 1],
    ]);
    expect(readingOrder([0, 1, 2], matrix(3, 0), roor)).toEqual([0, 1, 2]);
  });

  test("orders unlinked regions by how often the others come before them", () => {
    // No edges: each region is a group of its own, and region 1 is put after
    // the others more often, so it comes last.
    const relative = matrix(3, -3, [
      [0, 1, 3],
      [2, 1, 3],
    ]);
    expect(readingOrder([0, 1, 2], relative, matrix(3, -5))).toEqual([0, 2, 1]);
  });

  test("lets the relation scores decide a fork", () => {
    // 0 comes before 1 and before 2; the scores put 2 before 1.
    const roor = matrix(3, -5, [
      [0, 1, 4],
      [0, 2, 4],
    ]);
    const relative = matrix(3, -3, [[2, 1, 3]]);
    expect(readingOrder([0, 1, 2], relative, roor)).toEqual([0, 2, 1]);
  });

  test("gives one rank to a query kept under two labels", () => {
    const roor = matrix(4, -5, [[3, 1, 2]]);
    expect(readingOrder([1, 3, 1], matrix(4, 0), roor)).toEqual([1, 0, 1]);
  });
});

describe("layout decoding with PP-DocLayoutV4", () => {
  const text = LAYOUT_LABELS.indexOf("text");
  const table = LAYOUT_LABELS.indexOf("table");

  test("reads four-point regions and orders them by their queries", () => {
    // Query 2 comes before query 5, and query 5 before query 7.
    const roor = matrix(8, -5, [
      [2, 5, 4],
      [5, 7, 4],
    ]);
    const rows = [
      [text, 0.9, 10, 50, 90, 52, 88, 70, 8, 68],
      [table, 0.8, 10, 10, 90, 14, 88, 40, 8, 36],
      [text, 0.7, 10, 75, 90, 75, 90, 95, 10, 95],
      [text, 0.2, 0, 0, 5, 0, 5, 5, 0, 5],
    ];
    const regions = decodeLayout(
      {
        kind: "quads",
        rows: { data: Float32Array.from(rows.flat()), dims: [4, 10] },
        queries: [5, 2, 7, 1],
        relative: matrix(8, 0),
        roor,
      },
      { width: 100, height: 100 }
    );

    // Each box holds its four corners; the unsure row is dropped.
    expect(regions.map((r) => [r.label, r.box])).toEqual([
      ["table", { x: 8, y: 10, width: 82, height: 30 }],
      ["text", { x: 8, y: 50, width: 82, height: 20 }],
      ["text", { x: 10, y: 75, width: 80, height: 20 }],
    ]);
  });

  test("does not read a four-point row as one with a rank", () => {
    const rows = { data: new Float32Array(10), dims: [1, 10] };
    expect(() => decodeLayout({ kind: "ranked", rows }, { width: 100, height: 100 })).toThrow(
      "PP-DocLayoutV2, V3 or V4"
    );
  });
});

describe("layout service with a PP-DocLayoutV4 session", () => {
  const platform = new NodePlatformProvider();
  const { Tensor } = platform.ort;
  const text = LAYOUT_LABELS.indexOf("text");
  const names = ["rows", "count", "queries", "relative", "roor", "warp"];

  /** A session with V4's six outputs that returns `outputs` for any page. */
  const v4Session = (outputs: Record<string, InferenceSession.OnnxValueMapType[string]>) =>
    // SAFETY: runPaddleDetector reads only these two members of a session.
    ({
      outputNames: names,
      run: async (_feeds: unknown, fetches: string[]) =>
        Object.fromEntries(fetches.map((name) => [name, outputs[name]])),
    }) as unknown as InferenceSession;

  const square = (data: Float32Array, size: number) => new Tensor("float32", data, [1, size, size]);
  // A new tensor per run, because the service disposes the outputs it reads.
  const rows = () =>
    new Tensor(
      "float32",
      Float32Array.from(
        [
          [text, 0.9, 10, 60, 90, 60, 90, 90, 10, 90],
          [text, 0.9, 10, 10, 90, 10, 90, 40, 10, 40],
        ].flat()
      ),
      [2, 10]
    );
  // Query 3 (the upper region) comes before query 1.
  const roor = matrix(4, -5, [[3, 1, 4]]);

  test("orders the regions with the int64 queries and order matrices", async () => {
    const service = new LayoutService(
      platform,
      v4Session({
        rows: rows(),
        queries: new Tensor("int64", BigInt64Array.of(1n, 3n), [1, 2]),
        relative: square(matrix(4, 0).data, 4),
        roor: square(roor.data, 4),
      })
    );
    const regions = await service.run(platform.createCanvas(100, 100));
    expect(regions.map((region) => region.box.y)).toEqual([10, 60]);
  });

  test("rejects an order matrix that is not square", async () => {
    const service = new LayoutService(
      platform,
      v4Session({
        rows: rows(),
        queries: new Tensor("int64", BigInt64Array.of(1n, 3n), [1, 2]),
        relative: new Tensor("float32", new Float32Array(8), [1, 2, 4]),
        roor: square(roor.data, 4),
      })
    );
    await expect(service.run(platform.createCanvas(100, 100))).rejects.toThrow(
      "order matrix of [1,2,4]"
    );
  });

  test("rejects an order output that is not a number tensor", async () => {
    const service = new LayoutService(
      platform,
      v4Session({
        rows: rows(),
        queries: new Tensor("string", ["a", "b"], [1, 2]),
        relative: square(matrix(4, 0).data, 4),
        roor: square(roor.data, 4),
      })
    );
    await expect(service.run(platform.createCanvas(100, 100))).rejects.toThrow(
      'output "queries" is missing or not a number tensor'
    );
  });
});

test("V4 is an option: the default and its downloads stay with V3", () => {
  expect(DOCUMENT_MODEL_URLS).toContain(LAYOUT_MODEL_URL);
  expect(DOCUMENT_MODEL_URLS).not.toContain(LAYOUT_V4_MODEL_URL);
});
