import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PaddleOcrService } from "ppu-paddle-ocr";
import { buildPdf } from "../../../tests/pdf-fixture.js";
import { app } from "../src/app.js";
import { config } from "../src/core/config.js";
import { shutdownService } from "../src/core/service.js";

const line = "BT /F1 16 Tf 72 700 Td (Invoice 4471) Tj ET";
const onePage = new Uint8Array(buildPdf([{ content: line }]));

function form(bytes: BlobPart, fields: Record<string, string> = {}): FormData {
  const body = new FormData();
  body.set("file", new File([bytes], "input"));
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  return body;
}

// As in unwarping.test.ts: the config is read once per process, so this runs
// against a real server started with the setting on.
const free = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } });
const port = free.port;
free.stop(true);
const base = `http://127.0.0.1:${port}`;

const server = Bun.spawn(["bun", "run", "src/index.ts"], {
  cwd: `${import.meta.dir}/..`,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    DOCUMENT_ENABLED: "true",
    MAX_PDF_PAGES: "1",
    RATE_LIMIT_ENABLED: "false",
    SECRET_KEY: "",
  },
  stdout: "ignore",
  stderr: "ignore",
});

afterAll(async () => {
  server.kill("SIGTERM");
  await server.exited;
});

describe("server started with DOCUMENT_ENABLED=true", () => {
  // Models load inside a test, not a hook: CI's Bun rejects a hook timeout.
  test("warms the document models at startup, reports them, and reads a PDF", async () => {
    await PaddleOcrService.downloadModels({ document: true });
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = await fetch(`${base}/ready`)
        .then((r) => r.ok)
        .catch(() => false);
      if (!ready) await Bun.sleep(500);
    }
    expect(ready).toBe(true);
    const models = await (await fetch(`${base}/v1/models`)).json();
    expect(models.data.document.enabled).toBe(true);

    const response = await fetch(`${base}/v1/document`, { method: "POST", body: form(onePage) });
    const { data } = await response.json();
    expect(data.pages).toMatchObject([{ pageNumber: 1, text: "Invoice 4471" }]);
  }, 120_000);
});

// Same process, so coverage counts these. The config is set for this block only.
describe("POST /v1/document", () => {
  const saved = { ...config };

  beforeAll(async () => {
    // A service another test file built has no document models.
    await shutdownService();
    Object.assign(config, { documentEnabled: true, maxPdfPages: 1, maxUploadBytes: 1_000_000 });
  });

  afterAll(async () => {
    await shutdownService();
    Object.assign(config, saved);
  });

  const post = (body: FormData | string): Promise<Response> =>
    Promise.resolve(
      app.request("/v1/document", {
        method: "POST",
        body,
        ...(typeof body === "string" ? { headers: { "content-type": "application/json" } } : {}),
      })
    );

  test("reads an uploaded image, with stages as form fields", async () => {
    await PaddleOcrService.downloadModels({ document: true });
    const image = await Bun.file(
      `${import.meta.dir}/../../../tests/fixtures/document-page.png`
    ).arrayBuffer();
    const response = await post(form(image, { formulas: "false" }));
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.pages).toHaveLength(1);
    expect(data.pages[0].markdown).toContain("<td>Cedar</td><td>377</td><td>389</td>");
    expect(data.pages[0].blocks.some((b: { type: string }) => b.type === "formula")).toBe(false);
  }, 120_000);

  test("reads a PDF from a data: URI", async () => {
    const source = `data:application/pdf;base64,${Buffer.from(onePage).toString("base64")}`;
    const response = await post(JSON.stringify({ source }));
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.pages).toMatchObject([
      { pageNumber: 1, source: "text-layer", text: "Invoice 4471" },
    ]);
  }, 120_000);

  test("answers 400 or 413 to a request it cannot serve", async () => {
    const long = new Uint8Array(buildPdf([{ content: line }, { content: line }]));
    const cases: [FormData | string, number, string][] = [
      [form(long), 400, "MAX_PDF_PAGES is 1"],
      [form("%PDF-1.4 damaged"), 400, "could not be opened"],
      [form("plain text, not a document"), 400, "Unsupported image type"],
      [form(new Uint8Array(1_000_001)), 413, "MAX_UPLOAD_BYTES"],
      [new FormData(), 400, "'file' field"],
      ["{not json", 400, "Invalid JSON body"],
      [JSON.stringify({ source: "/etc/passwd" }), 400, "local paths are not allowed"],
    ];
    for (const [body, status, reason] of cases) {
      const response = await post(body);
      expect(response.status).toBe(status);
      expect(JSON.stringify(await response.json())).toContain(reason);
    }
  }, 60_000);
});
