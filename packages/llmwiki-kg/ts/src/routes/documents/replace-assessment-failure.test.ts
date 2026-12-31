/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-failure.test.ts
 * @description S2, S3: when the post-replacement assessment or classification fails, the PUT still
 * answers `200` — the replacement already committed — and reports `assessment:{status:"failed",
 * error}`. The failure is the production runtime's own, with a socket that cannot be reached.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { describe, expect, it } from "vitest";

import { composeSectionChunks } from "../../core/section-chunking.js";

import { storedFindings } from "../contradiction-findings-fixtures.js";
import { database, skipReason } from "../documents-harness.js";
import { chunkRows, wikiRows } from "./replace-harness.js";
import {
  failingSystemOne,
  NEW_DOC,
  putReplacement,
  seedAssessmentWorld,
  useClass2Suite,
} from "./replace-assessment-fixtures.js";

let app: Express;
useClass2Suite((next) => {
  app = next;
});

describe.skipIf(skipReason !== false)("a failed assessment still answers the committed replacement", () => {
  it("answers 200, keeps the replacement applied and reports the failure", async () => {
    const { doc, urls } = await seedAssessmentWorld(failingSystemOne);
    const response = await putReplacement(app, doc, NEW_DOC);
    expect(response.status).toBe(200);
    expect(response.body["wikiSource"]).toBe("updated");
    expect(response.body["assessment"]["status"]).toBe("failed");
    expect(String(response.body["assessment"]["error"]).length).toBeGreaterThan(0);
    expect(response.body["assessment"]["findingsCreated"]).toBeUndefined();
    expect(urls.length).toBeGreaterThanOrEqual(1);
    const chunks = composeSectionChunks(NEW_DOC, { title: "Guide" });
    expect(chunks).toHaveLength(1);
    expect(await chunkRows(doc.stackId, doc.id)).toEqual([
      { chunk_index: 0, content: chunks[0] ?? "" },
    ]);
    expect(await wikiRows(doc.stackId)).toMatchObject([
      { source_identity: doc.storagePath, content: NEW_DOC },
    ]);
    expect(await storedFindings(database(), doc.stackId)).toEqual([]);
  });
});
