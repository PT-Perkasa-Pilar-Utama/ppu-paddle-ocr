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
  }, 120_000);

  afterAll(async () => {
    for (const session of sessions) await session.release();
  });

  for (const crop of CROPS) {
    // Only the cached path, which ships: without the cache, the int8 decoder
    // dropped the outer braces of the first formula on one M-series Mac and
    // kept them on another, because it rounds differently on all tokens at once.
    test(`reads ${crop.image} as the fp32 decoder did`, async () => {
      const canvas = await platform.canvas.prepareCanvas(
        await Bun.file(`${import.meta.dir}/fixtures/${crop.image}`).arrayBuffer()
      );
      expect((await cached.run(canvas, crop.box)).latex).toBe(crop.fp32);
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

test("a step that fails releases the cache tensors it returned", async () => {
  const { Tensor } = platform.ort;
  const released: string[] = [];
  const tracked = (name: string) => {
    const tensor = new Tensor("float32", new Float32Array(1), [1, 1, 1, 1]);
    const dispose = tensor.dispose.bind(tensor);
    tensor.dispose = () => {
      released.push(name);
      dispose();
    };
    return tensor;
  };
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
  // The cache comes back, but the logits are missing.
  const first = session("logits", () => ({ "present.0.decoder.key": tracked("present") }));
  const tokenizer = { boundary: 2, decode: (): string => "x" };
  const service = new FormulaService(
    platform,
    encoder,
    { kind: "cached", first, next: first },
    tokenizer
  );
  await expect(
    service.run(platform.createCanvas(40, 20), { x: 0, y: 0, width: 40, height: 20 })
  ).rejects.toThrow('output "logits" is missing');
  expect(released).toEqual(["present"]);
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
  let released = 0;
  const logits = () => {
    const tensor = new Tensor("float32", Float32Array.of(0, 0, 0, 0, 0, 9), [1, 1, 6]);
    const dispose = tensor.dispose.bind(tensor);
    tensor.dispose = () => {
      released++;
      dispose();
    };
    return { logits: tensor };
  };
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
  // The logits are released although no token was read from them.
  expect(released).toBeGreaterThan(0);
});

test("a decoder without its cache step releases the cache it returns on every step", async () => {
  const { Tensor } = platform.ort;
  let steps = 0;
  let released = 0;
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
  // A first-step graph, as FORMULA_MODEL.decoder is: logits plus a cache. Token
  // 5 twice, then the end token 2.
  const decoder = session("logits", () => {
    steps++;
    const present = new Tensor("float32", new Float32Array(1), [1, 1, 1, 1]);
    const dispose = present.dispose.bind(present);
    present.dispose = () => {
      released++;
      dispose();
    };
    const scores = steps < 3 ? [0, 0, 0, 0, 0, 9] : [0, 0, 9, 0, 0, 0];
    return {
      logits: new Tensor("float32", Float32Array.from(scores), [1, 1, 6]),
      "present.0.decoder.key": present,
    };
  });
  const tokenizer = { boundary: 2, decode: (ids: readonly number[]): string => ids.join(" ") };
  const service = new FormulaService(
    platform,
    encoder,
    { kind: "full", session: decoder },
    tokenizer
  );
  const result = await service.run(platform.createCanvas(40, 20), {
    x: 0,
    y: 0,
    width: 40,
    height: 20,
  });
  expect(result.latex).toBe("5 5");
  expect([steps, released]).toEqual([3, 3]);
});
