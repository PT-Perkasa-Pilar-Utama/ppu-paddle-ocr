// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import { clipBox, intersectionOverUnion, shareInside } from "../document/geometry.js";
import type { FloatOutput } from "../document/image-tensor.js";
import type { NumberOutput } from "../document/paddle-detector.js";
import { runPaddleDetector } from "../document/paddle-detector.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { RelationMatrix } from "./reading-order.js";
import { readingOrder } from "./reading-order.js";

/** PP-DocLayout's classes, in the order of the model's class ids. */
export const LAYOUT_LABELS = [
  "abstract",
  "algorithm",
  "aside_text",
  "chart",
  "content",
  "display_formula",
  "doc_title",
  "figure_title",
  "footer",
  "footer_image",
  "footnote",
  "formula_number",
  "header",
  "header_image",
  "image",
  "inline_formula",
  "number",
  "paragraph_title",
  "reference",
  "reference_content",
  "seal",
  "table",
  "text",
  "vertical_text",
  "vision_footnote",
] as const;

/** What a region of the page holds. */
export type LayoutLabel = (typeof LAYOUT_LABELS)[number];

/** One region of the page. */
export type LayoutRegion = {
  label: LayoutLabel;
  /** Region in image pixels. */
  box: Box;
  /** Detection score (0-1). */
  score: number;
};

const INPUT_SIZE = 800;
const MIN_SCORE = 0.5;
/** Two regions of one label merge when this share of the smaller lies in the larger. */
const CONTAINED_SHARE = 0.6;
/** Two regions of any label are the same region above this overlap. */
const DUPLICATE_IOU = 0.8;
/** PP-DocLayoutV2 and V3: class, score, box corners and the reading-order rank (V2 adds a column). */
const RANKED_COLUMNS = 7;
/** PP-DocLayoutV4: class, score and four corner points, with the order decoded separately. */
const QUAD_COLUMNS = 10;
/** PP-DocLayoutV4's outputs after the rows and their count: query index, then the two order matrices. */
const QUAD_ORDER_OUTPUTS = [2, 3, 4];

/** A layout model's output, in the format of its generation. */
export type LayoutOutput =
  | { kind: "ranked"; rows: FloatOutput }
  | {
      kind: "quads";
      rows: FloatOutput;
      /** The model query of each row. */
      queries: readonly number[];
      relative: RelationMatrix;
      roor: RelationMatrix;
    };

/** One row of a layout model: its class id, score and box. */
type LayoutRow = { id: number; score: number; box: Box };

/** A row's class, score and box, read from its corner points. */
function readRow(row: Float32Array, points: number): LayoutRow {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let p = 0; p < points; p++) {
    xs.push(row[2 + 2 * p]);
    ys.push(row[3 + 2 * p]);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const box = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  return { id: row[0], score: row[1], box };
}

/** Turn the model's rows into regions in reading order, without duplicates. */
export function decodeLayout(
  output: LayoutOutput,
  image: { width: number; height: number }
): LayoutRegion[] {
  const { rows } = output;
  const [count = 0, columns = 0] = rows.dims;
  const wanted = output.kind === "ranked" ? RANKED_COLUMNS : QUAD_COLUMNS;
  // Only V2's eighth column may follow the rank: a ten-column V4 row read as
  // ranked would take a corner coordinate for its rank.
  const fits =
    output.kind === "ranked" ? columns === wanted || columns === wanted + 1 : columns === wanted;
  if (rows.dims.length !== 2 || !fits) {
    throw new Error(
      `Layout model returned [${rows.dims}], expected [regions, ${wanted}]. Use PP-DocLayoutV2, V3 or V4.`
    );
  }

  const kept: { region: LayoutRegion; at: number }[] = [];
  for (let at = 0; at < count; at++) {
    const row = rows.data.subarray(at * columns, at * columns + columns);
    // A ranked row has two corner points, a quad row four.
    const { id, score, box } = readRow(row, output.kind === "ranked" ? 2 : 4);
    if (score < MIN_SCORE) continue;
    const label = LAYOUT_LABELS[Math.round(id)];
    if (label === undefined) throw new Error(`Layout model returned unknown class ${id}.`);
    const clipped = clipBox(box, image);
    if (clipped) kept.push({ region: { label, box: clipped, score }, at });
  }

  const ranks =
    output.kind === "ranked"
      ? kept.map(({ at }) => rows.data[at * columns + 6])
      : readingOrder(
          kept.map(({ at }) => output.queries[at]),
          output.relative,
          output.roor
        );
  const ranked = kept.map(({ region }, i) => ({ region, rank: ranks[i] }));
  ranked.sort((a, b) => a.rank - b.rank);
  return dropDuplicates(ranked.map((entry) => entry.region));
}

/** A square matrix from an output of shape [1, n, n]. */
function relationMatrix(output: NumberOutput): RelationMatrix {
  const size = output.dims.at(-1) ?? 0;
  if (!(output.data instanceof Float32Array) || output.dims.at(-2) !== size) {
    throw new Error(
      `Layout model returned an order matrix of [${output.dims}], expected [1, n, n].`
    );
  }
  return { data: output.data, size };
}

function dropDuplicates(regions: readonly LayoutRegion[]): LayoutRegion[] {
  const dropped = new Set<LayoutRegion>();
  for (const [i, a] of regions.entries()) {
    for (const b of regions.slice(i + 1)) {
      if (dropped.has(a)) break;
      if (dropped.has(b)) continue;
      const [small, large] =
        a.box.width * a.box.height < b.box.width * b.box.height ? [a, b] : [b, a];
      if (a.label === b.label && shareInside(small.box, large.box) > CONTAINED_SHARE) {
        dropped.add(small);
      } else if (intersectionOverUnion(a.box, b.box) > DUPLICATE_IOU) {
        dropped.add(a.score < b.score ? a : b);
      }
    }
  }
  return regions.filter((region) => !dropped.has(region));
}

/** Finds the regions of a page and their reading order with PP-DocLayout. */
export class LayoutService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly session: InferenceSession
  ) {}

  /** Regions of the page, in reading order. */
  public async run(canvas: CoreCanvas): Promise<LayoutRegion[]> {
    const { width, height } = canvas;
    const whole = { x: 0, y: 0, width, height };
    // V4 has six outputs; V2 and V3 have their order in the rows.
    const quads = this.session.outputNames.length >= 6;
    const { rows, others } = await runPaddleDetector(
      this.platform,
      this.session,
      canvas,
      whole,
      INPUT_SIZE,
      "Layout",
      quads ? QUAD_ORDER_OUTPUTS : []
    );
    const [queries, relative, roor] = others;
    const output: LayoutOutput =
      queries && relative && roor
        ? {
            kind: "quads",
            rows,
            queries: Array.from(queries.data, Number),
            relative: relationMatrix(relative),
            roor: relationMatrix(roor),
          }
        : { kind: "ranked", rows };
    return decodeLayout(output, { width, height });
  }
}
