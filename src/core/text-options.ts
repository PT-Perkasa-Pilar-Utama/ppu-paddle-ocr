// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { PaddleOptions } from "../interface.js";

/** Whether the text detection and recognition models load; on unless `text.enabled` is false. */
export function textEnabled(options: Pick<PaddleOptions, "text">): boolean {
  return options.text?.enabled !== false;
}

/** Throw when the options turn text off but enable a stage that reads text. */
export function checkTextOptions(options: Pick<PaddleOptions, "text" | "document">): void {
  if (options.document?.enabled && !textEnabled(options)) {
    throw new Error(
      "The document pipeline reads text, so it cannot run with `text: { enabled: false }`."
    );
  }
}

/** Throw unless the text models are on, saying how to turn them on. */
export function requireText(options: Pick<PaddleOptions, "text">): void {
  if (!textEnabled(options)) {
    throw new Error(
      "Text detection and recognition are off on this service. Construct it without `text: { enabled: false }`."
    );
  }
}
