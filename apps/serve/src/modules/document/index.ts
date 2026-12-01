import type { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";
import { errorResponse, jsonResponse, success } from "../../core/api-response.js";
import { readDocument } from "../../core/input.js";
import { documentResultSchema, jsonDocumentSchema } from "../../core/schemas.js";
import type { Env } from "../../core/types.js";
import { assertDocumentAvailable, runDocument } from "./run.js";

// Takes multipart and JSON, so the body is parsed in readDocument(), as for /v1/ocr.
export function mount(app: Hono<Env>): void {
  app.post(
    "/v1/document",
    describeRoute({
      tags: ["Document"],
      summary: "Read an image or a PDF as Markdown and layout blocks",
      description:
        "multipart/form-data with a `file` field, or JSON `{ source, ...options }`. " +
        "Needs the server started with DOCUMENT_ENABLED=true. An image gives one page.",
      security: [{ Bearer: [] }],
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: { $ref: "#/components/schemas/DocumentMultipartRequest" },
          },
          "application/json": { schema: resolver(jsonDocumentSchema) },
        },
      },
      responses: {
        200: jsonResponse("The pages. `metadata` carries `speed` (seconds).", documentResultSchema),
        400: errorResponse(
          "Pipeline not enabled, invalid input, or a PDF that is damaged, locked or too long."
        ),
        413: errorResponse("File exceeds MAX_UPLOAD_BYTES."),
        429: errorResponse("Rate limit or inference queue full."),
      },
    }),
    async (c) => {
      assertDocumentAvailable();
      const { input, opts } = await readDocument(c);
      const { pages, meta } = await runDocument(input, opts);
      return c.json(success(c, { pages }, { speed: meta.ms / 1000, engine: meta.engine }));
    }
  );
}
