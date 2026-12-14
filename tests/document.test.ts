// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { CoreCanvas } from "../src/core/platform.js";
import { boxBeforeTurn, rotateCanvas } from "../src/core/orientation/rotate.js";
import { straighten } from "../src/core/orientation/skew.js";
import { MODEL_PRESETS, ocrDocument, PaddleOcrService } from "../src/index.js";
import { NodePlatformProvider } from "../src/processor/platform.node.js";
import { loadReceiptFixture } from "./unwarping-fixture.js";

const fixture = (name: string): Promise<ArrayBuffer> =>
  Bun.file(`${import.meta.dir}/fixtures/${name}`).arrayBuffer();

const platformCanvas = (image: ArrayBuffer): Promise<CoreCanvas> =>
  new NodePlatformProvider().canvas.prepareCanvas(image);

const TABLE_HTML =
  '<table><tr><td rowspan="2">Harbor</td><td colspan="2">Mean level</td></tr>' +
  "<tr><td>2020</td><td>2025</td></tr><tr><td>Alder</td><td>412</td><td>418</td></tr>" +
  "<tr><td>Birch</td><td>395</td><td>401</td></tr>" +
  "<tr><td>Cedar</td><td>377</td><td>389</td></tr></table>";

describe("document pipeline", () => {
  const platform = new NodePlatformProvider();
  const service = new PaddleOcrService({
    document: { enabled: true, scripts: ["v5-thai-mobile"] },
  });
  let page: ArrayBuffer;

  beforeAll(async () => {
    page = await fixture("document-page.png");
    await service.initialize();
  }, 120_000);

  afterAll(async () => {
    await service.destroy();
  });

  test("reads columns, a merged table and a formula in order", async () => {
    const { markdown, blocks, rotation } = await service.recognizeDocument(page);
    const inOrder = [
      "Tide Levels",
      "Harbor crews",
      "Each sensor",
      "\\frac { a + b } { c - d }",
      "Table 1",
      TABLE_HTML,
      "All three harbors",
    ].map((part) => markdown.indexOf(part));

    expect(rotation).toBe(0);
    expect(inOrder).not.toContain(-1);
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));
    expect(markdown).toStartWith("# Tide Levels in Northern Harbors\n\n## 1 Introduction");
    // The layout model misses the page number at the bottom.
    expect(markdown).toEndWith("nine months out of ten.");
    expect(blocks.at(-1)).toMatchObject({ label: "number", text: "7" });
    expect(markdown).not.toContain("Harbor Survey Report");
    expect(blocks.some((block) => block.text === "Harbor Survey Report")).toBe(true);
  }, 60_000);

  // Two lines of Li Bai's "Quiet Night Thought" with its title set vertically
  // beside them. The page rule alone called the title horizontal and joined
  // it to the first line.
  test("keeps a vertical title beside horizontal lines on a line of its own", async () => {
    const { text } = await service.recognizeDocument(
      await fixture("vertical-title-beside-lines.png")
    );
    expect(text.split("\n")).toEqual([
      "\u5e8a\u524d\u660e\u6708\u5149\u7591\u662f\u5730\u4e0a\u971c",
      "\u4e3e\u5934\u671b\u660e\u6708\u4f4e\u5934\u601d\u6545\u4e61",
      "\u9759\u591c\u601d",
    ]);
  }, 60_000);

  test("reads a two-character vertical label beside horizontal lines", async () => {
    const { text } = await service.recognizeDocument(await fixture("vertical-two-characters.png"));
    expect(text.split("\n").at(-1)).toBe("\u51fa\u53e3");
  }, 60_000);

  test("turns an upside-down page and returns boxes of the input image", async () => {
    const upright = await platform.canvas.prepareCanvas(page);
    const turned = rotateCanvas(platform, upright, 180);
    const result = await service.recognizeDocument(turned);
    const table = result.blocks.find((block) => block.type === "table");

    expect(result.rotation).toBe(180);
    expect(result.markdown).toContain(TABLE_HTML);
    // The table's ruled frame is 200,920 to 1040,1195 on the upright page.
    expect(Math.abs((table?.box.x ?? 0) - (1240 - 1040))).toBeLessThan(15);
    expect(Math.abs((table?.box.y ?? 0) - (1754 - 1195))).toBeLessThan(15);
  }, 60_000);

  test("straightens a tilted page and returns boxes of the input image", async () => {
    const upright = await platform.canvas.prepareCanvas(page);
    // A negative angle turns the page clockwise, as a tilted scan would be.
    const tilted = straighten(platform, upright, -12, "#ffffff");
    const on = await service.recognizeDocument(tilted.canvas);
    const table = on.blocks.find((block) => block.type === "table");
    if (!table) throw new Error("the tilted table was not found");

    expect(on.skew).toBeCloseTo(12, 0);
    expect(on.markdown).toContain(TABLE_HTML);
    // Both centres are kept by the outer boxes around the turned table.
    const back = tilted.boxToSource(table.box);
    expect(Math.abs(back.x + back.width / 2 - 620)).toBeLessThan(15);
    expect(Math.abs(back.y + back.height / 2 - 1057)).toBeLessThan(15);

    const off = await service.recognizeDocument(tilted.canvas, { deskew: false });
    expect(off.skew).toBe(0);
  }, 60_000);

  test("takes text lines and a formula filter from the caller", async () => {
    let sameFrame = false;
    const { markdown } = await service.recognizeDocument(page, {
      textLines: async (context) => {
        sameFrame = context.sameFrame;
        // detect() gives reading order; the last line is body text, not furniture.
        const { boxes } = await service.detect(context.canvas);
        const last = boxes.at(-1);
        if (!last) throw new Error("no lines detected");
        return [
          ...boxes.slice(0, -1).map((box) => ({ box })),
          { box: last, text: "Given By The Caller", confidence: 0.99 },
        ];
      },
      readFormula: () => false,
    });

    expect(sameFrame).toBe(true);
    expect(markdown).toContain("Given By The Caller");
    expect(markdown).toContain("Harbor crews");
    // The display formula is read as text, so no LaTeX.
    expect(markdown).not.toContain("\\frac");
  }, 60_000);

  test("keeps an inline formula inside its sentence", async () => {
    const { markdown } = await service.recognizeDocument(await fixture("inline-formula.png"));
    expect(markdown).toMatch(/energy and mass is \$E = m c.*2.*\$ and/);
  }, 60_000);

  // The line classifier is 98% sure that the second Thai line is upside down.
  test("turns only the line that is upside down, and reads a second script", async () => {
    const { text } = await service.recognizeDocument(await fixture("mixed-lines.png"));
    expect(text).toContain(
      "\u0E22\u0E34\u0E19\u0E14\u0E35\u0E15\u0E49\u0E2D\u0E19\u0E23\u0E31\u0E1A\u0E2A\u0E39\u0E48\u0E1B\u0E23\u0E30\u0E40\u0E17\u0E28\u0E44\u0E17\u0E22"
    );
    expect(text).toContain(
      "\u0E23\u0E49\u0E32\u0E19\u0E2D\u0E32\u0E2B\u0E32\u0E23\u0E40\u0E1B\u0E34\u0E14\u0E17\u0E38\u0E01\u0E27\u0E31\u0E19"
    );
    expect(text).toContain("This line was printed upside down");
    expect(text).toContain("The final line is upright");
  }, 60_000);

  test("a call can turn stages off", async () => {
    const { blocks } = await service.recognizeDocument(page, { tables: false, formulas: false });
    const types = new Set(blocks.map((block) => block.type));
    expect([...types].sort()).toEqual(["heading", "text"]);
  }, 60_000);

  test("uses known text that matches, and reads only what it does not cover", async () => {
    const canvas = await platform.canvas.prepareCanvas(page);
    const { width, height } = canvas;
    const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
    // Over the first line of the last paragraph. The capitals are not on the
    // page, so they show where the text came from.
    const box = { x: 100, y: 1320, width: 930, height: 26 };
    const line =
      "All three harbors show a higher mean level in 2025 than in 2020. Cedar ROSE MOST by";
    const read = (text: string): ReturnType<typeof service.recognizeDocumentPage> =>
      service.recognizeDocumentPage({
        data,
        width,
        height,
        knownText: [{ text, confidence: 1, box }],
      });

    const matching = await read(line);
    expect(matching.textSource).toBe("known");
    expect(matching.markdown).toContain("Cedar ROSE MOST by twelve centimeters");

    const wrong = await read("This sentence is about something that is not on the page at all");
    expect(wrong.textSource).toBe("ocr");
    expect(wrong.markdown).toContain("All three harbors");
    expect(wrong.markdown).not.toContain("This sentence");
  }, 60_000);

  test("batches keep the input order and settle failures", async () => {
    const options = { concurrency: 1, settle: true, formulas: false } as const;
    const settled = await service.batchRecognizeDocument([page, "not-an-image"], options);
    expect(settled.map((entry) => entry.status)).toEqual(["fulfilled", "rejected"]);

    const streamed: number[] = [];
    for await (const entry of service.batchRecognizeDocumentStream([page], options)) {
      streamed.push(entry.index);
    }
    expect(streamed).toEqual([0]);
  }, 60_000);
});

