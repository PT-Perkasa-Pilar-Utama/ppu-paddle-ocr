import { afterAll, describe, expect, test } from "bun:test";
import { PaddleOcrService } from "ppu-paddle-ocr";
import { buildPdf } from "../../../tests/pdf-fixture.js";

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

async function upload(bytes: BlobPart, fields: Record<string, string> = {}): Promise<Response> {
  const form = new FormData();
  form.set("file", new File([bytes], "input"));
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return fetch(`${base}/v1/document`, { method: "POST", body: form });
}

const line = "BT /F1 16 Tf 72 700 Td (Invoice 4471) Tj ET";
const onePage = new Uint8Array(buildPdf([{ content: line }]));

describe("server started with DOCUMENT_ENABLED=true", () => {
  // Models load inside a test, not a hook: CI's Bun rejects a hook timeout.
  test("warms the document models at startup and reports them", async () => {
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
  }, 120_000);

  test("reads an uploaded image, with stages as form fields", async () => {
    const image = await Bun.file(
      `${import.meta.dir}/../../../tests/fixtures/document-page.png`
    ).arrayBuffer();
    const response = await upload(image, { formulas: "false" });
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.pages).toHaveLength(1);
    expect(data.pages[0].markdown).toContain("<td>Cedar</td><td>377</td><td>389</td>");
    expect(data.pages[0].blocks.some((b: { type: string }) => b.type === "formula")).toBe(false);
  }, 60_000);

  test("reads a PDF from a data: URI", async () => {
    const source = `data:application/pdf;base64,${Buffer.from(onePage).toString("base64")}`;
    const response = await fetch(`${base}/v1/document`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source }),
    });
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.pages).toMatchObject([
      { pageNumber: 1, source: "text-layer", text: "Invoice 4471" },
    ]);
  }, 60_000);

  test("answers 400 to a long, damaged or unsupported file", async () => {
    const long = new Uint8Array(buildPdf([{ content: line }, { content: line }]));
    const cases: [BlobPart, string][] = [
      [long, "MAX_PDF_PAGES is 1"],
      ["%PDF-1.4 damaged", "could not be opened"],
      ["plain text, not a document", "Unsupported image type"],
    ];
    for (const [bytes, reason] of cases) {
      const response = await upload(bytes);
      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain(reason);
    }
  }, 60_000);
});
