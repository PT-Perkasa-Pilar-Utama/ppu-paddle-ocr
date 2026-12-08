// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";
import * as ort from "onnxruntime-node";

import { loadDocument } from "../src/core/document/load.js";
import { FormulaService } from "../src/core/formula/formula.service.js";
import { parseFormulaTokenizer } from "../src/core/formula/tokenizer.js";
import type { ModelRole, PaddleOptions } from "../src/interface.js";
import { FORMULA_MODEL } from "../src/model-catalogue.js";
import { fetchAndCacheResource } from "../src/processor/model-cache.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const platform = new NodePlatformProvider();

/**
 * Formula crops of the fixtures, from the layout model, and what pix2text-mfr
 * fp32 without a cache read in them (ppu-paddle-ocr 6.9.0's decoder).
 */
const CROPS = [
  {
    image: "document-page.png",
    box: { x: 490, y: 704, width: 246, height: 98 },
    fp32: "h ~ = ~ { \\frac { a + b } { c - d } }",
  },
  {
    image: "inline-formula.png",
    box: { x: 714, y: 164, width: 135, height: 42 },
    fp32: "E = m c ^ { \\ 2 }",
  },
];

describe("the int8 formula model with a decoder cache", () => {
  const sessions: InferenceSession[] = [];
  let cached: FormulaService;
  let full: FormulaService;

  beforeAll(async () => {
    const open = async (url: string): Promise<InferenceSession> => {
      const session = await ort.InferenceSession.create(
        new Uint8Array(await fetchAndCacheResource(url))
      );
      sessions.push(session);
      return session;
    };
    const tokenizer = parseFormulaTokenizer(await fetchAndCacheResource(FORMULA_MODEL.tokenizer));
    const encoder = await open(FORMULA_MODEL.encoder);
    const first = await open(FORMULA_MODEL.decoder);
    const next = await open(FORMULA_MODEL.decoderWithPast);
    cached = new FormulaService(platform, encoder, { kind: "cached", first, next }, tokenizer);
    // The first-step graph also reads every token so far, so it can decode alone.
    full = new FormulaService(platform, encoder, { kind: "full", session: first }, tokenizer);
  }, 120_000);

  afterAll(async () => {
    for (const session of sessions) await session.release();
  });

  for (const crop of CROPS) {
    test(`reads ${crop.image} as the fp32 decoder did, with or without the cache`, async () => {
      const canvas = await platform.canvas.prepareCanvas(
        await Bun.file(`${import.meta.dir}/fixtures/${crop.image}`).arrayBuffer()
      );
      const withCache = await cached.run(canvas, crop.box);
      const withoutCache = await full.run(canvas, crop.box);
      expect(withCache.latex).toBe(crop.fp32);
      expect(withoutCache.latex).toBe(crop.fp32);
      // The int8 model scales its activations by their range at each step:
      // all tokens without the cache, one with it. So the token probabilities
      // differ a little (0.003 on macOS arm64, 0.007 on Linux x64).
      expect(Math.abs(withCache.confidence - withoutCache.confidence)).toBeLessThan(0.02);
    }, 30_000);
  }
});

describe("formula model files", () => {
  const TOKENIZER = JSON.stringify({ model: { vocab: { "</s>": 2 } } });

  /** The model files `options` makes the loader open, with their roles. */
  async function opened(options: PaddleOptions): Promise<[ModelRole, string][]> {
    const files: [ModelRole, string][] = [];
    const loaded = await loadDocument(
      platform,
      options,
      // Each file's bytes are its name, so the session factory can tell them apart.
      async (source, defaultUrl) =>
        new TextEncoder().encode(
          defaultUrl === FORMULA_MODEL.tokenizer ? TOKENIZER : String(source ?? defaultUrl)
        ).buffer as ArrayBuffer,
      async (data, role) => {
        files.push([role, new TextDecoder().decode(data)]);
        // SAFETY: the loader only builds the services and releases the sessions.
        return { release: async () => {} } as unknown as InferenceSession;
      }
    );
    await loaded.release();
    return files.filter(([role]) => role.startsWith("formula"));
  }

  const stages = { enabled: true, orientation: false, textlineOrientation: false, tables: false };

  test("by default, the int8 files with the decoder cache", async () => {
    expect(await opened({ document: stages })).toEqual([
      ["formulaEncoder", FORMULA_MODEL.encoder],
      ["formulaDecoder", FORMULA_MODEL.decoder],
      ["formulaDecoder", FORMULA_MODEL.decoderWithPast],
    ]);
  });

  test("a decoder of your own decodes alone, unless its cache step is given", async () => {
    const own = { document: stages, model: { formulaDecoder: "own-decoder.onnx" } };
    expect(await opened(own)).toEqual([
      ["formulaEncoder", FORMULA_MODEL.encoder],
      ["formulaDecoder", "own-decoder.onnx"],
    ]);
    const withPast = { ...own, model: { ...own.model, formulaDecoderWithPast: "own-step.onnx" } };
    expect((await opened(withPast)).at(-1)).toEqual(["formulaDecoder", "own-step.onnx"]);
  });
});

test("a first decoder step without a cache is an error", async () => {
  const { Tensor } = platform.ort;
  // SAFETY: FormulaService reads only these three members of a session.
  const session = (output: string, run: () => InferenceSession.OnnxValueMapType) =>
    ({
      inputNames: ["x"],
      outputNames: [output],
      run: async () => run(),
    }) as unknown as InferenceSession;
  const encoder = session("hidden", () => ({
    hidden: new Tensor("float32", new Float32Array(1), [1, 1, 1]),
  }));
  const logits = () => ({
    logits: new Tensor("float32", Float32Array.of(0, 0, 0, 0, 0, 9), [1, 1, 6]),
  });
  const tokenizer = { boundary: 2, decode: (): string => "x" };
  const decoder = {
    kind: "cached",
    first: session("logits", logits),
    next: session("logits", logits),
  } as const;
  const service = new FormulaService(platform, encoder, decoder, tokenizer);
  await expect(
    service.run(platform.createCanvas(40, 20), { x: 0, y: 0, width: 40, height: 20 })
  ).rejects.toThrow("no key and value cache");
});
