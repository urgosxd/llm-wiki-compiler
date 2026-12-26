/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-noop.test.ts
 * @description S2, S3: the unchanged same-hash no-op neither runs the assessment nor carries the
 * additive `assessment` member, and an engine that is configured and reachable is never called.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { describe, expect, it } from "vitest";

import { storedFindings } from "../contradiction-findings-fixtures.js";
import { computeSha256 } from "../../core/files.js";
import { database, skipReason } from "../documents-harness.js";
import {
  ORIGINAL_DOC,
  putReplacement,
  seedClass2World,
  seedAssessmentWorld,
  useClass2Suite,
} from "./replace-assessment-fixtures.js";

let app: Express;
const suite = useClass2Suite((next) => {
  app = next;
});

describe.skipIf(skipReason !== false)("the same-hash no-op skips the assessment", () => {
  it("answers the unchanged 200 body and resolves no runtime factory", async () => {
    const calls: string[] = [];
    await suite.rebuild({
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
    const response = await putReplacement(app, doc, ORIGINAL_DOC);
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty("assessment");
    expect(calls).toEqual([]);
  });

  it("answers the unchanged 200 body and calls no engine", async () => {
    const { doc, urls } = await seedAssessmentWorld();
    const response = await putReplacement(app, doc, ORIGINAL_DOC);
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
    expect(await storedFindings(database(), doc.stackId)).toEqual([]);
  });
});
