/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment.test.ts
 * @description S2, S3: a Class II replacement runs the contradiction assessment and the
 * classification of the AFFECTED DOCUMENT after its write transaction committed, and reports the
 * outcome in the additive `assessment` member of the 200 body.
 *
 * The engine is the production runtime with only its socket stubbed (the fixtures'
 * `enableEngineTransport`/`mildSystemOne`), the extraction fixtures come from
 * `core/contradiction/contradiction-test-fixtures.ts`, and the finding a case reads back is the
 * stored row, never a number the route was handed.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { citaPairNoNodeCandidates } from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { skipReason } from "../documents-harness.js";
import { putFile } from "./replace-harness.js";
import {
  cleanClass2Suite,
  evidenceCount,
  freshClass2App,
  mildSystemOne,
  NEW_DOC,
  seedClass2World,
  storedFindings,
} from "./replace-assessment-fixtures.js";

/** The six members every accepted Class II 200 carried before the assessment member existed. */
const BASE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
];

let app: Express;

beforeEach(async () => {
  app = await freshClass2App();
});

afterEach(async () => {
  disableEngine();
  await cleanClass2Suite();
});

describe.skipIf(skipReason !== false)("a Class II replacement assesses the affected document", () => {
  it("reports the persisted finding count and stores the finding", async () => {
    const doc = await seedClass2World();
    enableEngineTransport(mildSystemOne);
    setToolResponse([citaPairNoNodeCandidates()]);
    const response = await putFile(app, doc.stackId, doc.id, NEW_DOC, "guide.md");
    expect(response.status).toBe(200);
    expect(Object.keys(response.body)).toEqual([...BASE_KEYS, "assessment"]);
    expect(response.body["assessment"]["status"]).toBe("succeeded");
    const findings = await storedFindings(doc.stackId);
    expect(findings.length).toBeGreaterThanOrEqual(1);
    expect(response.body["assessment"]["findingsCreated"]).toBe(findings.length);
    expect(findings[0]?.rule).toBe("kg.semantic-contradiction");
    expect(findings[0]?.documentId).toBe(doc.id);
  });

  it("persists the classification evidence of the affected document", async () => {
    const doc = await seedClass2World();
    enableEngineTransport(mildSystemOne);
    setToolResponse([citaPairNoNodeCandidates()]);
    const response = await putFile(app, doc.stackId, doc.id, NEW_DOC, "guide.md");
    expect(response.status).toBe(200);
    expect(response.body["assessment"]["status"]).toBe("succeeded");
    expect(await evidenceCount(doc.stackId, doc.id)).toBeGreaterThanOrEqual(1);
  });
});
