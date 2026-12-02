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
      deskew: true,
      textlineOrientation: true,
      tables: true,
      formulas: true,
      scripts: [],
    });
    const some = buildDocumentOptions({
      "no-tables": true,
      "no-deskew": true,
      scripts: "v5-thai-mobile",
    });
    expect(some).toMatchObject({
      deskew: false,
      tables: false,
      formulas: true,
      scripts: ["v5-thai-mobile"],
    });
    expect(buildPdfOptions({ "no-text-layer": true, dpi: "150" })).toEqual({
      textLayer: "never",
      dpi: 150,
    });
  });

  test("--accurate-tables uses the larger models, and not with --no-tables", () => {
    expect(buildDocumentOptions({ "accurate-tables": true }).tables).toBe("accurate");
    const both = { "accurate-tables": true, "no-tables": true };
    expect(() => buildDocumentOptions(both)).toThrow("cannot be used together");
  });

  test("reject an unknown preset and a bad dpi", () => {
    expect(() => buildDocumentOptions({ scripts: "v5-klingon" })).toThrow("--scripts");
    expect(buildDocumentOptions({ scripts: "hebrew,v5-arabic-mobile" }).scripts).toEqual([
      "hebrew",
      "v5-arabic-mobile",
    ]);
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

  test("writes Markdown, with a heading per file only when there are several", async () => {
    const pdf = `${import.meta.dir}/fixtures/one-page.pdf`;
    const bad = join(folder, "unreadable.png");
    const output = join(folder, "out.md");
    writeFileSync(bad, "not an image");
    const flags = ["--no-formulas", "--no-tables", "--quiet", "-o", output];

    expect(await main(["document", pdf, ...flags])).toBe(0);
    expect(readFileSync(output, "utf-8")).toBe("Invoice 4471\n");

    expect(await main(["document", pdf, bad, ...flags])).toBe(1);
    const several = readFileSync(output, "utf-8");
    expect(several).toStartWith(`==> ${pdf} <==\nInvoice 4471\n\n==> ${bad} <==\nERROR: `);
  }, 120_000);

  test("needs at least one file, and each one must exist", async () => {
    expect(await main(["document"])).toBe(2);
    expect(await main(["document", join(folder, "missing.pdf")])).toBe(1);
  });
});
