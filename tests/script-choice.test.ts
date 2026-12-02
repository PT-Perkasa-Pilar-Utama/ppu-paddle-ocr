// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import { describe, expect, test } from "bun:test";

import { bestReading, trustedHebrew } from "../src/core/document/script-choice.js";

const reading = (text: string, confidence: number) => ({ text, confidence });
const RUSSIAN = "\u0421\u0442\u0440\u0430\u043D\u0438\u0446\u0430";

// Confidences are from real runs of the models.
describe("choosing between recognizers", () => {
  test("a blank reading loses, however sure it is", () => {
    expect(bestReading([reading("  ", 0.975), reading(RUSSIAN, 0.9)]).text).toBe(RUSSIAN);
  });

  test("a sure reading that drops letters loses to a complete one", () => {
    const complete = reading("V\u0103n ph\u00F2ng c\u00E1ng ghi lai moi con t\u00E0u", 0.972);
    expect(bestReading([complete, reading("Vn phng cng ghi lai moi con tu", 0.998)])).toBe(
      complete
    );
  });

  test("a surer reading of the same length wins, and a tie keeps the first", () => {
    const [latin, cyrillic] = [
      reading("COCTAB", 0.96),
      reading("\u0421\u041E\u0421\u0422\u0410\u0412", 0.989),
    ];
    expect(bestReading([latin, cyrillic])).toBe(cyrillic);
    const first = reading("4471", 0.99);
    expect(bestReading([first, reading("4471", 0.99)])).toBe(first);
  });

  test("symbols alone are judged by confidence", () => {
    expect(bestReading([reading("+-", 0.6), reading("--", 0.8)]).text).toBe("--");
  });
});

describe("Hebrew readings", () => {
  const at = { x: 0, y: 0, width: 10, height: 10 };
  const reading = (text: string, confidence: number) => ({ text, confidence, box: at });

  test("only sure readings with Hebrew letters may replace another", () => {
    const sure = reading("\u05E9\u05DC\u05D5\u05DD 2024", 0.97);
    expect(
      trustedHebrew([
        sure,
        reading("ALFAHART", 0.97),
        reading("\u05DB\u05E9\u05E4\u05D5\u05E8", 0.77),
      ])
    ).toEqual([sure]);
  });
});