describe("document pipeline with unwarping", () => {
  const service = new PaddleOcrService({
    unwarping: { enabled: true },
    document: { enabled: true, tables: false, formulas: false },
  });

  beforeAll(() => service.initialize(), 120_000);
  afterAll(() => service.destroy());

  test("maps boxes back through the flattening and the turn", async () => {
    const photo = await loadReceiptFixture();
    const size = { width: photo.width, height: photo.height };
    const curled = await platformCanvas(photo.curled);
    const turned = rotateCanvas(new NodePlatformProvider(), curled, 180);

    const plain = await service.recognize(photo.curled, { noCache: true, flatten: true });
    const page = await service.recognizeDocument(turned);
    const expected = plain.results.find((item) => item.text.includes("NPWP"))?.box;
    const found = page.blocks
      .flatMap((block) => (block.type === "text" ? block.lines.flat() : []))
      .find((item) => item.text.includes("NPWP"))?.box;
    if (!expected || !found) throw new Error("fixture line not recognized");

    // Undo the half turn, which puts the box on the photo recognize() read.
    const upright = boxBeforeTurn(found, 180, size);
    expect(page.rotation).toBe(180);
    expect(Math.abs(upright.x - expected.x)).toBeLessThan(25);
    expect(Math.abs(upright.y - expected.y)).toBeLessThan(25);
  }, 60_000);
});

