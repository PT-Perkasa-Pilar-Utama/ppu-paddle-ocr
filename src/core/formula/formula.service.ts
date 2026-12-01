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
 * the thread: 256 tokens took 5 s and 511 took 16 s on an Apple Silicon CPU.
 *
 * ponytail: each step reads the whole prefix again, so time grows faster than
 * the length. With a decoder exported with past key values, raise this to 511.
 */
const MAX_TOKENS = 256;

/** A formula read from the page. */
export type FormulaResult = {
  latex: string;
  /** Mean probability of the chosen tokens (0-1). */
  confidence: number;
};

/** One decoded token and its softmax probability. */
type TokenChoice = { id: number; probability: number };

/** Best class of one row of scores. */
function pickToken(scores: Float32Array): TokenChoice {
  let id = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[id]) id = i;
  let sum = 0;
  for (const score of scores) sum += Math.exp(score - scores[id]);
  return { id, probability: 1 / sum };
}

/** Reads a formula image as LaTeX with an encoder and a greedy decoder. */
export class FormulaService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly encoder: InferenceSession,
    private readonly decoder: InferenceSession,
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
    let total = 0;
    while (ids.length <= MAX_TOKENS) {
      const { id, probability } = await this.nextToken(ids, hidden);
      if (id === boundary) {
        const tokens = ids.slice(1);
        return {
          latex: this.tokenizer.decode(tokens),
          confidence: tokens.length > 0 ? total / tokens.length : 0,
        };
      }
      ids.push(id);
      total += probability;
    }
    // Cut-off LaTeX does not render, so an unfinished formula counts as unread.
    return { latex: "", confidence: 0 };
  }

  private async nextToken(ids: readonly number[], hidden: Tensor): Promise<TokenChoice> {
    const input = new this.platform.ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [
      1,
      ids.length,
    ]);
    try {
      const results = await this.decoder.run({ input_ids: input, encoder_hidden_states: hidden });
      const { data, dims } = takeFloatOutput(
        results,
        this.decoder.outputNames[0],
        "Formula decoder"
      );
      const classes = dims[2] ?? 0;
      if (classes === 0) throw new Error(`Formula decoder returned [${dims}].`);
      return pickToken(data.subarray(data.length - classes));
    } finally {
      input.dispose();
    }
  }
}
