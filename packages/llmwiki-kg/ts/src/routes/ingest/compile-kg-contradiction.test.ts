/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-contradiction.test.ts
 * @description The real contradiction engine over a whole-stack compile: two documents compiled
 * sequentially through the route form one candidate pair, and the persisted finding is read back
 * from the store with its evidence fingerprint. Production `contradictionRuntime`, only the socket
 * stubbed.
 */
import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { citaPairNoNodeCandidates, classified } from "../../core/contradiction/contradiction-test-fixtures.js";
import {
  disableEngine,
  enableEngineTransport,
} from "../../core/contradiction/contradiction-transport-fixtures.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../../core/lint/contradiction-store.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { createTransactionRunner } from "../../db.js";
import {
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  useDomainPrefix,
} from "../ingest-harness.js";
import {
  buildCompileKgApp,
  compileKgUrl,
  declareStackOntology,
  ingestStored,
  resetStub,
  setIngestedAt,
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

/** The Stack's persisted findings, read through the store's own reader. */
async function storedFindings(stackId: string): Promise<readonly StoredContradictionFinding[]> {
  const run = createTransactionRunner(database());
  return run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return readContradictionFindings(tx, stackId);
  });
}

let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  app = buildCompileKgApp();
  installFetchStub();
});

afterEach(async () => {
  disableEngine();
  uninstallFetchStub();
  await deleteFixtureRows();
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

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entries = response.body.documents as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.status)).toEqual(["compiled", "compiled"]);
    expect(entries[1]?.documentId).toBe(second);
    expect(entries[1]?.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(response.body.totals.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(urls.length).toBeGreaterThanOrEqual(1);

    const findings = await storedFindings(stackId);
    expect(findings.length).toBe(response.body.totals.findingsCreated);
    const conflict = findings[0];
    expect(conflict?.rule).toBe("kg.semantic-contradiction");
    expect(conflict?.class).toBe("relationship");
    expect(conflict?.threat).toBe("MEDIUM");
    expect(conflict?.documentId).toBe(second);
    expect(conflict?.evidenceFingerprint).toMatch(/^ev1:/);
    expect((conflict?.affectedRelationshipIds ?? []).length).toBeGreaterThanOrEqual(2);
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

    const response = await request(app).post(compileKgUrl(stackId)).expect(200);

    const entry = (response.body.documents as Array<Record<string, unknown>>)[0];
    expect(entry?.status).toBe("failed");
    expect(String(entry?.error)).toContain("withheld");
    expect(entry?.findingsCreated).toBeGreaterThanOrEqual(1);
    expect(response.body.totals).toMatchObject({
      documents: 1,
      compiled: 0,
      skipped: 0,
      failed: 1,
    });
    expect(response.body.totals.findingsCreated).toBeGreaterThanOrEqual(1);
    const findings = await storedFindings(stackId);
    expect(findings.length).toBeGreaterThanOrEqual(1);
    expect(findings[0]?.documentId).toBe(documentId);
  });
});