describe("document pipeline with Arabic", () => {
  const service = new PaddleOcrService({
    document: { enabled: true, tables: false, formulas: false, scripts: ["v5-arabic-mobile"] },
  });

  beforeAll(() => service.initialize(), 120_000);
  afterAll(() => service.destroy());

  // The model reads a line as it looks, from the left edge.
  test("returns a line of Arabic in reading order", async () => {
    const { text } = await service.recognizeDocument(await fixture("arabic-lines.png"));
    expect(text).toContain(
      "\u064A\u0633\u062C\u0644 \u0645\u0643\u062A\u0628 \u0627\u0644\u0645\u064A\u0646\u0627\u0621 \u0643\u0644 \u0633\u0641\u064A\u0646\u0629 \u062A\u062F\u062E\u0644"
    );
  }, 60_000);

  test("keeps the digits of a number on a line with Arabic", async () => {
    const { text } = await service.recognizeDocument(await fixture("arabic-lines.png"));
    expect(text).toContain(
      "\u0631\u0642\u0645 \u0627\u0644\u0641\u0627\u062A\u0648\u0631\u0629 4471"
    );
  }, 60_000);

  // Known bug: the Arabic model reads "01/12/2026" as "01/12/20" even from
  // the crop alone. test.failing passes while that is so, and fails once it
  // is fixed: then make it a normal test.
  test.failing(
    "keeps the whole date on a line with Arabic",
    async () => {
      const { text } = await service.recognizeDocument(await fixture("arabic-lines.png"));
      expect(text).toContain("\u062A\u0627\u0631\u064A\u062E 01/12/2026");
    },
    60_000
  );
});

