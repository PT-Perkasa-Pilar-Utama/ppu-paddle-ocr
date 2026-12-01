// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { PaddleOptions } from "../../interface.js";
import {
  ACCURATE_TABLE_MODEL,
  FORMULA_MODEL,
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
import { AccurateTableService } from "../table/accurate-table.service.js";
import { TableCellDetector } from "../table/cell-detector.js";
import type { TableReader } from "../table/table.service.js";
import { SLANET_SIZE, SLANEXT_SIZE, TableService } from "../table/table.service.js";
import { DocumentPipeline } from "./pipeline.js";
import type { ScriptReader } from "./script-fallback.js";

/** Everything the document pipeline loaded, and how to release it. */
export type LoadedDocument = {
  pipeline: DocumentPipeline;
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
  createSession: (modelData: Uint8Array) => Promise<InferenceSession>
): Promise<LoadedDocument> {
  const { document = {}, model = {} } = options;
  const sessions: InferenceSession[] = [];
  const release = async (): Promise<void> => {
    for (const session of sessions.splice(0)) await session.release();
  };
  const open = async (
    source: string | ArrayBuffer | undefined,
    defaultUrl: string
  ): Promise<InferenceSession> => {
    const session = await createSession(new Uint8Array(await loadFile(source, defaultUrl)));
    sessions.push(session);
    return session;
  };

  try {
    const layout = new LayoutService(platform, await open(model.layout, LAYOUT_MODEL_URL));
    const orientation =
      document.orientation === false
        ? null
        : new PageOrientationService(
            platform,
            await open(model.orientation, PAGE_ORIENTATION_MODEL_URL)
          );
    const textlineOrientation =
      document.textlineOrientation === false
        ? null
        : new TextlineOrientationService(
            platform,
            await open(model.textlineOrientation, TEXTLINE_ORIENTATION_MODEL_URL)
          );
    let tables: TableReader | null = null;
    if (document.tables !== false) {
      const table = await open(model.table, TABLE_MODEL_URL);
      tables = new TableService(platform, table, SLANET_SIZE);
    }
    if (tables && document.tables === "accurate") {
      const { structure, cells } = ACCURATE_TABLE_MODEL;
      const slanext = await open(model.accurateTable, structure);
      const detector = await open(model.tableCells, cells);
      tables = new AccurateTableService(
        new TableService(platform, slanext, SLANEXT_SIZE),
        new TableCellDetector(platform, detector),
        tables
      );
    }
    const formulas =
      document.formulas === false
        ? null
        : new FormulaService(
            platform,
            await open(model.formulaEncoder, FORMULA_MODEL.encoder),
            await open(model.formulaDecoder, FORMULA_MODEL.decoder),
            parseFormulaTokenizer(await loadFile(model.formulaTokenizer, FORMULA_MODEL.tokenizer))
          );

    const scripts: ScriptReader[] = [];
    for (const preset of document.scripts ?? []) {
      const { recognition, charactersDictionary } = MODEL_PRESETS[preset];
      scripts.push({
        dictionary: parseDictionary(await loadFile(undefined, charactersDictionary)),
        recognizer: new BaseRecognitionService(
          platform,
          await open(undefined, recognition),
          options.recognition,
          options.debugging,
          options.processing?.engine
        ),
      });
    }

    const deskew = document.deskew ?? true;
    const stages = { layout, orientation, textlineOrientation, tables, formulas, deskew };
    return { pipeline: new DocumentPipeline(platform, stages), scripts, release };
  } catch (error) {
    await release();
    throw error;
  }
}
