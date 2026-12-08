import { describe, expect, spyOn, test } from "bun:test";
import type { InferenceSession } from "onnxruntime-common";
import * as ort from "onnxruntime-node";
import { resolveConcurrency } from "../src/core/batch.js";
import {
  afterFallback,
  configuredProviders,
  createSessionWithFallback,
  sessionOptionsFor,
} from "../src/core/session-factory.js";
import type { PaddleOptions, SessionOptions } from "../src/interface.js";
import { PaddleOcrService } from "../src/processor/paddle-ocr.service.js";

type FakeSession = { id: string };
type SessionOpts = SessionOptions;
type OrtLike = Parameters<typeof createSessionWithFallback>[0];

function makeFakeOrt(
  create: (data: Uint8Array, opts: SessionOpts) => Promise<FakeSession>
): OrtLike {
  return {
    InferenceSession: {
      create: (data: Uint8Array, opts?: SessionOpts) => create(data, opts ?? {}),
    },
  } as unknown as OrtLike;
}

describe("createSessionWithFallback", () => {
  test("succeeds on first try when providers work", async () => {
    const calls: SessionOpts[] = [];
    const ort = makeFakeOrt(async (_d, opts) => {
      calls.push(opts);
      return { id: "ok" };
    });
    const session = await createSessionWithFallback(
      ort,
      new Uint8Array([1, 2, 3]),
      { executionProviders: ["cuda", "cpu"] },
      () => {}
    );
    expect(session).toEqual({ id: "ok" } as unknown as InferenceSession);
    expect(calls).toHaveLength(1);
  });

  test("falls back to CPU when CUDA fails", async () => {
    let attempt = 0;
    const ort = makeFakeOrt(async () => {
      attempt++;
      if (attempt === 1) throw new Error("CUDA runtime not found");
      return { id: "fallback" };
    });
    const logs: string[] = [];
    let newOpts: SessionOpts | undefined;
    const session = await createSessionWithFallback(
      ort,
      new Uint8Array([1, 2, 3]),
      { executionProviders: ["cuda", "cpu"] },
      (m) => logs.push(m),
      (next: SessionOpts) => {
        newOpts = next;
      }
    );
    expect(session).toEqual({ id: "fallback" } as unknown as InferenceSession);
    expect(attempt).toBe(2);
    expect(logs[0]).toContain("cpu");
    expect(newOpts?.executionProviders).toEqual(["cpu"]);
  });

  test("falls back to WASM when WebGPU fails on web", async () => {
    let attempt = 0;
    const ort = makeFakeOrt(async () => {
      attempt++;
      if (attempt === 1) throw new Error("WebGPU device lost");
      return { id: "wasm" };
    });
    const logs: string[] = [];
    const session = await createSessionWithFallback(
      ort,
      new Uint8Array([1, 2, 3]),
      { executionProviders: ["webgpu", "wasm"] },
      (m) => logs.push(m)
    );
    expect(session).toEqual({ id: "wasm" } as unknown as InferenceSession);
    expect(attempt).toBe(2);
    expect(logs[0]).toContain("wasm");
  });

  test("rethrows when providers list is already safe-only", async () => {
    const ort = makeFakeOrt(async () => {
      throw new Error("model format invalid");
    });
    await expect(
      createSessionWithFallback(
        ort,
        new Uint8Array([1, 2, 3]),
        { executionProviders: ["cpu"] },
        () => {}
      )
    ).rejects.toThrow("model format invalid");
  });

  test("rethrows when no executionProviders specified", async () => {
    const ort = makeFakeOrt(async () => {
      throw new Error("generic failure");
    });
    await expect(createSessionWithFallback(ort, new Uint8Array([1]), {}, () => {})).rejects.toThrow(
      "generic failure"
    );
  });

  test("accepts provider objects with `name` field", async () => {
    let attempt = 0;
    const ort = makeFakeOrt(async (_d, opts) => {
      attempt++;
      if (attempt === 1) throw new Error("DirectML not available");
      expect(opts.executionProviders).toEqual(["cpu"]);
      return { id: "dml-fallback" };
    });
    const session = await createSessionWithFallback(
      ort,
      new Uint8Array([1]),
      { executionProviders: [{ name: "dml", deviceId: 0 }, "cpu"] },
      () => {}
    );
    expect(session).toEqual({ id: "dml-fallback" } as unknown as InferenceSession);
  });

  test("notifies onSessionFallback without leaking it into ORT options", async () => {
    let attempt = 0;
    const seen: SessionOpts[] = [];
    const ort = makeFakeOrt(async (_d, opts) => {
      attempt++;
      seen.push(opts);
      if (attempt === 1) throw new Error("CUDA runtime not found");
      return { id: "fallback" };
    });
    const errors: unknown[] = [];
    let storedOpts: SessionOpts | undefined;
    await createSessionWithFallback(
      ort,
      new Uint8Array([1]),
      {
        executionProviders: ["cuda", "cpu"],
        onSessionFallback: (error) => errors.push(error),
      },
      () => {},
      (next) => {
        storedOpts = next;
      }
    );
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("CUDA runtime not found");
    expect(seen).toHaveLength(2);
    for (const opts of seen) {
      expect("onSessionFallback" in opts).toBe(false);
    }
    // The user callback survives in the options the service stores back.
    expect(typeof storedOpts?.onSessionFallback).toBe("function");
  });

  test("skips onSessionFallback when the fallback session also fails", async () => {
    const ort = makeFakeOrt(async () => {
      throw new Error("everything is broken");
    });
    let called = 0;
    await expect(
      createSessionWithFallback(
        ort,
        new Uint8Array([1]),
        { executionProviders: ["cuda", "cpu"], onSessionFallback: () => called++ },
        () => {}
      )
    ).rejects.toThrow("everything is broken");
    expect(called).toBe(0);
  });

  test("picks a CPU/WASM fallback that was actually in the original list", async () => {
    let attempt = 0;
    let secondCallOpts: SessionOpts | undefined;
    const ort = makeFakeOrt(async (_d, opts) => {
      attempt++;
      if (attempt === 1) throw new Error("tensorrt failure");
      secondCallOpts = opts;
      return { id: "ok" };
    });
    await createSessionWithFallback(
      ort,
      new Uint8Array([1]),
      { executionProviders: ["tensorrt", "cpu"] },
      () => {}
    );
    expect(secondCallOpts?.executionProviders).toEqual(["cpu"]);
  });
});