describe("document pipeline with Hebrew", () => {
  const service = new PaddleOcrService({
    document: { enabled: true, tables: false, formulas: false, scripts: ["hebrew"] },
  });

  beforeAll(() => service.initialize(), 120_000);
  afterAll(() => service.destroy());

  // The Hebrew reader gives reading order, so it must not be turned around.
  test("reads Hebrew lines in reading order, with their numbers", async () => {
    const { text } = await service.recognizeDocument(await fixture("hebrew-lines.png"));
    expect(text).toContain("\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd");
    expect(text).toContain("\u05e1\u05da \u05d4\u05db\u05dc 1,250.00");
    expect(text).toContain("\u05d8\u05dc\u05e4\u05d5\u05df: 03-5551234");
  }, 120_000);

  // Page 11 of a public-domain Hebrew book, "Masa ba-erev" on Wikimedia
  // Commons. The page classifier says it is upside down; reading it both
  // ways shows it is not.
  test("leaves an upright page of Hebrew upright", async () => {
    const result = await service.recognizeDocument(await fixture("hebrew-book-page.jpg"));
    expect(result.rotation).toBe(0);
    expect(result.text).toContain(
      "\u05d4\u05d0\u05de\u05ea \u05e0\u05e8 \u05dc\u05e8\u05d2\u05dc\u05d5 \u05d5\u05d0\u05d5\u05e8"
    );
  }, 120_000);
});

describe("document pipeline with vertical Japanese", () => {
  const service = new PaddleOcrService({
    model: MODEL_PRESETS["v5-mobile"],
    document: { enabled: true, tables: false, formulas: false },
  });

  beforeAll(() => service.initialize(), 120_000);
  afterAll(() => service.destroy());

  // Six columns from the opening of The Pillow Book, read from the right.
  test("reads each column, from the right", async () => {
    const { text } = await service.recognizeDocument(await fixture("vertical-japanese.png"));
    expect(text.split("\n")).toEqual([
      "\u6625\u306f\u3042\u3051\u307c\u306e",
      "\u3084\u3046\u3084\u3046\u767d\u304f\u306a\u308a\u3086\u304f",
      "\u5c71\u304e\u308f\u5c11\u3057\u3042\u304b\u308a\u3066",
      "\u7d2b\u3060\u3061\u305f\u308b\u96f2\u306e",
      "\u7d30\u304f\u305f\u306a\u3073\u304d\u305f\u308b",
      "\u590f\u306f\u591c\u6708\u306e\u3053\u308d\u306f\u3055\u3089\u306a\u308a",
    ]);
  }, 120_000);
});

describe("document pipeline options", () => {
  test("is off by default and says how to turn it on", async () => {
    const service = new PaddleOcrService();
    await expect(service.recognizeDocument(new ArrayBuffer(0))).rejects.toThrow(
      "document: { enabled: true }"
    );
  });

  test("ocrDocument loads only the stages left on, and a missing one is an error", async () => {
    const page = await fixture("document-page.png");
    const document = { tables: false, formulas: false, textlineOrientation: false };

    expect((await ocrDocument(page, { document })).markdown).toContain("Each sensor");
    await expect(ocrDocument(page, { document, tables: true })).rejects.toThrow(
      'The "tables" stage is not loaded'
    );
  }, 60_000);
});
