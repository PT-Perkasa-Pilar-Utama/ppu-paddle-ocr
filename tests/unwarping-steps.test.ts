// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";

import { predictGrid } from "../src/core/unwarping/steps.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

const platform = new NodePlatformProvider();
const input = new Float32Array(3 * 712 * 488);

/** A session with these names, whose run returns `outputs`. */
function session(
  inputNames: string[],
  outputNames: string[],
  outputs: InferenceSession.OnnxValueMapType = {}
): InferenceSession {
  // SAFETY: predictGrid reads only these members of a session.
  return { inputNames, outputNames, run: async () => outputs } as unknown as InferenceSession;
}

test("a grid model without an input or an output is an error", async () => {
  await expect(predictGrid(platform, session([], ["grid"]), input)).rejects.toThrow(
    "declares no input or no output"
  );
  await expect(predictGrid(platform, session(["image"], []), input)).rejects.toThrow(
    "declares no input or no output"
  );
});

test("a grid model whose output is missing or not float32 is an error", async () => {
  await expect(predictGrid(platform, session(["image"], ["grid"]), input)).rejects.toThrow(
    'output "grid" is missing or not float32'
  );
  const ints = new platform.ort.Tensor("int32", new Int32Array(4), [1, 2, 1, 2]);
  await expect(
    predictGrid(platform, session(["image"], ["grid"], { grid: ints }), input)
  ).rejects.toThrow('output "grid" is missing or not float32');
});
