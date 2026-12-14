// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { Box, DocumentStageOptions, RecognizeDocumentOptions } from "../../interface.js";
import type { RecognitionHooks, RecognitionResult } from "../base-recognition.service.js";
import type { FormulaService } from "../formula/formula.service.js";
import type { LayoutRegion, LayoutService } from "../layout/layout.service.js";
import type {
  PageOrientationService,
  TextlineOrientationService,
} from "../orientation/orientation.service.js";
import type { QuarterTurn } from "../orientation/rotate.js";
import { addTurns, boxBeforeTurn, rotateCanvas } from "../orientation/rotate.js";
import { measureSkew, straighten } from "../orientation/skew.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { TableStructure } from "../table/structure.js";
import type { TableReader } from "../table/table.service.js";
import type { UnwarpResult } from "../unwarping/unwarping.service.js";
import { lineDirections } from "../detection/box-geometry.js";
import type { DetectedLine, LineDirection } from "../detection/box-geometry.js";
import { toRecognitionResult } from "../recognition/line-grouping.js";
import type { DirectedResult } from "../recognition/line-grouping.js";
import { assembleBlocks, moveBlock, verticalItems } from "./assemble.js";
import { labelPageNumbers } from "./furniture.js";
import { holdsCentre, shareInside } from "./geometry.js";
import type { DocumentTextLine, TextLinesContext } from "./hooks.js";
import { blocksToMarkdown } from "./markdown.js";
import { findTextTables, withTextTables } from "./text-table.js";
import { contradictsKnownText } from "./plain-formula.js";
import { contentLength } from "./script-choice.js";
import type { DocumentItem, DocumentResult } from "./types.js";

/** Below this score the page is left as it is: a wrong turn makes it unreadable. */
const MIN_TURN_SCORE = 0.6;

/** A smaller tilt, in degrees, is left alone: straightening would only blur the page. */
const MIN_SKEW = 1;

/** Rows must be this much sharper after straightening. A real tilt of 1 degree gave 1.2 to 2. */
const MIN_SKEW_GAIN = 1.1;

/** From this tilt on, the page's orientation is checked again once it is straight. */
const RECHECK_SKEW = 15;

/** Known text is part of a formula when this share of it lies in the formula's region. */
const FORMULA_TEXT_SHARE = 0.5;

/** The loaded stages. Layout always runs; a stage the options turned off is null. */
export type DocumentStages = {
  layout: LayoutService;
  orientation: PageOrientationService | null;
  textlineOrientation: TextlineOrientationService | null;
  tables: TableReader | null;
  formulas: FormulaService | null;
  /** Straighten tilted pages. This needs no model. */
  deskew: boolean;
};

/** How the pipeline gets a page's text. */
export type DocumentTextSource = {
  /** The service's unwarping stage; null when this call does not use it. */
  unwarp: (canvas: CoreCanvas) => Promise<UnwarpResult | null>;
  /** Find the text lines on an upright page, each with its direction. */
  detect: (canvas: CoreCanvas) => Promise<DetectedLine[]>;
  /** Recognize the text of `lines`, in reading order, keeping each line's direction. */
  read: (
    canvas: CoreCanvas,
    lines: readonly DetectedLine[],
    hooks: RecognitionHooks
  ) => Promise<DirectedResult[]>;
  /**
   * Text with known positions, such as a PDF's text layer, or null. A page
   * with known text is already upright and flat.
   */
  known: readonly RecognitionResult[] | null;
};

/** A page made upright and flat, with the way back to the input image. */
type UprightPage = {
  canvas: CoreCanvas;
  turn: QuarterTurn;
  /** Degrees counter-clockwise the page was straightened by, besides the turn. */
  skew: number;
  toSource: (box: Box) => Box;
};

/**
 * Pick the stage for one call. A per-call value wins over the constructor's;
 * `true` needs a stage the constructor loaded.
 */
function pickStage<T>(
  stage: T | null,
  name: Exclude<keyof DocumentStageOptions, "deskew">,
  options: DocumentStageOptions
): T | null {
  const wanted = options[name] ?? stage !== null;
  if (wanted && stage === null) {
    throw new Error(
      `The "${name}" stage is not loaded. Construct the service without \`document: { ${name}: false }\`.`
    );
  }
  return wanted ? stage : null;
}

function isInFormula(item: { box: Box }, box: Box): boolean {
  return shareInside(item.box, box) >= FORMULA_TEXT_SHARE;
}

/** How much text a page reads as: the letters and digits of its readings, by confidence. */
async function readableText(source: DocumentTextSource, canvas: CoreCanvas): Promise<number> {
  const read = await source.read(canvas, await source.detect(canvas), {});
  return read.reduce((sum, { text, confidence }) => sum + confidence * contentLength(text), 0);
}

