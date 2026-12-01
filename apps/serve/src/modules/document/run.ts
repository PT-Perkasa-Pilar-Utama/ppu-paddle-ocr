import type { DocumentResult, ProcessingEngine } from "ppu-paddle-ocr";
import { config } from "../../core/config.js";
import { badRequest } from "../../core/errors.js";
import type { DocumentInput } from "../../core/input.js";
import { assertUnwarpAvailable } from "../../core/runner.js";
import type { DocumentRequestOptions } from "../../core/schemas.js";
import { getService, queue } from "../../core/service.js";

export type DocumentResponse = {
  pages: DocumentResult[];
  meta: { engine: ProcessingEngine; ms: number };
};

/** Reject a PDF that cannot be opened or has too many pages, before it is queued. */
async function assertPdfAccepted(bytes: ArrayBuffer, password: string | undefined): Promise<void> {
  const { countPdfPages } = await import("ppu-paddle-ocr/pdf");
  let pages: number;
  try {
    pages = await countPdfPages(bytes, { password });
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : String(error));
  }
  if (pages > config.maxPdfPages) {
    throw badRequest(`The PDF has ${pages} pages; MAX_PDF_PAGES is ${config.maxPdfPages}`);
  }
}

/** Reject a document request the server cannot serve. Call it before reading the body. */
export function assertDocumentAvailable(): void {
  if (!config.documentEnabled) {
    throw badRequest(
      "The document pipeline is not enabled on this server. Set DOCUMENT_ENABLED=true and restart"
    );
  }
}

/** Read an image or a PDF through the bounded inference queue. */
export async function runDocument(
  { kind, bytes }: DocumentInput,
  { engine: requested, password, ...stages }: DocumentRequestOptions
): Promise<DocumentResponse> {
  assertUnwarpAvailable(stages.unwarp);
  if (kind === "pdf") await assertPdfAccepted(bytes, password);
  const engine = requested ?? config.defaultEngine;
  const service = await getService(engine);

  const start = performance.now();
  const pages = await queue.run<DocumentResult[]>(async () => {
    if (kind === "image") return [await service.recognizeDocument(bytes, stages)];
    const { recognizePdf } = await import("ppu-paddle-ocr/pdf");
    return recognizePdf(service, bytes, { ...stages, password });
  });
  return { pages, meta: { engine, ms: Math.round((performance.now() - start) * 10) / 10 } };
}
