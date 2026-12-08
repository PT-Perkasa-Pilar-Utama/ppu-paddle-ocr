// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { DocumentPage, DocumentPageResult } from "../src/index.js";
import { PaddleOcrService } from "../src/index.js";
import { countPdfPages, finishPages, recognizePdf, recognizePdfStream } from "../src/pdf/index.js";
import type { PdfChar } from "../src/pdf/pdf-char.js";
import { readTextLayer } from "../src/pdf/text-layer.js";
import type { PdfImage } from "./pdf-fixture.js";
import { buildPdf } from "./pdf-fixture.js";

const text = (x: number, y: number, value: string): string =>
  `BT /F1 16 Tf ${x} ${y} Td (${value}) Tj ET\n`;

describe("PDF text layer", () => {
  const chars = (value: string, change: Partial<PdfChar> = {}): PdfChar[] =>
    [...value].map((character, i) => ({
      code: character.codePointAt(0) ?? 0,
      box: { x: i * 10, y: 0, width: 9, height: 12 },
      visible: true,
      angle: 0,
      font: 1,
      ...change,
    }));

  test("splits words at spaces and wide gaps", () => {
    const far = chars("c", { box: { x: 80, y: 0, width: 9, height: 12 } });
    const layer = readTextLayer([...chars("ab cd"), ...far]);
    expect(layer?.words.map((word) => word.text)).toEqual(["ab", "cd", "c"]);
  });

  describe("code 2", () => {
    /** One line per string, where "^" is code 2 and every character is in one font. */
    const lines = (...texts: [string, number][]): PdfChar[] =>
      texts.flatMap(([value, font], row) =>
        [...value, "\n"].map((character, i) => ({
          code: character === "^" ? 2 : (character.codePointAt(0) ?? 0),
          box: character === "\n" ? null : { x: i * 10, y: row * 30, width: 9, height: 12 },
          visible: true,
          angle: 0,
          font,
        }))
      );
    const words = (...texts: [string, number][]) =>
      readTextLayer(lines(...texts))?.words.map((word) => word.text);
    const plain = Array.from({ length: 30 }, (): [string, number] => ["plain words here", 1]);

    test("is a hyphen at the end of a line", () => {
      expect(words(["a long^", 1], ["word", 1], ...plain)?.slice(0, 3)).toEqual([
        "a",
        "long-",
        "word",
      ]);
    });

    // One font gave it for a delta, inside lines and at their ends.
    test("is not a hyphen in a font that also has it inside a line", () => {
      const found = words(["of ^ receptor", 2], ["and ^", 2], ["a long^", 1], ...plain);
      expect(found?.slice(0, 6)).toEqual(["of", "receptor", "and", "a", "long-", "plain"]);
    });
  });

  test("leaves the page to OCR when the text is hidden, undecodable or turned", () => {
    expect(readTextLayer([])).toBeNull();
    expect(readTextLayer(chars("hidden", { visible: false }))).toBeNull();
    expect(readTextLayer([...chars("ok"), ...chars("x", { code: 0xe001 })])).toBeNull();
    expect(readTextLayer(chars("turned", { angle: Math.PI / 2 }))).toBeNull();
    expect(readTextLayer(chars("full", { angle: Math.PI * 2 }))?.words).toHaveLength(1);
  });
});

test("countPdfPages counts pages and rejects a damaged file", async () => {
  const page = { content: text(72, 700, "Page") };
  expect(await countPdfPages(buildPdf([page, page, page]))).toBe(3);
  await expect(countPdfPages(new Uint8Array([1, 2, 3]))).rejects.toThrow("could not be opened");
});

