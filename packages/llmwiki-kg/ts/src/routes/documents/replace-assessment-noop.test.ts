/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-noop.test.ts
 * @description S2, S3: the unchanged same-hash no-op neither runs the assessment nor carries the
 * additive `assessment` member, and an engine that is configured and reachable is never called.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import { computeSha256 } from "../../core/files.js";
import { skipReason } from "../documents-harness.js";
import { putFile } from "./replace-harness.js";
import {
  cleanClass2Suite,
  freshClass2App,
  mildSystemOne,
  ORIGINAL_DOC,
  seedClass2World,
  storedFindings,
} from "./replace-assessment-fixtures.js";

let app: Express;

beforeEach(async () => {
  app = await freshClass2App();
});

afterEach(async () => {
  disableEngine();
  await cleanClass2Suite();
});

describe.skipIf(skipReason !== false)("the same-hash no-op skips the assessment", () => {
  it("answers the unchanged 200 body and resolves no runtime factory", async () => {
    const calls: string[] = [];
    app = await freshClass2App({
      classification: () => {
        calls.push("classification");
        return undefined;
      },
      contradictions: () => {
        calls.push("contradictions");
        return undefined;
      },
    });
    const doc = await seedClass2World();
    const response = await putFile(app, doc.stackId, doc.id, ORIGINAL_DOC, "guide.md");
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty("assessment");
    expect(calls).toEqual([]);
  });

  it("answers the unchanged 200 body and calls no engine", async () => {
    const doc = await seedClass2World();
    const urls = enableEngineTransport(mildSystemOne);
    const response = await putFile(app, doc.stackId, doc.id, ORIGINAL_DOC, "guide.md");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      documentId: doc.id,
      sourceHash: computeSha256(Buffer.from(ORIGINAL_DOC)),
      chunks: 1,
      retiredEdges: [],
      wikiSourceUpdated: false,
      wikiSource: "unchanged",
    });
    expect(response.body).not.toHaveProperty("assessment");
    expect(urls).toEqual([]);
    expect(await storedFindings(doc.stackId)).toEqual([]);
  });
});
