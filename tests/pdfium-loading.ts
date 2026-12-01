// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/**
 * Run by pdf.test.ts in its own process, because pdfium loads once per process
 * and another test may already have loaded it. Prints what happened as JSON.
 */
import { countPdfPages } from "../src/pdf/index.js";
import { buildPdf } from "./pdf-fixture.js";

const wasm = Bun.file(Bun.resolveSync("@embedpdf/pdfium/pdfium.wasm", import.meta.dir));
let requests = 0;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => {
    requests++;
    return requests === 1 ? new Response(null, { status: 503 }) : new Response(wasm);
  },
});

const pdf = buildPdf([{ content: "" }]);
const options = { pdfiumWasm: server.url.href };
let firstError = "";
try {
  await countPdfPages(pdf, options);
} catch (error) {
  firstError = error instanceof Error ? error.message : String(error);
}
const second = await countPdfPages(pdf, options);
const third = await countPdfPages(pdf, options);
await server.stop(true);
console.log(JSON.stringify({ firstError, second, third, requests }));
