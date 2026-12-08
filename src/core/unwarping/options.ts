// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { UnwarpingOptions } from "../../interface.js";

/**
 * Throw unless the unwarping options can be used. The service checks them when
 * it is built, before any model is downloaded or opened.
 */
export function checkUnwarpingOptions({ flatLimitDegrees }: UnwarpingOptions = {}): void {
  if (flatLimitDegrees === undefined) return;
  if (!Number.isFinite(flatLimitDegrees) || flatLimitDegrees < 0) {
    throw new Error(
      `unwarping.flatLimitDegrees must be a number of 0 or more, got ${flatLimitDegrees}.`
    );
  }
}
