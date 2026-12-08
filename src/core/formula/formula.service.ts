// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession, Tensor } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { PixelFormat } from "../document/image-tensor.js";
import {
  resizeRegion,
  runImageBatch,
  takeFloatOutput,
  writeCanvasToTensor,
} from "../document/image-tensor.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { FormulaTokenizer } from "./tokenizer.js";

const INPUT_SIZE = 384;
const FORMAT: PixelFormat = { order: "rgb", mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] };

/**
 * Longest formula, in tokens. The model has 512 positions, but decoding blocks
 * the thread: without a cache, 256 tokens took 5 s and 511 took 16 s on an
 * Apple Silicon CPU.
 *
 * ponytail: the cached decoder makes a step cost the same at any length, so
 * 511 is affordable there. Kept at 256 until longer formulas are measured.
 */
const MAX_TOKENS = 256;

/** A cache output of the decoder, and the input it becomes on the next step. */
const PRESENT = /^present\./;
const PAST = "past_key_values.";

/**
 * How the decoder runs. `"full"` is one graph that reads every token so far on
 * each step. `"cached"` is a first step that also returns the key and value
 * cache, and a step that reads one token and the cache.
 */
export type FormulaDecoder =
  | { kind: "full"; session: InferenceSession }
  | { kind: "cached"; first: InferenceSession; next: InferenceSession };

/** A formula read from the page. */
export type FormulaResult = {
  latex: string;
  /** Mean probability of the chosen tokens (0-1). */
  confidence: number;
};

/** One decoded token and its softmax probability. */
type TokenChoice = { id: number; probability: number };

/** The token chosen for one step, and the decoder's cache after it. */
type Step = TokenChoice & { cache: Map<string, Tensor> };

/** Best class of one row of scores. */
function pickToken(scores: Float32Array): TokenChoice {
  let id = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[id]) id = i;
  let sum = 0;
  for (const score of scores) sum += Math.exp(score - scores[id]);
  return { id, probability: 1 / sum };
}

/** The best token in the last row of the decoder's logits. */
function lastToken(
  results: InferenceSession.OnnxValueMapType,
  name: string | undefined
): TokenChoice {
  const { data, dims } = takeFloatOutput(results, name, "Formula decoder");
  const classes = dims[2] ?? 0;
  if (classes === 0) throw new Error(`Formula decoder returned [${dims}].`);
  return pickToken(data.subarray(data.length - classes));
}

/** Reads a formula image as LaTeX with an encoder and a greedy decoder. */
export class FormulaService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly encoder: InferenceSession,
    private readonly decoder: FormulaDecoder,
    private readonly tokenizer: FormulaTokenizer
  ) {}

  /** The formula in `region`; `latex` is empty when it is blank or too long to read. */
  public async run(canvas: CoreCanvas, region: Box): Promise<FormulaResult> {
    const resized = resizeRegion(this.platform, canvas, region, INPUT_SIZE, INPUT_SIZE);
    const tensor = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
    writeCanvasToTensor(resized, FORMAT, tensor, INPUT_SIZE, INPUT_SIZE);

    const encoded = await runImageBatch(
      this.platform,
      this.encoder,
      tensor,
      [1, 3, INPUT_SIZE, INPUT_SIZE],
      "Formula encoder"
    );
    const hiddenName = this.encoder.outputNames[0];
    const hidden = hiddenName === undefined ? undefined : encoded[hiddenName];
    if (!hidden) throw new Error("Formula encoder returned no output.");

    try {
      return await this.decode(hidden);
    } finally {
      hidden.dispose();
    }
  }

  private async decode(hidden: Tensor): Promise<FormulaResult> {
    const { boundary } = this.tokenizer;
    const ids = [boundary];
    let cache = new Map<string, Tensor>();
    let total = 0;
    try {
      while (ids.length <= MAX_TOKENS) {
        const step = await this.nextToken(ids, hidden, cache);
        cache = step.cache;
        if (step.id === boundary) {
          const tokens = ids.slice(1);
          return {
            latex: this.tokenizer.decode(tokens),
            confidence: tokens.length > 0 ? total / tokens.length : 0,
          };
        }
        ids.push(step.id);
        total += step.probability;
      }
      // Cut-off LaTeX does not render, so an unfinished formula counts as unread.
      return { latex: "", confidence: 0 };
    } finally {
      for (const tensor of cache.values()) tensor.dispose();
    }
  }

  /**
   * One decoder step. The full decoder reads every token so far; the cached
   * one reads the last token and `cache`, whose replaced tensors it releases.
   */
  private async nextToken(
    ids: readonly number[],
    hidden: Tensor,
    cache: Map<string, Tensor>
  ): Promise<Step> {
    const { decoder } = this;
    const fed = decoder.kind === "full" ? ids : ids.slice(-1);
    const input = new this.platform.ort.Tensor("int64", BigInt64Array.from(fed.map(BigInt)), [
      1,
      fed.length,
    ]);
    try {
      // A cached decoder reads the encoder states once, on its first step.
      const withCache = decoder.kind === "cached" && cache.size > 0;
      let session: InferenceSession;
      if (decoder.kind === "full") session = decoder.session;
      else session = withCache ? decoder.next : decoder.first;
      const results = await session.run(
        withCache
          ? { input_ids: input, ...Object.fromEntries(cache) }
          : { input_ids: input, encoder_hidden_states: hidden }
      );
      // Outputs the step keeps; every other one is released when it ends, so
      // a full decoder that also returns a cache does not leak it.
      const kept = new Set<Tensor>();
      try {
        if (decoder.kind === "full")
          return { ...lastToken(results, session.outputNames[0]), cache };
        // The step returns only the decoder's half of the cache; the encoder's
        // half from the first step stays.
        const next = new Map(cache);
        const replaced: Tensor[] = [];
        for (const [name, value] of Object.entries(results)) {
          if (!PRESENT.test(name)) continue;
          const key = name.replace(PRESENT, PAST);
          const old = cache.get(key);
          if (old) replaced.push(old);
          next.set(key, value);
        }
        if (next.size === 0) throw new Error("Formula decoder returned no key and value cache.");
        const token = lastToken(results, session.outputNames[0]);
        for (const tensor of next.values()) kept.add(tensor);
        // Replaced tensors go only after the step succeeded: on an error,
        // decode() releases `cache`, which still holds them.
        for (const tensor of replaced) tensor.dispose();
        return { ...token, cache: next };
      } finally {
        for (const tensor of Object.values(results)) if (!kept.has(tensor)) tensor.dispose();
      }
    } finally {
      input.dispose();
    }
  }
}
