// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession, Tensor } from "onnxruntime-common";
import type { Box } from "../../interface.js";
import type { RecognitionResult } from "../base-recognition.service.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";

/** Height of the model's input, in pixels. */
const HEIGHT = 48;
/** The input's width is padded to a multiple of this. */
const WIDTH_STEP = 16;
/** A line has at most this many characters. */
const MAX_TOKENS = 100;
/** Token numbers of the model. The characters of its list follow. */
const START = 2;
const END = 3;
const FIRST_CHARACTER = 4;

/** The model's probabilities for the next token, given the tokens so far. */
export type NextToken = (tokens: readonly number[]) => Promise<Float32Array>;

/**
 * Greedy decoding of an NRTR model: start with the start token, then add the
 * likeliest token until the end token. The token after the characters is a
 * space; other tokens add nothing. The confidence is the mean probability of
 * the chosen tokens.
 */
export async function decodeNrtr(
  next: NextToken,
  characters: readonly string[]
): Promise<{ text: string; confidence: number }> {
  const tokens = [START];
  let text = "";
  let total = 0;
  for (let step = 0; step < MAX_TOKENS; step++) {
    const probabilities = await next(tokens);
    let best = 0;
    for (let k = 1; k < probabilities.length; k++) {
      if (probabilities[k] > probabilities[best]) best = k;
    }
    if (best === END) break;
    tokens.push(best);
    total += probabilities[best];
    const index = best - FIRST_CHARACTER;
    if (index >= 0 && index < characters.length) text += characters[index];
    else if (index === characters.length) text += " ";
  }
  const chosen = tokens.length - 1;
  return { text, confidence: chosen > 0 ? total / chosen : 0 };
}

/**
 * Reads lines with an NRTR model in two parts: an encoder that reads the
 * image once, and a step that gives the next token. Its output is in reading
 * order, unlike Paddle's CTC models, which read right-to-left text as it looks.
 *
 * ponytail: one box at a time, and no hooks such as turned-line checks. Batch
 * the encoder, and apply the hooks, if a page with many boxes is too slow.
 */
export class NrtrRecognitionService {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly encoder: InferenceSession,
    private readonly step: InferenceSession,
    private readonly characters: readonly string[]
  ) {}

  /** One reading per box, in the order of the boxes. */
  public async run(canvas: CoreCanvas, boxes: readonly Box[]): Promise<RecognitionResult[]> {
    const results: RecognitionResult[] = [];
    for (const box of boxes) {
      if (box.width < 1 || box.height < 1) continue;
      const memory = await this.encode(canvas, box);
      try {
        const reading = await decodeNrtr((tokens) => this.next(memory, tokens), this.characters);
        results.push({ ...reading, box });
      } finally {
        memory.dispose();
      }
    }
    return results;
  }

  /** The crop at height 48, padded white to a width step, as BGR in -1 to 1. */
  private async encode(canvas: CoreCanvas, box: Box): Promise<Tensor> {
    const scaled = Math.max(1, Math.round((box.width * HEIGHT) / box.height));
    const width = Math.ceil(scaled / WIDTH_STEP) * WIDTH_STEP;
    const crop = this.platform.createCanvas(width, HEIGHT);
    const ctx = crop.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, HEIGHT);
    ctx.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, scaled, HEIGHT);
    const rgba = ctx.getImageData(0, 0, width, HEIGHT).data;
    const plane = width * HEIGHT;
    const pixels = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) pixels[c * plane + i] = rgba[i * 4 + (2 - c)] / 127.5 - 1;
    }
    const input = new this.platform.ort.Tensor("float32", pixels, [1, 3, HEIGHT, width]);
    try {
      const [name] = this.encoder.outputNames;
      const output =
        name === undefined ? undefined : (await this.encoder.run({ image: input }))[name];
      if (!output) throw new Error("The NRTR encoder returned no output.");
      return output;
    } finally {
      input.dispose();
    }
  }

  private async next(memory: Tensor, tokens: readonly number[]): Promise<Float32Array> {
    const sequence = BigInt64Array.from(tokens.map((token) => BigInt(token)));
    const input = new this.platform.ort.Tensor("int64", sequence, [1, tokens.length]);
    try {
      const [name] = this.step.outputNames;
      const output =
        name === undefined ? undefined : (await this.step.run({ memory, dec_seq: input }))[name];
      if (!output || !(output.data instanceof Float32Array)) {
        throw new Error("The NRTR step returned no float32 output.");
      }
      const width = output.dims.at(-1) ?? 0;
      const last = Float32Array.from(output.data.subarray(output.data.length - width));
      output.dispose();
      return last;
    } finally {
      input.dispose();
    }
  }
}
