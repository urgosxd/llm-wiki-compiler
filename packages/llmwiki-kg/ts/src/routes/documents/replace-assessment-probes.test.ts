/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-probes.test.ts
 * @description S2, S3 (verifier probes B1 + the classifier-only arm): the post-replacement
 * assessment of a Class II document reports `succeeded` with NO `findingsCreated` when only the
 * classifier is configured, reports a scrubbed, bounded `failed` member (and logs) when the
 * classification client throws, and reports the same `failed` member — never a 5xx — when the JEV
 * environment itself is malformed, because the runtime factories are resolved inside the guarded
 * step and the replacement has already committed.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_CREDENTIAL } from "../../core/contradiction/contradiction-test-fixtures.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import {
  choiceAnswer,
  noulAnswer,
  scriptedJevClient,
  vendorResponse,
} from "../../core/jev/doubles.js";
import type { JevScriptStep } from "../../core/jev/doubles.js";
import { ENTITY_CLASSIFICATION_QUESTIONS, SUPPORT_QUESTION_ID } from "../../core/jev/questions.js";
import type { JevDecisionClient } from "../../core/jev/types.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import { classificationRuntime } from "../ingest/classify-stage.js";
import { storedFindings } from "../contradiction-findings-fixtures.js";
import { database, skipReason } from "../documents-harness.js";
import { chunkRows, wikiRows } from "./replace-harness.js";
import {
  classifierRuntime,
  classificationStates,
  evidenceCount,
  putReplacement,
  seedClass2World,
  useClass2Suite,
} from "./replace-assessment-fixtures.js";
import type { Class2World } from "./replace-assessment-fixtures.js";

/** The replacement body: it names the one entity the extraction answers, so the quote is located. */
const PROBE_BODY = "the gateway runbook body\n";

/** One entity whose proposed class the default catalog holds, and no claim to conflict with. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "gateway" }] };

/** The two answers a one-entity classification asks: support first, then the entity decision. */
function classifierSteps(): readonly JevScriptStep[] {
  return [
    vendorResponse({ [SUPPORT_QUESTION_ID]: choiceAnswer("SUPPORTED", { SUPPORTED: 0.9 }, 0.8) }),
    vendorResponse({
      [ENTITY_CLASSIFICATION_QUESTIONS.choice]: choiceAnswer("Role", { Role: 0.9 }, 0.8),
      [ENTITY_CLASSIFICATION_QUESTIONS.fits]: noulAnswer(0.95),
    }),
  ];
}

/** Asserts the committed replacement is applied: its chunks and its wiki corpus row. */
async function expectApplied(doc: Class2World, body: string): Promise<void> {
  const chunks = composeSectionChunks(body, { title: "Guide" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(doc.stackId, doc.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
  expect(await wikiRows(doc.stackId)).toMatchObject([
    { source_identity: doc.storagePath, content: body },
  ]);
}

/** Asserts the failure is reported on a 200, bounded, scrubbed of the credential, and logged. */
function expectFailedMember(assessment: { status: string; error?: string }): void {
  expect(assessment.status).toBe("failed");
  const error = String(assessment.error ?? "");
  expect(error.length).toBeGreaterThan(0);
  expect(error.length).toBeLessThanOrEqual(201);
  expect(error).not.toContain(FIXTURE_CREDENTIAL);
  expect(console.warn).toHaveBeenCalled();
}

let app: Express;
const suite = useClass2Suite((next) => {
  app = next;
});

/** Drives one replacement whose assessment failed, and asserts the whole outcome it must show. */
async function expectFailedAssessmentApplied(doc: Class2World): Promise<void> {
  const response = await putReplacement(app, doc, PROBE_BODY);
  expect(response.status).toBe(200);
  expectFailedMember(response.body["assessment"]);
  await expectApplied(doc, PROBE_BODY);
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.skipIf(skipReason !== false)("the post-replacement assessment with a configured classifier", () => {
  it("reports succeeded with no findingsCreated when only the classifier runs", async () => {
    const runtime = classifierRuntime(scriptedJevClient(classifierSteps()));
    await suite.rebuild({ classification: () => runtime });
    const doc = await seedClass2World();
    setToolResponse([ANSWER]);
    const response = await putReplacement(app, doc, PROBE_BODY);
    expect(response.status).toBe(200);
    expect(response.body["assessment"]).toStrictEqual({ status: "succeeded" });
    expect(response.body["assessment"]).not.toHaveProperty("findingsCreated");
    expect(await evidenceCount(doc.stackId, doc.id)).toBeGreaterThanOrEqual(1);
    expect(await classificationStates(doc.stackId)).toContain("classified");
    expect(await storedFindings(database(), doc.stackId)).toEqual([]);
  });

  it("scrubs a credential out of a thrown classification failure and bounds it", async () => {
    const client: JevDecisionClient = {
      decide: () => Promise.reject(new Error(`refused key ${FIXTURE_CREDENTIAL}`)),
    };
    await suite.rebuild({ classification: () => classifierRuntime(client) });
    const doc = await seedClass2World();
    setToolResponse([ANSWER]);
    vi.stubEnv("TYPESAFE_API_KEY", FIXTURE_CREDENTIAL);
    await expectFailedAssessmentApplied(doc);
  });
});

describe.skipIf(skipReason !== false)("the post-replacement assessment with a malformed JEV environment", () => {
  it("answers 200 with assessment failed when the JEV environment is malformed", async () => {
    await suite.rebuild({ classification: classificationRuntime });
    const doc = await seedClass2World();
    setToolResponse([ANSWER]);
    vi.stubEnv("TYPESAFE_API_KEY", FIXTURE_CREDENTIAL);
    vi.stubEnv("LLMWIKI_JEV_CLASSIFICATION_NO_MATCH_BELOW", "2");
    await expectFailedAssessmentApplied(doc);
  });
});
