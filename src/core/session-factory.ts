// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama

import type { InferenceSession } from "onnxruntime-common";

import type { ModelRole, PaddleOptions, SessionOptions } from "../interface.js";

/** Minimal shape of an ORT namespace capable of creating sessions. */
export type OrtLike = {
  InferenceSession: typeof InferenceSession;
};

/** Opens the session of one model. */
export type SessionFactory = (modelData: Uint8Array, role: ModelRole) => Promise<InferenceSession>;

/** The service options that choose how sessions are opened. */
export type SessionSettings = Pick<PaddleOptions, "session" | "sessions">;

/** The session options of one model: `session`, with `sessions[role]` over it. */
export function sessionOptionsFor(settings: SessionSettings, role: ModelRole): SessionOptions {
  return { ...settings.session, ...settings.sessions?.[role] };
}

/**
 * Every provider the settings name, for `session` and each model of
 * `sessions`, so a batch can tell whether any model runs on an accelerator.
 */
export function configuredProviders(
  settings: SessionSettings
): SessionOptions["executionProviders"] {
  const own = Object.values(settings.sessions ?? {}).flatMap(
    (options) => options?.executionProviders ?? []
  );
  return [...(settings.session?.executionProviders ?? []), ...own];
}

/**
 * The settings after `role`'s session fell back to `providers`, so later
 * sessions skip the provider that failed. The list changes where it was set:
 * in `sessions[role]` when that has its own, else in `session`, which every
 * model without its own list shares.
 */
export function afterFallback(
  settings: SessionSettings,
  role: ModelRole,
  providers: SessionOptions["executionProviders"]
): SessionSettings {
  const own = settings.sessions?.[role];
  if (own?.executionProviders) {
    const sessions = { ...settings.sessions, [role]: { ...own, executionProviders: providers } };
    return { ...settings, sessions };
  }
  return { ...settings, session: { ...settings.session, executionProviders: providers } };
}

/** Providers that are always guaranteed to work as a last-resort fallback. */
const ALWAYS_AVAILABLE_FALLBACKS = new Set(["cpu", "wasm"]);

/** Extract the provider name whether it's a string or a `{ name }` object. */
function providerName(
  provider: NonNullable<InferenceSession.SessionOptions["executionProviders"]>[number]
): string {
  return typeof provider === "string" ? provider : provider.name;
}

/**
 * Create an ORT session, retrying with a CPU/WASM-only provider list if the
 * original attempt fails.
 *
 * Works around cases like `executionProviders: ["cuda", "cpu"]` on a host
 * without the CUDA runtime - ORT throws during session construction instead
 * of silently falling back to CPU. We catch that, log once, and retry with
 * whichever safe provider (`cpu` or `wasm`) was in the original list (or
 * default to `cpu` / `wasm` based on the ORT binding shape).
 *
 * Throws the original error if the provider list was already safe-only.
 *
 * `sessionOpts.onSessionFallback` is stripped before the options reach ORT and
 * is called with the original error once the fallback session is ready, so a
 * host that runs its own accelerator ladder can see the silent degradation.
 */
export async function createSessionWithFallback(
  ort: OrtLike,
  modelData: Uint8Array,
  sessionOpts: SessionOptions | undefined,
  logger: (msg: string) => void,
  onFallback?: (newOpts: SessionOptions) => void
): Promise<InferenceSession> {
  const { onSessionFallback, ...opts } = sessionOpts ?? {};
  try {
    return await ort.InferenceSession.create(modelData, opts);
  } catch (err) {
    const providers = opts.executionProviders ?? [];
    const names = providers.map(providerName);
    const alreadySafe = names.every((n) => ALWAYS_AVAILABLE_FALLBACKS.has(n));
    if (alreadySafe || names.length === 0) {
      throw err;
    }

    const fallback = names.find((n) => ALWAYS_AVAILABLE_FALLBACKS.has(n));
    const fallbackName = fallback ?? (names.includes("wasm") ? "wasm" : "cpu");

    const msg = err instanceof Error ? err.message : String(err);
    logger(
      `executionProviders=${JSON.stringify(names)} failed (${msg}); ` +
        `falling back to ["${fallbackName}"].`
    );

    const fallbackOpts: InferenceSession.SessionOptions = {
      ...opts,
      executionProviders: [fallbackName],
    };
    onFallback?.({ ...fallbackOpts, onSessionFallback });
    const session = await ort.InferenceSession.create(modelData, fallbackOpts);
    onSessionFallback?.(err);
    return session;
  }
}
