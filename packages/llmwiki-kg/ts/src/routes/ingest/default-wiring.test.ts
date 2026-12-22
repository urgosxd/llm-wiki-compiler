/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/default-wiring.test.ts
 * @description S1/S8: `createApp()` with NO `run` must still hand every router the process-wide
 * bounded transaction runner, so the compile and reclassify routes answer their OWN refusal instead
 * of the opaque `500` a missing-runner wiring defect produces.
 *
 * ## Why these two routes and these answers
 *
 * Both routes check for a bounded runner BEFORE doing any work, so a `run` that is absent turns
 * every request into `500 text/plain "Internal Server Error"` — the response that hid this
 * regression. With the default restored, a malformed compile path answers its own `422` JSON
 * validation envelope, and a reclassify of a Stack that does not exist answers its own `404` JSON
 * refusal. Neither assertion needs a provider, and neither can pass while the runner is missing.
 *
 * ## Why three call shapes
 *
 * `createApp()` with NO arguments is the production host; `createApp({ wikiSourceUpdate })` is the
 * API host's composition root, which injects ONE collaborator and relies on the rest of the
 * defaults; and the classifier-injected shape reaches the reclassify route's runner check at all,
 * because that route answers `503` for a missing classifier BEFORE it looks for a runner.
 */
import { randomUUID } from "node:crypto";

import type { RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { parseJevConfig } from "../../core/jev/config.js";
import { createApp, type KgRouterDependencies } from "../../server.js";
import type { ClassificationRuntime } from "./classify-stage.js";

/** A classifier runtime whose client is never reached: the probe only needs one to be configured. */
const CLASSIFIER: ClassificationRuntime = {
  client: { decide: () => Promise.reject(new Error("this probe never asks the classifier")) },
  config: parseJevConfig({}),
};

/** A no-op wiki-corpus collaborator, so the bridge seam is injected without a wiki. */
const NO_WIKI = async (): Promise<boolean> => false;

/**
 * The app with every collaborator the probe needs to reach the two runner checks.
 *
 * `wrap` is never invoked on either path under test — both routes answer from their own validation
 * or their own bounded runner — so the pass-through stand-in satisfies the dependency type without
 * opening a request transaction.
 */
function wired(extra: KgRouterDependencies = {}) {
  return createApp({
    apiKey: (_req, _res, next) => next(),
    wrap: (handler) => handler as unknown as RequestHandler,
    decisions: () => CLASSIFIER,
    ...extra,
  });
}

/** The `loc` path of every validation entry a pydantic `422` envelope carries. */
function detailLocs(body: unknown): string[] {
  const detail = (body as { detail?: { loc?: string[] }[] }).detail ?? [];
  return detail.map((entry) => (entry.loc ?? []).join("."));
}

/** Asserts the compile route's own 422 envelope for the malformed item path. */
async function expectCompileValidation(app: ReturnType<typeof createApp>): Promise<void> {
  const response = await request(app).post("/stacks/not-a-uuid/documents/also-not/compile");
  expect(response.status).toBe(422);
  expect(response.type).toBe("application/json");
  expect(detailLocs(response.body)).toEqual(["path.stackId", "path.doc_id"]);
}

describe("createApp() keeps the routers' default bounded runner", () => {
  it("answers the compile route's own 422 envelope instead of the wiring 500", async () => {
    await expectCompileValidation(wired());
  });

  it("answers the reclassify route's own 404 envelope instead of the wiring 500", async () => {
    const stackId = randomUUID();

    const response = await request(wired()).post(`/stacks/${stackId}/reclassify`);

    expect(response.status).toBe(404);
    expect(response.type).toBe("application/json");
    expect(response.body).toEqual({ detail: `Stack ${stackId} not found` });
  });

  it("still compiles with NO deps at all", async () => {
    await expectCompileValidation(createApp());
  });

  it("still compiles and reclassifies when only wikiSourceUpdate is injected", async () => {
    await expectCompileValidation(createApp({ wikiSourceUpdate: NO_WIKI }));

    const stackId = randomUUID();
    const reclassify = await request(wired({ wikiSourceUpdate: NO_WIKI })).post(
      `/stacks/${stackId}/reclassify`,
    );
    expect(reclassify.status).toBe(404);
    expect(reclassify.body).toEqual({ detail: `Stack ${stackId} not found` });
  });
});
