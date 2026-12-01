// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/** Turns the formula model's token ids back into LaTeX. */
export type FormulaTokenizer = {
  /** Id that starts and ends a formula. */
  boundary: number;
  decode: (ids: readonly number[]) => string;
};

const BOUNDARY_TOKEN = "</s>";

/**
 * The byte behind each character of a byte-level BPE vocabulary. Such a
 * vocabulary writes printable bytes as themselves and the others as the
 * characters from U+0100 on.
 */
function byteAlphabet(): Map<string, number> {
  const alphabet = new Map<string, number>();
  let next = 256;
  for (let byte = 0; byte < 256; byte++) {
    const printable =
      (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || (byte >= 174 && byte <= 255);
    alphabet.set(String.fromCharCode(printable ? byte : next++), byte);
  }
  return alphabet;
}

function readVocabulary(json: unknown): Map<number, string> {
  const ids = new Map<number, string>();
  if (typeof json !== "object" || json === null || !("model" in json)) return ids;
  const { model } = json;
  if (typeof model !== "object" || model === null || !("vocab" in model)) return ids;
  for (const [token, id] of Object.entries(model.vocab ?? {})) {
    if (typeof id === "number") ids.set(id, token);
  }
  return ids;
}

function readSpecialIds(json: unknown): Set<number> {
  const ids = new Set<number>();
  if (typeof json !== "object" || json === null || !("added_tokens" in json)) return ids;
  if (!Array.isArray(json.added_tokens)) return ids;
  for (const token of json.added_tokens) {
    if (typeof token?.id === "number") ids.add(token.id);
  }
  return ids;
}

/** Read a Hugging Face `tokenizer.json` with a byte-level BPE vocabulary. */
export function parseFormulaTokenizer(source: ArrayBuffer): FormulaTokenizer {
  const json: unknown = JSON.parse(new TextDecoder().decode(source));
  const vocabulary = readVocabulary(json);
  const special = readSpecialIds(json);
  const boundary = [...vocabulary].find(([, token]) => token === BOUNDARY_TOKEN)?.[0];
  if (boundary === undefined) {
    throw new Error(`Formula tokenizer has no "${BOUNDARY_TOKEN}" token.`);
  }

  const alphabet = byteAlphabet();
  return {
    boundary,
    decode: (ids) => {
      const bytes: number[] = [];
      for (const id of ids) {
        if (special.has(id)) continue;
        const token = vocabulary.get(id);
        if (token === undefined) throw new Error(`Formula tokenizer has no token ${id}.`);
        for (const character of token) {
          const byte = alphabet.get(character);
          if (byte === undefined) {
            throw new Error(`Formula token ${id} is not byte-level BPE text.`);
          }
          bytes.push(byte);
        }
      }
      return new TextDecoder().decode(Uint8Array.from(bytes)).trim();
    },
  };
}
