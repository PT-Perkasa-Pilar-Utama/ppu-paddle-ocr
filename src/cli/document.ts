// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/** The `document` command: images and PDFs in, Markdown or JSON out. */

import type { DocumentResult } from "../core/document/types.js";
import type { DocumentOptions, DocumentScript, RecognizeDocumentOptions } from "../interface.js";
import { MODEL_PRESETS } from "../model-catalogue.js";
import type { RecognizePdfOptions } from "../pdf/index.js";
import { PaddleOcrService } from "../processor/paddle-ocr.service.js";
import {
  CliError,
  expandPatterns,
  isMissingLocalFile,
  loadImageInput,
  logStderr,
  usageError,
  writeOutput,
} from "./io.js";
import type { CliValues } from "./options.js";
import { buildPaddleOptions, str } from "./options.js";

/** One input file and its pages (one for an image), or the error that stopped it. */
type DocumentEntry =
  | { file: string; status: "fulfilled"; pages: DocumentResult[] }
  | { file: string; status: "rejected"; error: string };

const PDF_MAGIC = "%PDF-";
/** PDF readers accept the marker anywhere in the first 1024 bytes. */
const PDF_MAGIC_RANGE = 1024;

function isPdf(bytes: ArrayBuffer): boolean {
  const start = new Uint8Array(bytes, 0, Math.min(PDF_MAGIC_RANGE, bytes.byteLength));
  return new TextDecoder("latin1").decode(start).includes(PDF_MAGIC);
}

function isScript(name: string): name is DocumentScript {
  return name === "hebrew" || name in MODEL_PRESETS;
}

/** Constructor options of the document pipeline, from flags. */
export function buildDocumentOptions(values: CliValues): DocumentOptions {
  const scripts = (str(values, "scripts") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const presets = scripts.filter(isScript);
  if (presets.length < scripts.length) {
    usageError(
      `--scripts must list hebrew or presets from: ${Object.keys(MODEL_PRESETS).join(", ")}`
    );
  }
  if (values["accurate-tables"] && values["no-tables"]) {
    usageError("--accurate-tables and --no-tables cannot be used together");
  }
  return {
    enabled: true,
    orientation: !values["no-orientation"],
    deskew: !values["no-deskew"],
    textlineOrientation: !values["no-textline-orientation"],
    tables: values["accurate-tables"] ? "accurate" : !values["no-tables"],
    formulas: !values["no-formulas"],
    scripts: presets,
  };
}

/** PDF options, from flags. */
export function buildPdfOptions(values: CliValues): RecognizePdfOptions {
  const rawDpi = str(values, "dpi");
  const dpi = rawDpi === undefined ? undefined : Number(rawDpi);
  if (dpi !== undefined && !(dpi > 0)) usageError("--dpi must be a positive number");
  const password = str(values, "password");
  return {
    ...(dpi === undefined ? {} : { dpi }),
    ...(password === undefined ? {} : { password }),
    ...(values["no-text-layer"] ? { textLayer: "never" } : {}),
  };
}

async function readFilePages(
  service: PaddleOcrService,
  file: string,
  perCall: RecognizeDocumentOptions,
  pdfOptions: RecognizePdfOptions
): Promise<DocumentResult[]> {
  const bytes = await loadImageInput(file);
  if (!isPdf(bytes)) return [await service.recognizeDocument(bytes, perCall)];
  // Loaded on demand: image input works without the optional PDF package.
  const { recognizePdf } = await import("../pdf/index.js");
  return recognizePdf(service, bytes, { ...perCall, ...pdfOptions });
}

function entryMarkdown(entry: DocumentEntry): string {
  return entry.status === "fulfilled"
    ? entry.pages.map((page) => page.markdown).join("\n\n")
    : `ERROR: ${entry.error}`;
}

export async function runDocument(patterns: string[], values: CliValues): Promise<void> {
  const files = expandPatterns(patterns);
  if (files.length === 0) throw new CliError("document needs at least one image or PDF", 2);
  const missing = files.filter(isMissingLocalFile);
  if (missing.length > 0) throw new CliError(`No such file: ${missing.join(", ")}`);

  const quiet = Boolean(values.quiet);
  const perCall = { includeFurniture: Boolean(values["include-furniture"]) };
  const pdfOptions = buildPdfOptions(values);
  const service = new PaddleOcrService({
    ...buildPaddleOptions(values),
    document: buildDocumentOptions(values),
  });
  const entries: DocumentEntry[] = [];
  try {
    logStderr("Loading models...", quiet);
    await service.initialize();
    for (const file of files) {
      try {
        const pages = await readFilePages(service, file, perCall, pdfOptions);
        entries.push({ file, status: "fulfilled", pages });
      } catch (error) {
        // One unreadable file must not lose the others; the exit code reports it.
        const message = error instanceof Error ? error.message : String(error);
        entries.push({ file, status: "rejected", error: message });
      }
      logStderr(`  ${entries.length}/${files.length}`, quiet);
    }
  } finally {
    await service.destroy();
  }

  const [only] = entries;
  const failed = entries.filter((entry) => entry.status === "rejected");
  if (values.json) {
    const json = JSON.stringify(entries, null, values.pretty ? 2 : undefined);
    writeOutput(json, str(values, "output"));
  } else if (entries.length > 1) {
    const parts = entries.map((entry) => `==> ${entry.file} <==\n${entryMarkdown(entry)}`);
    writeOutput(parts.join("\n\n"), str(values, "output"));
  } else if (only?.status === "fulfilled") {
    writeOutput(entryMarkdown(only), str(values, "output"));
  }
  if (failed.length > 0) {
    const reason = entries.length === 1 && only?.status === "rejected" ? `: ${only.error}` : "";
    throw new CliError(`${failed.length} file(s) failed${reason}`);
  }
}
