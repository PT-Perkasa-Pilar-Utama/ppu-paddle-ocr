// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { expect, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";

import { loadDocument } from "../src/core/document/load.js";
import type { ModelRole, PaddleOptions } from "../src/interface.js";
import { FORMULA_MODEL } from "../src/model-catalogue.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";

/** Exposes the merged options, which a fallback changes. */
class ProbeService extends PaddleOcrService {
  public get merged(): PaddleOptions {
    return this.options;
  }
}

test("a model whose provider is missing opens on the CPU, and only its list changes", async () => {
  const errors: unknown[] = [];
  const service = new ProbeService({
    sessions: {
      detection: {
        executionProviders: ["no-such-provider"],
        onSessionFallback: (error) => errors.push(error),
      },
    },
  });
  try {
    await service.initialize();
    expect(errors).toHaveLength(1);
    expect(service.merged.sessions?.detection?.executionProviders).toEqual(["cpu"]);
    expect(service.merged.session?.executionProviders).toEqual(["cpu"]);
  } finally {
    await service.destroy();
  }
}, 120_000);

test("the document loader opens each model with its role", async () => {
  const roles: ModelRole[] = [];
  const tokenizer = new TextEncoder().encode(JSON.stringify({ model: { vocab: { "</s>": 2 } } }));
  const loaded = await loadDocument(
    new NodePlatformProvider(),
    { document: { enabled: true, tables: "accurate" } },
    async (_source, url) =>
      url === FORMULA_MODEL.tokenizer ? tokenizer.buffer : new ArrayBuffer(0),
    async (_data, role) => {
      roles.push(role);
      // SAFETY: the loader only builds the services and releases the sessions.
      return { release: async () => {} } as unknown as InferenceSession;
    }
  );
  await loaded.release();
  expect(roles).toEqual([
    "layout",
    "orientation",
    "textlineOrientation",
    "table",
    "accurateTable",
    "tableCells",
    "formulaEncoder",
    "formulaDecoder",
    "formulaDecoder",
  ]);
});
