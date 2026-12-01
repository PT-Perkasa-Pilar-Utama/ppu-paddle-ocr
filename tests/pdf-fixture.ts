// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

/** A JPEG drawn over the whole page. */
export type PdfImage = { jpeg: Uint8Array; width: number; height: number };

export type PdfPageSpec = {
  /** Page content operators. The font is /F1 and the image is /Im1. */
  content: string;
  image?: PdfImage;
  /** The page's /Rotate entry, in degrees clockwise. */
  rotate?: number;
};

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** Build a small PDF: one Helvetica font, 612x792 point pages. */
export function buildPdf(pages: readonly PdfPageSpec[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, head: string, stream?: Uint8Array): void => {
    offsets[id] = length;
    write(latin1(`${id} 0 obj\n${head}\n`));
    if (stream) {
      write(latin1("stream\n"));
      write(stream);
      write(latin1("\nendstream\n"));
    }
    write(latin1("endobj\n"));
  };

  write(latin1("%PDF-1.4\n"));
  const pageId = (index: number): number => 4 + index * 3;
  const kids = pages.map((_, index) => `${pageId(index)} 0 R`).join(" ");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (const [index, { content, image, rotate = 0 }] of pages.entries()) {
    const id = pageId(index);
    const xObject = image ? `/XObject << /Im1 ${id + 2} 0 R >>` : "";
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate ${rotate} /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> ${xObject} >> >>`
    );
    const stream = latin1(content);
    object(id + 1, `<< /Length ${stream.length} >>`, stream);
    if (image) {
      object(
        id + 2,
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.jpeg.length} >>`,
        image.jpeg
      );
    } else {
      object(id + 2, "null");
    }
  }

  const start = length;
  const rows = offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  write(
    latin1(
      `xref\n0 ${offsets.length}\n0000000000 65535 f \n${rows.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
    )
  );

  const pdf = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    pdf.set(chunk, at);
    at += chunk.length;
  }
  return pdf;
}