/**
 * Whether known text holds the centre of `box`, or `box` holds its centre. The
 * detector can also find a part of a known word, such as the tail of a "p".
 */
function isKnown(box: Box, known: readonly RecognitionResult[]): boolean {
  return known.some((item) => holdsCentre(box, item.box) || holdsCentre(item.box, box));
}

/** Lines from a caller need a box of finite numbers, and a confidence with their text. */
/** Items with the direction the page rule gives their boxes. */
function withPageDirections<T extends { box: Box }>(
  items: readonly T[]
): (T & { direction: LineDirection })[] {
  const directions = lineDirections(items.map((item) => item.box));
  return items.map((item, i) => ({ ...item, direction: directions[i] ?? "horizontal" }));
}

function checkLines(lines: readonly DocumentTextLine[]): void {
  for (const line of lines) {
    const { box } = line;
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
      throw new Error(`textLines returned a line whose box is not finite: ${JSON.stringify(box)}.`);
    }
    if (line.text !== undefined && !Number.isFinite(line.confidence)) {
      throw new Error(`textLines returned the line "${line.text}" without a confidence.`);
    }
  }
}

/** The known text a formula in this box replaces. */
function knownTextIn(source: DocumentTextSource, box: Box): string[] {
  return (source.known ?? []).filter((item) => isInFormula(item, box)).map((item) => item.text);
}

/** Runs the document stages on one page and assembles the result. */
export class DocumentPipeline {
  public constructor(
    private readonly platform: PlatformProvider,
    private readonly stages: DocumentStages
  ) {}

  public async run(
    image: CoreCanvas,
    source: DocumentTextSource,
    options: RecognizeDocumentOptions = {}
  ): Promise<DocumentResult> {
    const tables = pickStage(this.stages.tables, "tables", options);
    const formulas = pickStage(this.stages.formulas, "formulas", options);
    const page = await this.makeUpright(image, source, options);
    // An unchanged page keeps the input's canvas, and so its coordinates.
    const sameFrame = page.canvas === image;
    const regions = await this.stages.layout.run(page.canvas);

    const formulaReadings = new Map<LayoutRegion, RecognitionResult>();
    const inline: DocumentItem[] = [];
    if (formulas) {
      for (const region of regions) {
        if (region.label !== "display_formula" && region.label !== "inline_formula") continue;
        if (options.readFormula?.({ region, regions, sameFrame }) === false) continue;
        const { latex, confidence } = await formulas.run(page.canvas, region.box);
        // An empty or a wrong reading stays with the text stage, so nothing is lost.
        if (latex === "" || contradictsKnownText(latex, knownTextIn(source, region.box))) continue;
        const reading = { text: latex, confidence, box: region.box };
        formulaReadings.set(region, reading);
        if (region.label === "inline_formula") inline.push({ ...reading, kind: "formula" });
      }
    }

    const formulaBoxes = [...formulaReadings.keys()].map((region) => region.box);
    const text = await this.readText(
      {
        canvas: page.canvas,
        sameFrame,
        regions,
        formulasRead: formulaBoxes,
      },
      source,
      options
    );

    const tableReadings = new Map<LayoutRegion, TableStructure>();
    if (tables) {
      for (const region of regions) {
        if (region.label === "table") {
          tableReadings.set(region, await tables.run(page.canvas, region.box));
        }
      }
    }

    const textItems = text.map((item) => ({ ...toRecognitionResult(item), kind: "text" as const }));
    const items = [...textItems, ...inline];
    // A line detection found vertical stays vertical, beside horizontal text
    // too; the page rule still decides for the rest, as it did for all.
    const vertical = new Set([
      ...textItems.filter((_, i) => text[i]?.direction === "vertical"),
      ...verticalItems(items),
    ]);
    // Tables without lines that layout did not find, from where their words are.
    const textTables = tables ? findTextTables(regions, items) : [];
    for (const table of textTables) tableReadings.set(table.region, table.structure);
    const assembled = assembleBlocks(
      withTextTables(regions, textTables),
      items,
      { tables: tableReadings, formulas: formulaReadings },
      vertical
    );
    const blocks = labelPageNumbers(assembled, page.canvas);
    return {
      markdown: blocksToMarkdown(blocks, options.includeFurniture),
      text: blocks.map((block) => block.text).join("\n"),
      // Boxes move back last: grouping and cell matching need the upright page.
      blocks: blocks.map((block) => moveBlock(block, page.toSource)),
      rotation: page.turn,
      skew: page.skew,
    };
  }

