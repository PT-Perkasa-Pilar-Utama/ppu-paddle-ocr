// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getPlatform, setPlatform } from "ppu-ocv";

import {
  DEFAULT_MODEL,
  FORMULA_MODEL,
  LAYOUT_MODEL_URL,
  PAGE_ORIENTATION_MODEL_URL,
  TABLE_MODEL_URL,
  TEXTLINE_ORIENTATION_MODEL_URL,
} from "../src/model-catalogue.js";
import type { ModelPathOptions } from "../src/interface.js";
import { recognizePdf } from "../src/pdf/index.js";
import { cachePathFor } from "../src/processor/model-cache.js";
import { PaddleOcrService as NodePaddleOcrService } from "../src/processor/paddle-ocr.service.js";
import type * as Web from "../src/web/index.js";
import type { PaddleOcrService } from "../src/web/paddle-ocr.service.web.js";
import { buildPdf } from "./pdf-fixture.js";
import { installWebCanvas, uninstallWebCanvas } from "./web-canvas-polyfill.js";

/**
 * Every document model on onnxruntime-web (WASM) and the browser canvas path.
 * The Node suite covers the logic. Setup follows web-unwarping.test.ts.
 */
describe("document pipeline on the web runtime", () => {
  let service: PaddleOcrService;
  let web: typeof Web;
  let model: ModelPathOptions;
  let savedPlatform: ReturnType<typeof getPlatform>;

  beforeAll(async () => {
    await NodePaddleOcrService.downloadModels({ document: true });
    const cached = (url: string): Promise<ArrayBuffer> => Bun.file(cachePathFor(url)).arrayBuffer();
    model = {
      detection: await cached(DEFAULT_MODEL.detection),
      recognition: await cached(DEFAULT_MODEL.recognition),
      charactersDictionary: await cached(DEFAULT_MODEL.charactersDictionary),
      layout: await cached(LAYOUT_MODEL_URL),
      orientation: await cached(PAGE_ORIENTATION_MODEL_URL),
      textlineOrientation: await cached(TEXTLINE_ORIENTATION_MODEL_URL),
      table: await cached(TABLE_MODEL_URL),
      formulaEncoder: await cached(FORMULA_MODEL.encoder),
      formulaDecoder: await cached(FORMULA_MODEL.decoder),
      formulaDecoderWithPast: await cached(FORMULA_MODEL.decoderWithPast),
      formulaTokenizer: await cached(FORMULA_MODEL.tokenizer),
    };

    savedPlatform = getPlatform();
    installWebCanvas();
    web = await import("../src/web/index.js");
    service = new web.PaddleOcrService({
      model,
      document: { enabled: true },
      session: { executionProviders: ["wasm"] },
    });
    await service.initialize();
  }, 120_000);

  afterAll(async () => {
    if (service) await service.destroy();
    if (!savedPlatform) return;
    uninstallWebCanvas();
    setPlatform(savedPlatform);
  });

  test("reads columns, a merged table and a formula", async () => {
    const page = await Bun.file(`${import.meta.dir}/fixtures/document-page.png`).arrayBuffer();
    const start = performance.now();
    const { markdown } = await service.recognizeDocument(page);
    console.log(`document page on WASM: ${(performance.now() - start).toFixed(0)} ms`);

    expect(markdown).toContain('<td rowspan="2">Harbor</td><td colspan="2">Mean level</td>');
    expect(markdown).toContain("\\frac { a + b } { c - d }");
    expect(markdown.indexOf("Harbor crews")).toBeLessThan(markdown.indexOf("Each sensor"));
  }, 120_000);

  test("orient() uses the document pipeline's classifier", async () => {
    const page = await Bun.file(`${import.meta.dir}/fixtures/document-page.png`).arrayBuffer();
    const { rotation, confidence } = await service.orient(page);
    expect(rotation).toBe(0);
    expect(confidence).toBeGreaterThan(0.6);
  }, 60_000);

  test("ocrDocument turns the pipeline on and keeps the stages that are off", async () => {
    const page = await Bun.file(`${import.meta.dir}/fixtures/inline-formula.png`).arrayBuffer();
    const { markdown } = await web.ocrDocument(page, {
      model,
      session: { executionProviders: ["wasm"] },
      document: { tables: false, formulas: false },
    });

    expect(markdown).toContain("tested many times");
    expect(markdown).not.toContain("$");
  }, 120_000);

  test("reads a PDF page", async () => {
    const pdf = buildPdf([{ content: "BT /F1 16 Tf 72 700 Td (Invoice 4471) Tj ET" }]);
    const [page] = await recognizePdf(service, pdf, { dpi: 100 });
    expect(page?.text).toBe("Invoice 4471");
  }, 120_000);
});
