// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildDocumentOptions, buildPdfOptions } from "../src/cli/document.js";
import { main } from "../src/cli/run.js";
import { buildPdf } from "./pdf-fixture.js";

describe("document flags", () => {
  test("turn the pipeline on and single stages off", () => {
    expect(buildDocumentOptions({})).toEqual({
      enabled: true,
      orientation: true,
      textlineOrientation: true,
      tables: true,
      formulas: true,
      scripts: [],
    });
    const some = buildDocumentOptions({ "no-tables": true, scripts: "v5-thai-mobile" });
    expect(some).toMatchObject({ tables: false, formulas: true, scripts: ["v5-thai-mobile"] });
    expect(buildPdfOptions({ "no-text-layer": true, dpi: "150" })).toEqual({
      textLayer: "never",
      dpi: 150,
    });
  });

  test("reject an unknown preset and a bad dpi", () => {
    expect(() => buildDocumentOptions({ scripts: "v5-klingon" })).toThrow("--scripts");
    expect(() => buildPdfOptions({ dpi: "high" })).toThrow("--dpi");
  });
});

describe("document command", () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "ppu-document-"));
  });

  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  test("reads images and PDFs, and reports a bad file without losing the others", async () => {
    const pdf = join(folder, "two-pages.pdf");
    const bad = join(folder, "bad.png");
    const output = join(folder, "out.json");
    const line = (value: string): string => `BT /F1 16 Tf 72 700 Td (${value}) Tj ET`;
    writeFileSync(
      pdf,
      buildPdf([{ content: line("First page") }, { content: line("Second page") }])
    );
    writeFileSync(bad, "not an image");

    const image = `${import.meta.dir}/fixtures/inline-formula.png`;
    const flags = ["--no-formulas", "--no-tables", "--json", "--quiet", "-o", output];
    const code = await main(["document", pdf, bad, image, ...flags]);
    const entries = JSON.parse(readFileSync(output, "utf-8"));

    expect(code).toBe(1);
    expect(entries).toMatchObject([
      { status: "fulfilled", pages: [{ text: "First page" }, { text: "Second page" }] },
      { status: "rejected" },
      { status: "fulfilled" },
    ]);
    expect(entries[2].pages[0].markdown).toContain("tested many times");
  }, 120_000);
});
