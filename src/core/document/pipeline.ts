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
import { boxBeforeTurn, rotateCanvas } from "../orientation/rotate.js";
import type { CoreCanvas, PlatformProvider } from "../platform.js";
import type { TableStructure } from "../table/structure.js";
import type { TableService } from "../table/table.service.js";
import type { UnwarpResult } from "../unwarping/unwarping.service.js";
import { assembleBlocks, moveBlock } from "./assemble.js";
import { shareInside } from "./geometry.js";
import { blocksToMarkdown } from "./markdown.js";
import type { DocumentItem, DocumentResult } from "./types.js";

/** Below this score the page is left as it is: a wrong turn makes it unreadable. */
const MIN_TURN_SCORE = 0.6;

/** Known text is part of a formula when this share of it lies in the formula's region. */
const FORMULA_TEXT_SHARE = 0.5;

/** The loaded stages. Layout always runs; a stage the options turned off is null. */
export type DocumentStages = {
  layout: LayoutService;
  orientation: PageOrientationService | null;
  textlineOrientation: TextlineOrientationService | null;
  tables: TableService | null;
  formulas: FormulaService | null;
};

/** How the pipeline gets a page's text. */
export type DocumentTextSource = {
  /** The service's unwarping stage; null when this call does not use it. */
  unwarp: (canvas: CoreCanvas) => Promise<UnwarpResult | null>;
  /** Detect the text on an upright page and recognize what `known` does not cover. */
  read: (
    canvas: CoreCanvas,
    known: readonly RecognitionResult[],
    hooks: RecognitionHooks
  ) => Promise<RecognitionResult[]>;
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
  toSource: (box: Box) => Box;
};

/**
 * Pick the stage for one call. A per-call value wins over the constructor's;
 * `true` needs a stage the constructor loaded.
 */
function pickStage<T>(
  stage: T | null,
  name: keyof DocumentStageOptions,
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
    const regions = await this.stages.layout.run(page.canvas);

    const formulaReadings = new Map<LayoutRegion, RecognitionResult>();
    const inline: DocumentItem[] = [];
    if (formulas) {
      for (const region of regions) {
        if (region.label !== "display_formula" && region.label !== "inline_formula") continue;
        const { latex, confidence } = await formulas.run(page.canvas, region.box);
        // An empty reading stays with the text stage, so nothing is lost.
        if (latex === "") continue;
        const reading = { text: latex, confidence, box: region.box };
        formulaReadings.set(region, reading);
        if (region.label === "inline_formula") inline.push({ ...reading, kind: "formula" });
      }
    }

    const formulaBoxes = [...formulaReadings.keys()].map((region) => region.box);
    const text = await this.readText(page.canvas, source, formulaBoxes, options);

    const tableReadings = new Map<LayoutRegion, TableStructure>();
    if (tables) {
      for (const region of regions) {
        if (region.label === "table") {
          tableReadings.set(region, await tables.run(page.canvas, region.box));
        }
      }
    }

    const items = [...text.map((item) => ({ ...item, kind: "text" as const })), ...inline];
    const blocks = assembleBlocks(regions, items, {
      tables: tableReadings,
      formulas: formulaReadings,
    });
    return {
      markdown: blocksToMarkdown(blocks, options.includeFurniture),
      text: blocks.map((block) => block.text).join("\n"),
      // Boxes move back last: grouping and cell matching need the upright page.
      blocks: blocks.map((block) => moveBlock(block, page.toSource)),
      rotation: page.turn,
    };
  }

  private async makeUpright(
    image: CoreCanvas,
    source: DocumentTextSource,
    options: RecognizeDocumentOptions
  ): Promise<UprightPage> {
    if (source.known) return { canvas: image, turn: 0, toSource: (box) => box };

    const orientation = pickStage(this.stages.orientation, "orientation", options);
    const found = await orientation?.classify(image);
    const turn = found && found.score >= MIN_TURN_SCORE ? found.turn : 0;
    const turned = rotateCanvas(this.platform, image, turn);
    const size = { width: image.width, height: image.height };
    const unwarped = await source.unwarp(turned);
    return {
      canvas: unwarped?.canvas ?? turned,
      turn,
      toSource: (box) =>
        boxBeforeTurn(
          unwarped?.status === "unwarped" ? unwarped.mapping.boxToSource(box) : box,
          turn,
          size
        ),
    };
  }

  private async readText(
    canvas: CoreCanvas,
    source: DocumentTextSource,
    formulaBoxes: readonly Box[],
    options: RecognizeDocumentOptions
  ): Promise<RecognitionResult[]> {
    const known = (source.known ?? []).filter(
      (item) => !formulaBoxes.some((box) => shareInside(item.box, box) >= FORMULA_TEXT_SHARE)
    );
    const lines = pickStage(this.stages.textlineOrientation, "textlineOrientation", options);
    const hooks: RecognitionHooks = lines
      ? { alternateCrops: (crops) => lines.alternates(crops) }
      : {};
    const read = await source.read(this.hideBoxes(canvas, formulaBoxes), known, hooks);
    return [...known, ...read];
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
