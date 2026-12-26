/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-contradiction.test.ts
 * @description The real contradiction engine over a whole-stack compile: two documents compiled
 * sequentially through the route form one candidate pair, and the persisted finding is read back
 * from the store with its evidence fingerprint. Production `contradictionRuntime`, only the socket
 * stubbed.
 */
import "../../core/extraction-provider-env.js";

import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { setToolResponse } from "../../core/extraction-harness.js";

import { citaPairNoNodeCandidates, classified } from "../../core/contradiction/contradiction-test-fixtures.js";
import { enableEngineTransport } from "../../core/contradiction/contradiction-transport-fixtures.js";
import type { StoredContradictionFinding } from "../../core/lint/contradiction-store.js";
import { storedFindings } from "../contradiction-findings-fixtures.js";
import {
  createStack,
  database,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  compileKgOk,
  declareStackOntology,
  ingestStored,
  resetStub,
  setIngestedAt,
  useCompileKgSuite,
} from "./compile-kg-fixtures.js";

useDomainPrefix("compile-kg-contradiction");

/** One edge of the shared functional collision; classes stay undeclared so no node pass runs. */
const FIRST_ANSWER = {
  triplets: [
    {
      subject: { type: "servicio", name: "manual" },
      relation: { type: "cita" },
      object: { type: "norma", name: "política de retención" },
    },
  ],
  entities: [],
};

/** The second document's edge: same subject and predicate, a different object. */
const SECOND_ANSWER = {
  triplets: [
    {
      subject: { type: "servicio", name: "manual" },
      relation: { type: "cita" },
      object: { type: "aviso", name: "política de borrado" },
    },
  ],
  entities: [],
};

/** The same contradiction at a tolerable band, so the run answers 200 and keeps the finding. */
function mildSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** The grave band: a HIGH provider judgement that withholds the run after its rows land. */
function severeSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "severe")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** Asserts the finding's identity and provenance: the rule, class, threat and owning document. */
function expectConflictIdentity(
  conflict: StoredContradictionFinding | undefined,
  documentId: string,
): void {
  expect(conflict?.rule).toBe("kg.semantic-contradiction");
  expect(conflict?.class).toBe("relationship");
  expect(conflict?.threat).toBe("MEDIUM");
  expect(conflict?.documentId).toBe(documentId);
}

/** Asserts the finding's evidence: its fingerprint and the relationships it was concluded over. */
function expectConflictEvidence(conflict: StoredContradictionFinding | undefined): void {
  expect(conflict?.evidenceFingerprint).toMatch(/^ev1:/);
  expect((conflict?.affectedRelationshipIds ?? []).length).toBeGreaterThanOrEqual(2);
}

/** The Stack's persisted findings, read through the store's own reader. */
async function findingsOf(stackId: string): Promise<readonly StoredContradictionFinding[]> {
  return await storedFindings(database(), stackId);
}

/** The app under test, rebuilt by the shared compile-kg lifecycle before every case. */
let app: Express;
useCompileKgSuite((next) => {
  app = next;
});

describe.skipIf(skipReason !== false)("compile-kg runs the real contradiction engine", () => {
  it("persists the cross-document contradiction and reports its findingsCreated", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const first = await ingestStored(
      app,
      stackId,
      "El manual cita la política de retención.",
      "a.txt",
    );
    const second = await ingestStored(
      app,
      stackId,
      "El manual cita la política de borrado.",
      "b.txt",
    );
    await setIngestedAt(stackId, first, "2026-01-01T00:00:01.000000Z");
    await setIngestedAt(stackId, second, "2026-01-01T00:00:02.000000Z");
    resetStub();
    const urls = enableEngineTransport(mildSystemOne);
    setToolResponse([FIRST_ANSWER, SECOND_ANSWER]);

    const body = await compileKgOk(app, stackId);

    expect(body.documents.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
    expect(body.documents[1]?.documentId).toBe(second);
    expect(body.documents[1]?.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(body.totals.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(urls.length).toBeGreaterThanOrEqual(1);

    const findings = await findingsOf(stackId);
    expect(findings.length).toBe(body.totals.findingsCreated);
    expectConflictIdentity(findings[0], second);
    expectConflictEvidence(findings[0]);
  });
});

describe.skipIf(skipReason !== false)("compile-kg reports a withheld grave contradiction as failed", () => {
  it("keeps the finding persisted and records the withheld sentence on the entry", async () => {
    const stackId = await createStack();
    await declareStackOntology(stackId);
    const documentId = await ingestStored(
      app,
      stackId,
      "El manual cita la política de retención y la política de borrado.",
    );
    resetStub();
    enableEngineTransport(severeSystemOne);
    setToolResponse([citaPairNoNodeCandidates()]);

    const body = await compileKgOk(app, stackId);

    const entry = body.documents[0];
    expect(entry?.status).toBe("failed");
    expect(String(entry?.error)).toContain("withheld");
    expect(entry?.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(body.totals).toMatchObject({
      documents: 1,
      compiled: 0,
      skipped: 0,
      failed: 1,
    });
    expect(body.totals.findingsCreated).toBeGreaterThanOrEqual(1);
    const findings = await findingsOf(stackId);
    expect(findings.length).toBeGreaterThanOrEqual(1);
    expect(findings[0]?.documentId).toBe(documentId);
  });
});
