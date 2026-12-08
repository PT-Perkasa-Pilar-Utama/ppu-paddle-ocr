// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";
import type { PaddleOptions } from "../../interface.js";
import { ARBDR_MODEL, UNWARPING_MODEL_URL } from "../../model-catalogue.js";
import type { PlatformProvider } from "../platform.js";
import type { SessionFactory } from "../session-factory.js";
import { ArbdrUnwarpingService } from "./arbdr.service.js";
import type { PageUnwarper } from "./unwarping.service.js";
import { UnwarpingService } from "./unwarping.service.js";

/** Loads a file: the caller's own source when given, else the default URL. */
type LoadFile = (
  source: string | ArrayBuffer | undefined,
  defaultUrl: string
) => Promise<ArrayBuffer>;

/** Load the unwarping stage of `unwarping.method`: UVDoc, or ArbDR's three models. */
export async function loadUnwarper(
  platform: PlatformProvider,
  options: Pick<PaddleOptions, "unwarping" | "model" | "debugging">,
  loadFile: LoadFile,
  createSession: SessionFactory
): Promise<PageUnwarper> {
  const { unwarping = {}, model = {}, debugging } = options;
  const open = async (source: string | ArrayBuffer | undefined, url: string) =>
    createSession(new Uint8Array(await loadFile(source, url)), "unwarping");

  if (unwarping.method !== "arbdr") {
    const session = await open(model.unwarping, UNWARPING_MODEL_URL);
    return new UnwarpingService(platform, session, debugging, unwarping);
  }
  if (model.unwarping !== undefined) {
    throw new Error(
      'model.unwarping is the UVDoc file. With unwarping.method "arbdr", set model.arbdrLnet, model.arbdrCnet and model.arbdrFnet.'
    );
  }
  // One at a time, so only one model's bytes are held; on a failure the
  // sessions opened before it are released.
  const opened: InferenceSession[] = [];
  try {
    const lnet = await open(model.arbdrLnet, ARBDR_MODEL.lnet);
    opened.push(lnet);
    const cnet = await open(model.arbdrCnet, ARBDR_MODEL.cnet);
    opened.push(cnet);
    const fnet = await open(model.arbdrFnet, ARBDR_MODEL.fnet);
    opened.push(fnet);
    return new ArbdrUnwarpingService(platform, { lnet, cnet, fnet }, unwarping);
  } catch (error) {
    for (const session of opened) await session.release();
    throw error;
  }
}