describe("a recognizer wrapper", () => {
  const pdf = buildPdf(["One", "Two", "Three"].map((word) => ({ content: text(72, 700, word) })));
  /** Reads each page as its text layer, and adds the field `rendered`. */
  const wrapper = {
    rendered: [] as string[],
    recognizeDocumentPage: async (page: DocumentPage) => {
      const words = (page.knownText ?? []).map((item) => item.text).join(" ");
      wrapper.rendered.push(words);
      const result: DocumentPageResult = {
        markdown: words,
        text: words,
        blocks: [],
        rotation: 0,
        skew: 0,
        textSource: "known",
      };
      return { ...result, words: words.length, pageNumber: 99 };
    },
  };

  test("renders only the pages asked for, in that order", async () => {
    wrapper.rendered = [];
    const pages = await recognizePdf(wrapper, pdf, { pages: [3, 1] });
    expect(wrapper.rendered).toEqual(["Three", "One"]);
    expect(pages.map((page) => [page.pageNumber, page.text])).toEqual([
      [3, "Three"],
      [1, "One"],
    ]);
  });

  test("passes the wrapper's own fields on, except those the reader sets", async () => {
    const pages = [];
    for await (const page of recognizePdfStream(wrapper, pdf, { pages: [2] })) pages.push(page);
    const [page] = pages;
    // Typed: `words` is the wrapper's number, and `textSource` is gone.
    const words: number | undefined = page?.words;
    expect(words).toBe(3);
    expect(page?.pageNumber).toBe(2);
    expect(page?.source).toBe("text-layer");
    expect(page && "textSource" in page).toBe(false);
  });

  test("rejects a page listed twice", async () => {
    await expect(recognizePdf(wrapper, pdf, { pages: [1, 2, 1] })).rejects.toThrow(
      "pages lists page 1 more than once."
    );
  });

  test("chunks read separately and finished together match one read", async () => {
    const chunks = [[1, 2], [3]];
    const parts = [];
    for (const pages of chunks) {
      for await (const page of recognizePdfStream(wrapper, pdf, { pages })) parts.push(page);
    }
    expect(finishPages(parts, false)).toEqual(await recognizePdf(wrapper, pdf));
  });

  test("rejects a page that is not in the PDF", async () => {
    for (const bad of [0, 4, 1.5]) {
      await expect(recognizePdf(wrapper, pdf, { pages: [1, bad] })).rejects.toThrow(
        `pages must be whole numbers from 1 to 3, got ${bad}.`
      );
    }
  });
});

