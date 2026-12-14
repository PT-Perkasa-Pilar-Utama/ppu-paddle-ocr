import { beforeAll, describe, expect, test } from "bun:test";
import { Contours, ImageProcessor, cv } from "ppu-ocv";
import {
  applyPaddingToRect,
  extractBoxesFromContours,
  extractBoxesFromRegions,
  lineDirections,
  paddingDirections,
} from "../src/core/detection/box-geometry.js";

/**
 * Each contour that `Contours.iterate` hands out is a new cv.Mat on the
 * OpenCV WASM heap, and the garbage collector never frees it. A leaked
 * contour per detection call filled the 1 GiB heap after a few thousand
 * pages in a long-running process.
 *
 * @see https://github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr/issues/163
 */

beforeAll(async () => {
  await ImageProcessor.initRuntime();
});

describe("extractBoxesFromContours", () => {
  test("frees every contour, including the ones below minBoxArea", () => {
    const map = new cv.Mat(100, 100, cv.CV_8UC1, new cv.Scalar(0));
    // A 40x20 blob that becomes a box, and a 3x3 blob below minBoxArea.
    cv.rectangle(map, new cv.Point(10, 10), new cv.Point(49, 29), new cv.Scalar(255), -1);
    cv.rectangle(map, new cv.Point(80, 80), new cv.Point(82, 82), new cv.Scalar(255), -1);

    const contours = new Contours(map, { mode: cv.RETR_LIST, method: cv.CHAIN_APPROX_SIMPLE });
    const handedOut: cv.Mat[] = [];
    const iterate = contours.iterate.bind(contours);
    contours.iterate = (callback) =>
      iterate((contour: cv.Mat) => {
        handedOut.push(contour);
        callback(contour);
      });

    try {
      const lines = extractBoxesFromContours(contours, 100, 100, 1, 100, 100, 20, 0, 0);

      expect(lines).toEqual([
        { box: { x: 10, y: 10, width: 40, height: 20 }, direction: "horizontal" },
      ]);
      expect(handedOut).toHaveLength(2);
      expect(handedOut.every((contour) => contour.isDeleted())).toBe(true);
    } finally {
      contours.destroy();
      map.delete();
    }
  });
});

describe("line directions", () => {
  const rect = (x: number, width: number, height: number) => ({ x, y: 0, width, height });

  test("tall boxes are vertical lines when they hold most of the page's text", () => {
    const page = [rect(800, 60, 600), rect(680, 60, 450), rect(560, 60, 500), rect(0, 300, 40)];
    expect(lineDirections(page)).toEqual(["vertical", "vertical", "vertical", "horizontal"]);
  });

  // A lone "1" is as tall and narrow as a short vertical line.
  test("one tall box alone, such as the letter i, is not a vertical page", () => {
    expect(lineDirections([rect(0, 6, 20)])).toEqual(["horizontal"]);
  });

  test("a tall box on a page of horizontal lines stays horizontal", () => {
    const page = [rect(0, 600, 40), rect(0, 500, 40), rect(700, 6, 20)];
    expect(lineDirections(page)).toEqual(["horizontal", "horizontal", "horizontal"]);
  });

  // Unpadded boxes measured on rendered pages: columns of three CJK characters
  // alone (22x102) and beside four lines (25x120), and a thin light "j" (12x43).
  test("detection pads a box four times taller than wide as a vertical line", () => {
    expect(paddingDirections([rect(0, 22, 102)])).toEqual(["vertical"]);
    const lines = [rect(0, 378, 20), rect(0, 376, 20), rect(0, 377, 20), rect(0, 376, 20)];
    expect(paddingDirections([...lines, rect(700, 25, 120)]).at(-1)).toBe("vertical");
    expect(paddingDirections([rect(0, 12, 43)])).toEqual(["horizontal"]);
    // The page rule alone, which the document pipeline keeps, needs three such lines.
    expect(lineDirections([rect(0, 22, 102)])).toEqual(["horizontal"]);
  });

  // A column of two characters (24x65 unpadded) has the shape of a lone "1",
  // so detection keeps both paddings for recognition to choose from.
  test("a short tall box beside no vertical page is ambiguous, with both paddings", () => {
    const region = { bbox: { x0: 100, y0: 50, x1: 124, y1: 115 } };
    const [line] = extractBoxesFromRegions([region], 400, 400, 1, 400, 400, 0.4, 0.6);
    expect(line).toEqual({
      box: { x: 61, y: 24, width: 102, height: 117 },
      direction: "ambiguous",
      verticalBox: { x: 90, y: 36, width: 44, height: 93 },
    });
  });

  // Padded as a vertical line, a 2x4 box is 4 px wide and would be dropped,
  // so it is only a horizontal line.
  test("a tall box too thin to keep as a vertical line stays horizontal", () => {
    const region = { bbox: { x0: 100, y0: 100, x1: 102, y1: 104 } };
    const [line] = extractBoxesFromRegions([region], 400, 400, 1, 400, 400, 0.4, 0.6);
    expect(line?.direction).toBe("horizontal");
  });

  test("a vertical line is padded from its width, along and across", () => {
    const column = { x: 400, y: 100, width: 60, height: 600 };
    expect(applyPaddingToRect(column, 1000, 1000, 0.4, 0.6, "vertical")).toEqual({
      x: 376,
      y: 64,
      width: 108,
      height: 672,
    });
    expect(applyPaddingToRect(column, 1000, 1000, 0.4, 0.6)).toEqual({
      x: 40,
      y: 0,
      width: 780,
      height: 940,
    });
  });
});
