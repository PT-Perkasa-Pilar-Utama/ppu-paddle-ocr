// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { decodeNrtr } from "../src/core/recognition/nrtr.js";

/** Probabilities over 4 special tokens, the characters a b c, and the space after them. */
const step = (likeliest: number, probability = 0.9): Float32Array => {
  const row = new Float32Array(8).fill((1 - probability) / 7);
  row[likeliest] = probability;
  return row;
};
const A = 4;
const B = 5;
const SPACE = 7;
const END = 3;

describe("NRTR decoding", () => {
  test("adds the likeliest token until the end token", async () => {
    const plan = [step(A), step(B, 0.7), step(SPACE), step(A), step(END)];
    const seen: number[][] = [];
    const reading = await decodeNrtr(
      async (tokens) => {
        seen.push([...tokens]);
        return plan[seen.length - 1] ?? step(END);
      },
      ["a", "b", "c"]
    );

    expect(reading.text).toBe("ab a");
    expect(reading.confidence).toBeCloseTo((0.9 + 0.7 + 0.9 + 0.9) / 4);
    // Each step sees the start token and the tokens chosen before it.
    expect(seen.at(-1)).toEqual([2, A, B, SPACE, A]);
  });

  test("stops after 100 tokens, and gives nothing for an empty line", async () => {
    const long = await decodeNrtr(async () => step(A), ["a"]);
    expect(long.text).toHaveLength(100);
    const empty = await decodeNrtr(async () => step(END), ["a"]);
    expect(empty).toEqual({ text: "", confidence: 0 });
  });
});
