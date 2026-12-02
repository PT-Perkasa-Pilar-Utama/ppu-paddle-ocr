// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { isRightToLeft, orderLine, toReadingOrder } from "../src/core/document/rtl.js";

// Arabic "invoice number" and Hebrew "shalom", in reading order.
const NUMBER = "\u0631\u0642\u0645";
const INVOICE = "\u0627\u0644\u0641\u0627\u062A\u0648\u0631\u0629";
const SHALOM = "\u05E9\u05DC\u05D5\u05DD";
/** How a line looks from the left edge; `ltr` parts keep their order. */
const seen = (...parts: string[]): string => parts.join(" ");
const flip = (word: string): string => Array.from(word).reverse().join("");

describe("right-to-left lines", () => {
  test("come out in reading order", () => {
    expect(toReadingOrder(seen(flip(INVOICE), flip(NUMBER)))).toBe(`${NUMBER} ${INVOICE}`);
    expect(toReadingOrder(flip(SHALOM))).toBe(SHALOM);
  });

  test.each(["4471", "12,450.00", "01/12/2026", "\u0664\u0664\u0667\u0661", "PaddleOCR", "a@b.co"])(
    "keep %p as it is written",
    (value) => {
      expect(toReadingOrder(seen(value, flip(INVOICE), flip(NUMBER)))).toBe(
        `${NUMBER} ${INVOICE} ${value}`
      );
    }
  );

  test("swap brackets and keep marks on their letters", () => {
    expect(toReadingOrder(`(${flip(NUMBER)})`)).toBe(`(${NUMBER})`);
    const marked = "\u0643\u064E\u062A\u064E\u0628";
    expect(toReadingOrder("\u0628\u062A\u064E\u0643\u064E")).toBe(marked);
  });

  test("leave other text alone", () => {
    const mostlyLatin = `Invoice number ${flip(NUMBER)}`;
    expect(toReadingOrder(mostlyLatin)).toBe(mostlyLatin);
    expect(toReadingOrder("12,450.00")).toBe("12,450.00");
    expect([isRightToLeft("4471"), isRightToLeft(""), isRightToLeft(SHALOM)]).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe("the pieces of a line", () => {
  const order = (...texts: string[]): string[] =>
    orderLine(texts.map((text) => ({ text }))).map((piece) => piece.text);

  test("go from the right in a right-to-left line, except runs that do not", () => {
    expect(order(INVOICE, NUMBER)).toEqual([NUMBER, INVOICE]);
    expect(order("PP", "OCR", INVOICE, NUMBER)).toEqual([NUMBER, INVOICE, "PP", "OCR"]);
    expect(order(INVOICE, "12", "May", NUMBER)).toEqual([NUMBER, "12", "May", INVOICE]);
  });

  test("keep their order in any other line", () => {
    expect(order("Invoice", "4471")).toEqual(["Invoice", "4471"]);
  });
});
