// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import type { InferenceSession } from "onnxruntime-common";

import { assembleBlocks, fillCells } from "../src/core/document/assemble.js";
import { takeFloatOutput } from "../src/core/document/image-tensor.js";
import { loadDocument } from "../src/core/document/load.js";
import { blocksToMarkdown, tableHtml } from "../src/core/document/markdown.js";
import type { DocumentItem } from "../src/core/document/types.js";
import { FormulaService } from "../src/core/formula/formula.service.js";
import { parseFormulaTokenizer } from "../src/core/formula/tokenizer.js";
import type { LayoutLabel, LayoutRegion } from "../src/core/layout/layout.service.js";
import { decodeLayout, LAYOUT_LABELS } from "../src/core/layout/layout.service.js";
import type { QuarterTurn } from "../src/core/orientation/rotate.js";
import { boxBeforeTurn, rotateCanvas } from "../src/core/orientation/rotate.js";
import { decodeTableStructure } from "../src/core/table/structure.js";
import type { Box } from "../src/interface.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});
const item = (text: string, at: Box, kind: DocumentItem["kind"] = "text"): DocumentItem => ({
  text,
  box: at,
  confidence: 1,
  kind,
});
const region = (label: LayoutLabel, at: Box): LayoutRegion => ({ label, box: at, score: 0.9 });
const none = { tables: new Map(), formulas: new Map() };

