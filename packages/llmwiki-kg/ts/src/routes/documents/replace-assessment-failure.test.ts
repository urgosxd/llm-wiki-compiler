/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-failure.test.ts
 * @description S2, S3: when the post-replacement assessment or classification fails, the PUT still
 * answers `200` — the replacement already committed — and reports `assessment:{status:"failed",
 * error}`. The failure is the production runtime's own, with a socket that cannot be reached.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  citaPairNoNodeCandidates,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { skipReason } from "../documents-harness.js";
import { chunkRows, putFile, wikiRows } from "./replace-harness.js";
import {
  cleanClass2Suite,
  failingSystemOne,
  freshClass2App,
  NEW_DOC,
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

describe.skipIf(skipReason !== false)("a failed assessment still answers the committed replacement", () => {
  it("answers 200, keeps the replacement applied and reports the failure", async () => {
    const doc = await seedClass2World();
    const urls = enableEngineTransport(failingSystemOne);
    setToolResponse([citaPairNoNodeCandidates()]);
    const response = await putFile(app, doc.stackId, doc.id, NEW_DOC, "guide.md");
    expect(response.status).toBe(200);
    expect(response.body["wikiSource"]).toBe("updated");
    expect(response.body["assessment"]["status"]).toBe("failed");
    expect(String(response.body["assessment"]["error"]).length).toBeGreaterThan(0);
    expect(response.body["assessment"]["findingsCreated"]).toBeUndefined();
    expect(urls.length).toBeGreaterThanOrEqual(1);
    expect(await chunkRows(doc.stackId, doc.id)).toEqual([
      { chunk_index: 0, content: NEW_DOC.trim() },
    ]);
    expect(await wikiRows(doc.stackId)).toMatchObject([
      { source_identity: doc.storagePath, content: NEW_DOC },
    ]);
    expect(await storedFindings(doc.stackId)).toEqual([]);
  });
});
