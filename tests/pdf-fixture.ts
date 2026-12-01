// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

const FONTS = {
  plain: "/F1",
  /**
   * Its ToUnicode map gives each letter as the one 13 places on. The page
   * shows the letters in `content`; its text layer does not.
   */
  wrongUnicode: "/F2",
  /**
   * Its ToUnicode map gives a control code for each hyphen, as some fonts do
   * for minus signs and ligatures.
   */
  undecodableHyphen: "/F3",
  /** Its ToUnicode map gives "5" for "=", as some symbol fonts do. */
  wrongEquals: "/F4",
} as const;

/** A JPEG drawn over the whole page. */
export type PdfImage = { jpeg: Uint8Array; width: number; height: number };

export type PdfPageSpec = {
  /** Page content operators. The font is /F1 and the image is /Im1. */
  content: string;
  image?: PdfImage;
  /** The page's /Rotate entry, in degrees clockwise. */
  rotate?: number;
  /** The font the content's /F1 stands for. Plain Helvetica by default. */
  font?: keyof typeof FONTS;
};

/** A ToUnicode map that moves every letter 13 places. */
const WRONG_UNICODE = [
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
  "/CMapName /Wrong def /CMapType 2 def",
  "1 begincodespacerange <00> <FF> endcodespacerange",
  "5 beginbfrange",
  "<20> <40> <0020>",
  "<41> <4D> <004E>",
  "<4E> <5A> <0041>",
  "<61> <6D> <006E>",
  "<6E> <7A> <0061>",
  "endbfrange endcmap end end",
].join("\n");

/** A ToUnicode map that is right for every character but the hyphen. */
const UNDECODABLE_HYPHEN = [
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
  "/CMapName /Hyphen def /CMapType 2 def",
  "1 begincodespacerange <00> <FF> endcodespacerange",
  "3 beginbfrange",
  "<20> <2C> <0020>",
  "<2D> <2D> <0001>",
  "<2E> <7E> <002E>",
  "endbfrange endcmap end end",
].join("\n");

/** A ToUnicode map that gives "5" for the equals sign. */
const WRONG_EQUALS = [
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
  "/CMapName /Equals def /CMapType 2 def",
  "1 begincodespacerange <00> <FF> endcodespacerange",
  "1 beginbfchar",
  "<3D> <0035>",
  "endbfchar endcmap end end",
].join("\n");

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
  const pageId = (index: number): number => 10 + index * 3;
  const kids = pages.map((_, index) => `${pageId(index)} 0 R`).join(" ");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  object(
    4,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 5 0 R >>"
  );
  object(5, `<< /Length ${WRONG_UNICODE.length} >>`, latin1(WRONG_UNICODE));
  object(
    6,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 7 0 R >>"
  );
  object(7, `<< /Length ${UNDECODABLE_HYPHEN.length} >>`, latin1(UNDECODABLE_HYPHEN));
  object(
    8,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 9 0 R >>"
  );
  object(9, `<< /Length ${WRONG_EQUALS.length} >>`, latin1(WRONG_EQUALS));
  for (const [index, page] of pages.entries()) {
    const { image, rotate = 0 } = page;
    const content = page.content.replaceAll("/F1", FONTS[page.font ?? "plain"]);
    const id = pageId(index);
    const xObject = image ? `/XObject << /Im1 ${id + 2} 0 R >>` : "";
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate ${rotate} /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 6 0 R /F4 8 0 R >> ${xObject} >> >>`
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