describe("page turns", () => {
  const platform = new NodePlatformProvider();

  test.each<QuarterTurn>([0, 90, 180, 270])("a box survives a turn of %i degrees", (turn) => {
    const source = platform.createCanvas(60, 40);
    const ctx = source.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 60, 40);
    ctx.fillStyle = "#000000";
    ctx.fillRect(10, 5, 20, 8);

    const turned = rotateCanvas(platform, source, turn);
    const { data } = turned.getContext("2d").getImageData(0, 0, turned.width, turned.height);
    const xs: number[] = [];
    const ys: number[] = [];
    for (let y = 0; y < turned.height; y++) {
      for (let x = 0; x < turned.width; x++) {
        if (data[(y * turned.width + x) * 4] < 128) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const found = box(left, top, Math.max(...xs) - left + 1, Math.max(...ys) - top + 1);

    expect(boxBeforeTurn(found, turn, { width: 60, height: 40 })).toEqual(box(10, 5, 20, 8));
  });
});

describe("layout decoding", () => {
  const text = LAYOUT_LABELS.indexOf("text");
  const table = LAYOUT_LABELS.indexOf("table");
  const image = { width: 100, height: 100 };

  test("orders regions by rank, drops weak and duplicate ones, and clips to the page", () => {
    const rows = [
      [text, 0.9, 10, 60, 120, 90, 2],
      [table, 0.8, 10, 10, 90, 40, 1],
      [text, 0.6, 10, 10, 90, 41, 3],
      [text, 0.7, 20, 65, 50, 80, 4],
      [text, 0.3, 0, 0, 5, 5, 0],
    ];
    const regions = decodeLayout(
      { kind: "ranked", rows: { data: Float32Array.from(rows.flat()), dims: [5, 7] } },
      image
    );

    expect(regions.map((r) => [r.label, r.box])).toEqual([
      ["table", box(10, 10, 80, 30)],
      ["text", box(10, 60, 90, 30)],
    ]);
  });

  test("rejects a model without a reading order", () => {
    expect(() =>
      decodeLayout({ kind: "ranked", rows: { data: new Float32Array(6), dims: [1, 6] } }, image)
    ).toThrow("PP-DocLayoutV2, V3 or V4");
  });
});

describe("table structure", () => {
  const TOKEN = { tr: 5, trEnd: 6, td: 7, close: 8, tdEnd: 9, colspan2: 10, rowspan2: 29 };
  const CELL = 48;
  const END = 49;

  function decode(tokens: number[]): ReturnType<typeof decodeTableStructure> {
    const scores = new Float32Array(tokens.length * 50);
    tokens.forEach((token, step) => (scores[step * 50 + token] = 1));
    const corners = Float32Array.from(
      tokens.flatMap(() => [0.1, 0.2, 0.3, 0.2, 0.3, 0.4, 0.1, 0.4])
    );
    return decodeTableStructure(
      { data: corners, dims: [1, tokens.length, 8] },
      { data: scores, dims: [1, tokens.length, 50] },
      100
    );
  }

  test("places cells around row and column spans and stops at the end token", () => {
    const { tr, trEnd, td, close, tdEnd, colspan2, rowspan2 } = TOKEN;
    const firstRow = [tr, td, rowspan2, close, tdEnd, td, colspan2, close, tdEnd, trEnd];
    const secondRow = [tr, CELL, CELL, trEnd];
    const { cells } = decode([...firstRow, ...secondRow, END, tr, CELL]);

    expect(cells.map((c) => [c.row, c.column, c.rowSpan, c.columnSpan])).toEqual([
      [0, 0, 2, 1],
      [0, 1, 1, 2],
      [1, 1, 1, 1],
      [1, 2, 1, 1],
    ]);
    expect(cells[0]?.box.x).toBeCloseTo(10);
    expect(cells[0]?.box.height).toBeCloseTo(20);
  });

  test("rejects a model with another vocabulary", () => {
    const corners = { data: new Float32Array(8), dims: [1, 1, 8] };
    const scores = { data: new Float32Array(30), dims: [1, 1, 30] };
    expect(() => decodeTableStructure(corners, scores, 100)).toThrow("and [1, steps, 50]");
  });

  test("puts text in the cell that holds it, else the nearest, and escapes HTML", () => {
    const slot = { rowSpan: 1, columnSpan: 1, header: false, row: 0 };
    const cells = fillCells(
      [
        { ...slot, column: 0, box: box(0, 0, 50, 20) },
        { ...slot, column: 1, box: box(50, 0, 50, 20) },
      ],
      [item("a < b", box(5, 5, 20, 10)), item("far", box(130, 5, 20, 10))]
    );

    expect(tableHtml(cells)).toBe("<table><tr><td>a &lt; b</td><td>far</td></tr></table>");
  });
});

describe("block assembly", () => {
  test("keeps columns apart and loses no text outside the regions", () => {
    const blocks = assembleBlocks(
      [region("text", box(0, 0, 100, 50)), region("text", box(200, 0, 100, 50))],
      [
        item("right one", box(205, 5, 80, 10)),
        item("left one", box(5, 5, 80, 10)),
        item("left two", box(5, 25, 80, 10)),
        item("below left", box(5, 80, 80, 10)),
      ],
      none
    );

    expect(blocks.map((b) => [b.label, b.text])).toEqual([
      ["text", "left one\nleft two"],
      ["unassigned", "below left"],
      ["text", "right one"],
    ]);
  });

  test("orders the pieces of a right-to-left line from the right", () => {
    const [first, second] = ["\u0631\u0642\u0645", "\u0627\u0644\u0645\u0628\u0644\u063A"];
    const blocks = assembleBlocks(
      [region("text", box(0, 0, 300, 30))],
      [item(second, box(5, 5, 80, 10)), item(first, box(200, 5, 80, 10))],
      none
    );

    expect(blocks[0]?.text).toBe(`${first} ${second}`);
  });

  test("reads vertical lines from the right, before a block to their left", () => {
    const columns = [700, 600, 500].map((x, i) => item(`column ${i + 1}`, box(x, 50, 60, 600)));
    const last = item("column 4", box(400, 50, 60, 500));
    const blocks = assembleBlocks(
      [region("vertical_text", box(390, 40, 80, 520))],
      [...columns, last],
      none
    );
    expect(blocks.map((block) => block.text)).toEqual(["column 1\ncolumn 2\ncolumn 3", "column 4"]);
  });

  test("falls back to text when a table has no structure", () => {
    const table = region("table", box(0, 0, 100, 50));
    const blocks = assembleBlocks([table], [item("cell", box(5, 5, 20, 10))], {
      tables: new Map([[table, { cells: [], score: 0 }]]),
      formulas: new Map(),
    });

    expect(blocks).toMatchObject([{ type: "text", label: "table", text: "cell" }]);
  });

  test("keeps the text inside a figure, and a figure without text", () => {
    const blocks = assembleBlocks(
      [region("chart", box(0, 0, 100, 50)), region("image", box(0, 60, 100, 50))],
      [item("Sales", box(5, 5, 40, 10))],
      none
    );

    expect(blocks.map((b) => [b.type, b.label, b.text])).toEqual([
      ["figure", "chart", "Sales"],
      ["figure", "image", ""],
    ]);
    expect(blocksToMarkdown(blocks)).toBe("Sales");
  });

  test("writes headings, wrapped words, inline formulas and display formulas", () => {
    const display = region("display_formula", box(0, 200, 100, 20));
    const blocks = assembleBlocks(
      [
        region("header", box(0, 0, 100, 10)),
        region("doc_title", box(0, 20, 100, 20)),
        region("text", box(0, 60, 300, 60)),
        display,
      ],
      [
        item("Page header", box(0, 0, 90, 10)),
        item("Title", box(0, 25, 90, 10)),
        item("costs $5 and infor-", box(0, 65, 90, 10)),
        item("mation", box(0, 90, 60, 10)),
        item("x^2", box(70, 90, 30, 10), "formula"),
      ],
      { tables: new Map(), formulas: new Map([[display, item("y = 1", display.box)]]) }
    );
    const body = "# Title\n\ncosts \\$5 and information $x^2$\n\n$$\ny = 1\n$$";

    expect(blocksToMarkdown(blocks)).toBe(body);
    expect(blocksToMarkdown(blocks, true)).toBe(`Page header\n\n${body}`);
  });
});

test("a model without the expected output is an error", () => {
  expect(() => takeFloatOutput({}, "scores", "Table")).toThrow(
    'Table model output "scores" is missing'
  );
});

test("a model that fails to load releases the ones before it", async () => {
  let created = 0;
  let released = 0;
  const createSession = async (): Promise<InferenceSession> => {
    if (created === 2) throw new Error("bad model");
    created++;
    // SAFETY: loadDocument only stores a session and releases it on failure.
    return { release: async () => void released++ } as unknown as InferenceSession;
  };
  const loading = loadDocument(
    new NodePlatformProvider(),
    { document: { enabled: true } },
    async () => new ArrayBuffer(0),
    createSession
  );

  await expect(loading).rejects.toThrow("bad model");
  expect([created, released]).toEqual([2, 2]);
});

test("a formula that never ends counts as unread", async () => {
  const platform = new NodePlatformProvider();
  const { Tensor } = platform.ort;
  let steps = 0;
  const session = (
    outputName: string,
    run: () => InferenceSession.OnnxValueMapType
  ): InferenceSession =>
    // SAFETY: FormulaService reads only these three members of a session.
    ({
      inputNames: ["pixel_values"],
      outputNames: [outputName],
      run: async () => run(),
    }) as unknown as InferenceSession;
  const encoder = session("hidden", () => ({
    hidden: new Tensor("float32", new Float32Array(1), [1, 1, 1]),
  }));
  // Always picks token 5, never the end token.
  const decoder = session("logits", () => {
    steps++;
    return { logits: new Tensor("float32", Float32Array.of(0, 0, 0, 0, 0, 9), [1, 1, 6]) };
  });
  const tokenizer = { boundary: 2, decode: (): string => "x" };
  const service = new FormulaService(
    platform,
    encoder,
    { kind: "full", session: decoder },
    tokenizer
  );

  const result = await service.run(platform.createCanvas(40, 20), box(0, 0, 40, 20));
  expect(result).toEqual({ latex: "", confidence: 0 });
  expect(steps).toBe(256);
});

test("the formula tokenizer decodes byte-level tokens and skips special ones", () => {
  const json = {
    added_tokens: [{ id: 0 }, { id: 2 }],
    model: { vocab: { "<pad>": 0, "</s>": 2, "\\frac": 5, "\u0120{": 6, "\u00C3\u00A9": 7 } },
  };
  const tokenizer = parseFormulaTokenizer(new TextEncoder().encode(JSON.stringify(json)).buffer);

  expect(tokenizer.boundary).toBe(2);
  expect(tokenizer.decode([0, 5, 6, 7])).toBe("\\frac {\u00E9");
  expect(() => tokenizer.decode([99])).toThrow("no token 99");
});

test("a tokenizer of another kind is an error", () => {
  const parse = (vocab: Record<string, number>): ReturnType<typeof parseFormulaTokenizer> =>
    parseFormulaTokenizer(new TextEncoder().encode(JSON.stringify({ model: { vocab } })).buffer);

  expect(() => parse({ x: 1 })).toThrow('no "</s>" token');
  // A plain space never appears in byte-level BPE, which writes it as U+0120.
  expect(() => parse({ "</s>": 2, "a b": 3 }).decode([3])).toThrow("not byte-level BPE");
});