/** Exposes the protected merged options so the wiring can be asserted. */
class ProbeService extends PaddleOcrService {
  public get merged(): PaddleOptions {
    return this.options;
  }

  public open(
    ort: OrtLike,
    role: Parameters<typeof sessionOptionsFor>[1]
  ): Promise<InferenceSession> {
    return this.openSession(ort, new Uint8Array([1]), role, () => {});
  }
}

describe("onSessionFallback wiring", () => {
  test("survives the constructor option merge", () => {
    const onSessionFallback = () => {};
    // The constructor deep-merges user options over the defaults. Function
    // values must pass through by reference, not be cloned into a plain
    // object, or the callback would vanish before it reaches the factory.
    const { session } = new ProbeService({ session: { onSessionFallback } }).merged;
    expect(session?.onSessionFallback).toBe(onSessionFallback);
    expect(session?.graphOptimizationLevel).toBe("all");
  });
});

describe("per-model session options", () => {
  const settings = {
    session: { executionProviders: ["cpu"], graphOptimizationLevel: "all" as const },
    sessions: { layout: { executionProviders: ["cuda"] } },
  };

  test("a model's own options replace the shared ones, the provider list as a whole", () => {
    expect(sessionOptionsFor(settings, "layout")).toEqual({
      executionProviders: ["cuda"],
      graphOptimizationLevel: "all",
    });
    expect(sessionOptionsFor(settings, "detection")).toEqual(settings.session);
  });

  test("a batch runs one image at a time when any model is on an accelerator", () => {
    expect(resolveConcurrency("auto", configuredProviders(settings))).toBe(1);
    expect(resolveConcurrency("auto", configuredProviders({ session: settings.session }))).toBe(4);
  });

  test("a fallback changes the list where it was set", () => {
    const layoutFell = afterFallback(settings, "layout", ["cpu"]);
    expect(layoutFell.sessions?.layout?.executionProviders).toEqual(["cpu"]);
    expect(layoutFell.session).toEqual(settings.session);

    const shared = {
      session: { executionProviders: ["cuda", "cpu"] },
      sessions: settings.sessions,
    };
    const sharedFell = afterFallback(shared, "detection", ["cpu"]);
    expect(sharedFell.session?.executionProviders).toEqual(["cpu"]);
    expect(sharedFell.sessions).toEqual(settings.sessions);
  });

  test("after a model falls back, the next session of that model skips the failed provider", async () => {
    const tried: unknown[] = [];
    const fake = makeFakeOrt(async (_d, opts) => {
      tried.push(opts.executionProviders);
      if (opts.executionProviders?.includes("cuda")) throw new Error("no CUDA");
      return { id: "cpu" };
    });
    const service = new ProbeService(settings);
    await service.open(fake, "layout");
    await service.open(fake, "layout");
    await service.open(fake, "detection");
    expect(tried).toEqual([["cuda"], ["cpu"], ["cpu"], ["cpu"]]);
    expect(service.merged.session?.executionProviders).toEqual(["cpu"]);
  });

  test("the options of one model reach only that model's session", async () => {
    const create = ort.InferenceSession.create;
    const opened: { inputs: readonly string[]; logId: string | undefined }[] = [];
    const spy = spyOn(ort.InferenceSession, "create").mockImplementation((async (
      data: Uint8Array,
      options: SessionOpts
    ) => {
      const session = await create(data, options);
      opened.push({ inputs: session.inputNames, logId: options.logId });
      return session;
    }) as typeof create);
    const service = new PaddleOcrService({
      sessions: { layout: { logId: "layout-only" } },
      document: {
        enabled: true,
        orientation: false,
        textlineOrientation: false,
        tables: false,
        formulas: false,
      },
    });
    try {
      await service.initialize();
    } finally {
      spy.mockRestore();
      await service.destroy();
    }
    // Detection, recognition and layout; only layout takes an image scale.
    expect(opened).toHaveLength(3);
    const marked = opened.filter((session) => session.logId === "layout-only");
    expect(marked.map((session) => session.inputs.includes("scale_factor"))).toEqual([true]);
  }, 120_000);
});