test("a failed pdfium download is reported, and the next call tries again", async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/pdfium-loading.ts`], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const result = JSON.parse(await new Response(child.stdout).text());

  expect(result.firstError).toContain("HTTP 503");
  expect([result.second, result.third]).toEqual([1, 1]);
  // One failed request and one good one; the third call reuses the module.
  expect(result.requests).toBe(2);
  expect(await child.exited).toBe(0);
}, 30_000);

describe("recognizePdf", () => {
  const service = new PaddleOcrService({
    document: { enabled: true, tables: false, formulas: false },
  });
  let scan: PdfImage;

  beforeAll(async () => {
    const source = await loadImage(`${import.meta.dir}/fixtures/document-page.png`);
    const canvas = createCanvas(source.width, source.height);
    canvas.getContext("2d").drawImage(source, 0, 0);
    const { width, height } = canvas;
    scan = { jpeg: new Uint8Array(canvas.toBuffer("image/jpeg", 92)), width, height };
    await service.initialize();
  }, 120_000);

  afterAll(async () => {
    await service.destroy();
  });

  test("uses the text layer of a digital page and numbers the pages", async () => {
    const pdf = buildPdf([
      { content: text(72, 700, "Exact O0 l1 code: 8B-B8") },
      { content: text(72, 700, "Second page") },
    ]);
    const pages = [];
    for await (const page of recognizePdfStream(service, pdf)) pages.push(page);

    expect(pages.map((page) => [page.pageNumber, page.source])).toEqual([
      [1, "text-layer"],
      [2, "text-layer"],
    ]);
    expect(pages[0]?.text).toBe("Exact O0 l1 code: 8B-B8");
    expect(pages[1]?.text).toBe("Second page");
    expect([pages[0]?.width, pages[0]?.height]).toEqual([1700, 2200]);
  }, 60_000);

  test("reads a scan whose only real text is a stamp", async () => {
    const content = `q 560 0 0 792 26 0 cm /Im1 Do Q\n${text(400, 20, "STAMP-4471")}`;
    const [page] = await recognizePdf(service, buildPdf([{ content, image: scan }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toContain("STAMP-4471");
    expect(page?.text).toContain("Harbor crews record the water level");
    expect(page?.text).toContain("Cedar rose the most");
  }, 60_000);

  test("ignores a hidden text layer and reads the scan", async () => {
    const hidden = `BT 3 Tr /F1 16 Tf 72 640 Td (wrong hidden words) Tj ET\n`;
    const content = `q 560 0 0 792 26 0 cm /Im1 Do Q\n${hidden}`;
    const [page] = await recognizePdf(service, buildPdf([{ content, image: scan }]));

    expect(page?.source).toBe("ocr");
    expect(page?.text).not.toContain("wrong hidden words");
    expect(page?.text).toContain("Harbor crews record the water level");
  }, 60_000);

  const paragraph = [
    "The harbor office records every ship",
    "that enters the port during the day",
    "and sends the list to the customs team",
    "before the evening shift takes over",
  ];
  const drawn = paragraph.map((value, i) => text(72, 700 - i * 30, value)).join("");

  // A comma or a period is small and low, and quotes and hyphens are small and
  // high. None of them starts a new line or a new word.
  test("keeps punctuation with its words", async () => {
    const lines = [
      "Smith, J., and Lee, K. (2020). See www.a.example.org; it costs 3.50.",
      'She said: "well-known, is it?" - and left... * 12,450.00 * e-mail',
      "x_y = a.b, then; c: d, e. f g^ h~ i- j",
    ];
    const content = lines
      .map((value, i) =>
        text(
          40,
          700 - i * 40,
          value.replace(/[()]/g, (c) => `\\${c}`)
        )
      )
      .join("");
    const [page] = await recognizePdf(service, buildPdf([{ content }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text.split("\n")).toEqual(lines);
  }, 60_000);

  test("reads the page when its text decodes to something else", async () => {
    const [page] = await recognizePdf(
      service,
      buildPdf([{ content: drawn, font: "wrongUnicode" }])
    );

    expect(page?.source).toBe("ocr");
    expect(page?.text).toContain("The harbor office records every ship");
    // "harbor", 13 letters on.
    expect(page?.text).not.toContain("uneobe");
  }, 60_000);

  test("reads the scan when other text is painted under it", async () => {
    const under = paragraph.map((value, i) => text(72, 650 - i * 60, value)).join("");
    const content = `${under}q 560 0 0 792 26 0 cm /Im1 Do Q`;
    const [page] = await recognizePdf(service, buildPdf([{ content, image: scan }]));

    expect(page?.source).toBe("ocr");
    expect(page?.text).toContain("Harbor crews record the water level");
    expect(page?.text).not.toContain("customs team");
  }, 60_000);

  test("keeps the text layer when it matches the page", async () => {
    const [page] = await recognizePdf(service, buildPdf([{ content: drawn }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toBe(paragraph.join("\n"));
  }, 60_000);

  test.each([90, 180, 270])(
    "keeps text that /Rotate %i makes upright",
    async (rotate) => {
      // Turned in the page's own space by as much as /Rotate turns it back.
      const matrix = {
        90: "0 1 -1 0 300 200",
        180: "-1 0 0 -1 400 400",
        270: "0 -1 1 0 300 600",
      }[rotate];
      const content = `BT /F1 20 Tf ${matrix} Tm (Upright, after turning. 12,450.00) Tj ET`;
      const [page] = await recognizePdf(service, buildPdf([{ content, rotate }]));

      expect(page?.source).toBe("text-layer");
      expect(page?.text).toBe("Upright, after turning. 12,450.00");
    },
    60_000
  );

  test("keeps slanted words on a line of upright ones", async () => {
    // A PDF can slant an upright font to make italics. The line is still level.
    const content =
      "BT /F1 20 Tf 1 0 0 1 72 700 Tm (Upright words) Tj " +
      "1 0 0.3 1 206 700 Tm (and slanted words) Tj " +
      "1 0 0 1 378 700 Tm (together.) Tj ET";
    const [page] = await recognizePdf(service, buildPdf([{ content }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toBe("Upright words and slanted words together.");
  }, 60_000);

  test("does not read part of a known word again", async () => {
    // Text detection also finds the tail of the first "p" here.
    const content =
      "BT /F1 20 Tf 1 0 0 1 72 700 Tm (Upright words) Tj " +
      "1 0 0 1 206 700 Tm (and slanted words) Tj " +
      "1 0 0 1 378 700 Tm (together.) Tj ET";
    const [page] = await recognizePdf(service, buildPdf([{ content }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toBe("Upright words and slanted words together.");
  }, 60_000);

  test("fills in a minus sign the PDF cannot decode", async () => {
    const content = text(72, 700, "The balance changed by -12,450.00 during the last year");
    const [page] = await recognizePdf(service, buildPdf([{ content, font: "undecodableHyphen" }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toBe("The balance changed by -12,450.00 during the last year");
  }, 60_000);

  test("corrects an equals sign the PDF gives as a digit", async () => {
    const line = (y: number, before: string, after: string): string =>
      `BT /F1 20 Tf 72 ${y} Td (${before}) Tj /F4 20 Tf (=) Tj /F1 20 Tf (${after}) Tj ET\n`;
    const content =
      line(700, "The first group had n", "48 people in all") +
      line(640, "The second group had n", "62 people in all");
    const [page] = await recognizePdf(service, buildPdf([{ content }]));

    expect(page?.source).toBe("text-layer");
    expect(page?.text).toContain("n=48");
    expect(page?.text).toContain("n=62");
  }, 60_000);

  test("can read every page with OCR", async () => {
    const pdf = buildPdf([{ content: text(72, 700, "Printed words on a page") }]);
    const [page] = await recognizePdf(service, pdf, { textLayer: "never", dpi: 150 });

    expect(page?.source).toBe("ocr");
    expect(page?.text).toContain("Printed words on a page");
    expect(page?.width).toBe(1275);
  }, 60_000);

  test("rejects a file that is not a PDF and a bad dpi", async () => {
    await expect(recognizePdf(service, new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "could not be opened"
    );
    await expect(recognizePdf(service, buildPdf([]), { dpi: 0 })).rejects.toThrow("dpi");
  });
});
