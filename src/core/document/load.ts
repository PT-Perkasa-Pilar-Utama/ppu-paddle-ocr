// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { ModelRole, PaddleOptions } from "../../interface.js";
import {
  ACCURATE_TABLE_MODEL,
  FORMULA_MODEL,
  HEBREW_MODEL,
  LAYOUT_MODEL_URL,
  MODEL_PRESETS,
  PAGE_ORIENTATION_MODEL_URL,
  TABLE_MODEL_URL,
  TEXTLINE_ORIENTATION_MODEL_URL,
} from "../../model-catalogue.js";
import { parseDictionary } from "../../utils.js";
import { BaseRecognitionService } from "../base-recognition.service.js";
import { FormulaService } from "../formula/formula.service.js";
import { parseFormulaTokenizer } from "../formula/tokenizer.js";
import { LayoutService } from "../layout/layout.service.js";
import {
  PageOrientationService,
  TextlineOrientationService,
} from "../orientation/orientation.service.js";
import type { PlatformProvider } from "../platform.js";
import type { SessionFactory } from "../session-factory.js";
import { AccurateTableService } from "../table/accurate-table.service.js";
import { TableCellDetector } from "../table/cell-detector.js";
import type { TableReader } from "../table/table.service.js";
import { SLANET_SIZE, SLANEXT_SIZE, TableService } from "../table/table.service.js";
import { NrtrRecognitionService } from "../recognition/nrtr.js";
import { DocumentPipeline } from "./pipeline.js";
import { toReadingOrder } from "./rtl.js";
import { trustedHebrew } from "./script-choice.js";
import type { ScriptReader } from "./script-choice.js";

/** The characters of a list with one per line, without the empty lines at the end. */
function parseCharacters(source: ArrayBuffer): string[] {
  const lines = parseDictionary(source);
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Everything the document pipeline loaded, and how to release it. */
export type LoadedDocument = {
  pipeline: DocumentPipeline;
  /** The page orientation classifier, which orient() also uses; null when the stage is off. */
  orientation: PageOrientationService | null;
  scripts: ScriptReader[];
  release: () => Promise<void>;
};

/** Loads a file: the caller's own source when given, else the default URL. */
type LoadFile = (
  source: string | ArrayBuffer | undefined,
  defaultUrl: string
) => Promise<ArrayBuffer>;

/**
 * Load the models of every document stage the options leave on.
 *
 * Models load one after another, so only one model's bytes are held at a
 * time. When one fails, the sessions created before it are released.
 */
export async function loadDocument(
  platform: PlatformProvider,
  options: PaddleOptions,
  loadFile: LoadFile,
  createSession: SessionFactory
): Promise<LoadedDocument> {
  const { document = {}, model = {} } = options;
  const sessions: InferenceSession[] = [];
  const release = async (): Promise<void> => {
    for (const session of sessions.splice(0)) await session.release();
  };
  const open = async (
    role: ModelRole,
    source: string | ArrayBuffer | undefined,
    defaultUrl: string
  ): Promise<InferenceSession> => {
    const session = await createSession(new Uint8Array(await loadFile(source, defaultUrl)), role);
    sessions.push(session);
    return session;
  };

  try {
    const layout = new LayoutService(
      platform,
      await open("layout", model.layout, LAYOUT_MODEL_URL)
    );
    const orientation =
      document.orientation === false
        ? null
        : new PageOrientationService(
            platform,
            await open("orientation", model.orientation, PAGE_ORIENTATION_MODEL_URL)
          );
    const textlineOrientation =
      document.textlineOrientation === false
        ? null
        : new TextlineOrientationService(
            platform,
            await open(
              "textlineOrientation",
              model.textlineOrientation,
              TEXTLINE_ORIENTATION_MODEL_URL
            )
          );
    let tables: TableReader | null = null;
    if (document.tables !== false) {
      const table = await open("table", model.table, TABLE_MODEL_URL);
      tables = new TableService(platform, table, SLANET_SIZE);
    }
    if (tables && document.tables === "accurate") {
      const { structure, cells } = ACCURATE_TABLE_MODEL;
      const slanext = await open("accurateTable", model.accurateTable, structure);
      const detector = await open("tableCells", model.tableCells, cells);
      tables = new AccurateTableService(
        new TableService(platform, slanext, SLANEXT_SIZE),
        new TableCellDetector(platform, detector),
        tables
      );
    }
    let formulas: FormulaService | null = null;
    if (document.formulas !== false) {
      const encoder = await open("formulaEncoder", model.formulaEncoder, FORMULA_MODEL.encoder);
      const decoder = await open("formulaDecoder", model.formulaDecoder, FORMULA_MODEL.decoder);
      // A caller's own decoder is not paired with the default cache step.
      const cached =
        model.formulaDecoderWithPast !== undefined || model.formulaDecoder === undefined;
      formulas = new FormulaService(
        platform,
        encoder,
        cached
          ? {
              kind: "cached",
              first: decoder,
              next: await open(
                "formulaDecoder",
                model.formulaDecoderWithPast,
                FORMULA_MODEL.decoderWithPast
              ),
            }
          : { kind: "full", session: decoder },
        parseFormulaTokenizer(await loadFile(model.formulaTokenizer, FORMULA_MODEL.tokenizer))
      );
    }

    const scripts: ScriptReader[] = [];
    for (const script of document.scripts ?? []) {
      if (script === "hebrew") {
        const { encoder, step, characters } = HEBREW_MODEL;
        const reader = new NrtrRecognitionService(
          platform,
          await open("recognition", undefined, encoder),
          await open("recognition", undefined, step),
          parseCharacters(await loadFile(undefined, characters))
        );
        // Its output is already in reading order.
        scripts.push({
          read: async (canvas, boxes) => trustedHebrew(await reader.run(canvas, boxes)),
        });
        continue;
      }
      const { recognition, charactersDictionary } = MODEL_PRESETS[script];
      const dictionary = parseDictionary(await loadFile(undefined, charactersDictionary));
      // One crop at a time: padding a crop to the widest of its batch made the
      // Arabic model drop "44" from "4471", though it read the crop alone.
      const recognizer = new BaseRecognitionService(
        platform,
        await open("recognition", undefined, recognition),
        { ...options.recognition, recBatchSize: 1 },
        options.debugging,
        options.processing?.engine
      );
      scripts.push({
        read: async (canvas, boxes, hooks) => {
          const read = await recognizer.run(
            canvas,
            [...boxes],
            dictionary,
            "per-box",
            { minimumConfidence: 0 },
            hooks
          );
          // Paddle's CTC models read right-to-left text as it looks.
          return read.map((item) => ({ ...item, text: toReadingOrder(item.text) }));
        },
      });
    }

    const deskew = document.deskew ?? true;
    const stages = { layout, orientation, textlineOrientation, tables, formulas, deskew };
    return { pipeline: new DocumentPipeline(platform, stages), orientation, scripts, release };
  } catch (error) {
    await release();
    throw error;
  }
}