  private async makeUpright(
    image: CoreCanvas,
    source: DocumentTextSource,
    options: RecognizeDocumentOptions
  ): Promise<UprightPage> {
    if (source.known) return { canvas: image, turn: 0, skew: 0, toSource: (box) => box };

    const orientation = pickStage(this.stages.orientation, "orientation", options);
    let page: UprightPage = { canvas: image, turn: 0, skew: 0, toSource: (box) => box };
    page = await this.turnUpright(page, orientation, source);

    if (options.deskew ?? this.stages.deskew) {
      const { degrees, gain } = measureSkew(this.platform, page.canvas);
      if (Math.abs(degrees) >= MIN_SKEW && gain >= MIN_SKEW_GAIN) {
        const { toSource } = page;
        const straight = straighten(this.platform, page.canvas, degrees, "#ffffff");
        page = {
          ...page,
          canvas: straight.canvas,
          skew: degrees,
          toSource: (box) => toSource(straight.boxToSource(box)),
        };
        // Near 45 degrees a page can be straightened onto its side, and the
        // first look could not tell which way up a strongly tilted page is.
        if (Math.abs(degrees) >= RECHECK_SKEW) {
          page = await this.turnUpright(page, orientation, source);
        }
      }
    }

    const unwarped = await source.unwarp(page.canvas);
    if (unwarped?.status !== "unwarped") return page;
    const { toSource } = page;
    return {
      ...page,
      canvas: unwarped.canvas,
      toSource: (box) => toSource(unwarped.mapping.boxToSource(box)),
    };
  }

  /**
   * Turn the page by the quarter turn the classifier is sure of. A half turn
   * is kept only when the page reads better turned: the classifier turned 12
   * of 17 upright pages of Hebrew books upside down. A page on its side reads
   * partly either way, because tall crops are turned, so reading cannot judge
   * a quarter turn.
   *
   * ponytail: the check reads the page twice, and the pipeline reads it once
   * more. Keep the winning reading if half turns turn out common and slow.
   */
  private async turnUpright(
    page: UprightPage,
    orientation: PageOrientationService | null,
    source: DocumentTextSource
  ): Promise<UprightPage> {
    const found = await orientation?.classify(page.canvas);
    if (!found || found.turn === 0 || found.score < MIN_TURN_SCORE) return page;
    const { turn } = found;
    const canvas = rotateCanvas(this.platform, page.canvas, turn);
    if (turn === 180) {
      const asIs = await readableText(source, page.canvas);
      if ((await readableText(source, canvas)) <= asIs) return page;
    }
    const size = { width: page.canvas.width, height: page.canvas.height };
    return {
      ...page,
      canvas,
      turn: addTurns(page.turn, turn),
      toSource: (box) => page.toSource(boxBeforeTurn(box, turn, size)),
    };
  }

  /**
   * The page's text: the known text outside formulas, the lines that came with
   * text, and the recognizer's reading of the other lines.
   */
  private async readText(
    page: TextLinesContext,
    source: DocumentTextSource,
    options: RecognizeDocumentOptions
  ): Promise<DirectedResult[]> {
    const { formulasRead } = page;
    const known = withPageDirections(
      (source.known ?? []).filter((item) => !formulasRead.some((box) => isInFormula(item, box)))
    );
    const canvas = this.hideBoxes(page.canvas, formulasRead);
    // A caller's lines carry no direction, so the page rule decides for them.
    let given: DirectedResult[] = [];
    let toRead: DetectedLine[];
    const isNew = (line: { box: Box }): boolean =>
      !isKnown(line.box, known) && !formulasRead.some((box) => isInFormula(line, box));
    if (options.textLines) {
      const lines = await options.textLines({ ...page, canvas });
      checkLines(lines);
      // A caller's detector sees the formulas, which are painted over only here.
      const found = withPageDirections(lines).filter(isNew);
      given = found.filter((line): line is DirectedResult => line.text !== undefined);
      toRead = found
        .filter((line) => line.text === undefined)
        .map(({ box, direction }) => ({ box, direction }));
    } else {
      toRead = (await source.detect(canvas)).filter(isNew);
    }

    const orientation = pickStage(this.stages.textlineOrientation, "textlineOrientation", options);
    const hooks: RecognitionHooks = orientation
      ? { alternateCrops: (crops) => orientation.alternates(crops) }
      : {};
    const read = toRead.length > 0 ? await source.read(canvas, toRead, hooks) : [];
    // The service puts OCR text in reading order. Known text, such as a PDF's, is already.
    return [...known, ...given, ...read];
  }

  /**
   * Copy of the page with the formulas painted over, so that text detection
   * splits each line around them, as PaddleX does.
   */
  private hideBoxes(canvas: CoreCanvas, boxes: readonly Box[]): CoreCanvas {
    if (boxes.length === 0) return canvas;
    const copy = this.platform.createCanvas(canvas.width, canvas.height);
    const ctx = copy.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    ctx.fillStyle = "#ffffff";
    for (const box of boxes) ctx.fillRect(box.x, box.y, box.width, box.height);
    return copy;
  }
}
