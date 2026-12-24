/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest-contract.test.ts
 * @description Response envelopes, validation order, 404 handling, and the honesty of the
 * phase-one counters.
 *
 * ## Why the two-phase flag lives here
 *
 * Both bodies are contracts a client reads, and both say `entities_extracted`: a `0` in the ingest
 * body means NOT COMPUTED while a `0` in the compile body means ZERO FOUND. The field that tells
 * them apart (`extraction_pending`) is asserted next to the key-set oracles of both shapes, so a
 * change that dropped it from either body fails in one file rather than nowhere.
 */

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { COMPILE_RESPONSE_KEYS, RESPONSE_KEYS, useDomainPrefix } from "./ingest-harness.js";

import type { Express } from "express";
import { installFetchStub, uninstallFetchStub } from "../core/extraction-harness.js";
import { UNKNOWN_UUID, createDocument, createStack, createTestApp, deleteFixtureRows, ingestThenCompile, ingestUrl, skipReason, stackSnapshot } from "./ingest-harness.js";
import { ingestAndCompile, OPEN_QUERY } from "./ingest/ingest-compile-helpers.js";

// This file owns its own domain namespace: the split suites run in parallel
// against one database and the cleanup deletes by prefix.
useDomainPrefix("contract");

/** Real prose, so phase one stores a chunk and phase two has something to extract from. */
const BODY = "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook.";

/** What the extraction model answers for {@link BODY}: three entities and one edge. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "runbook" },
      relation: { type: "deja sin efecto" },
      object: { type: "policy", name: "política anterior" },
    },
  ],
  entities: [{ type: "role", name: "coordinador" }],
};

/**
 * Ingests one document and hands back its 200 body with the envelope already pinned.
 *
 * Both counter cases below read the same phase-one answer, and the key set is ONE contract:
 * asserting it here means the two cases cannot drift on the envelope while disagreeing about
 * nothing else.
 *
 * @param app - The running app.
 * @param stackId - The Stack that owns the document.
 * @param documentId - The document to ingest.
 * @returns The response body, with the key set already asserted.
 */
async function ingestPinnedEnvelope(
  app: Express,
  stackId: string,
  documentId: string,
): Promise<Record<string, unknown>> {
  const response = await request(app).post(ingestUrl(stackId, documentId)).expect(200);
  expect(Object.keys(response.body)).toEqual([...RESPONSE_KEYS]);
  return response.body as Record<string, unknown>;
}

describe.skipIf(skipReason !== false)("ingest request handling (no gateway)", () => {
    let app: Express;

    beforeEach(async () => {
      await deleteFixtureRows();
      app = createTestApp();
      installFetchStub();
    });

    afterEach(async () => {
      uninstallFetchStub();
      await deleteFixtureRows();
    });

    it("answers 200 with the oracle's exact field set and order", async () => {
      const stackId = await createStack();
      // A whitespace-only document yields no chunks, so no provider call happens —
      // this pins the response envelope without spending money.
      const documentId = await createDocument(stackId, "   \n\n   ");

      const body = await ingestPinnedEnvelope(app, stackId, documentId);

      expect(body).toEqual({
        document_id: documentId,
        chunks_created: 0,
        entities_extracted: 0,
        entities_in_stack: 0,
        relationships_extracted: 0,
        relationships_written: 0,
        relationships_in_stack: 0,
        truncated: false,
        descriptions_synthesized: false,
        extraction_pending: true,
      });
    });

    it("marks a real ingest extraction_pending, where the zero counters are placeholders", async () => {
      // Phase one performs no extraction, so a 0 here is NOT COMPUTED — the point of the flag.
      // The other keys keep exactly what they always reported: a real chunk count, a boolean
      // truncation flag and the Stack's own entity total.
      const stackId = await createStack();
      const documentId = await createDocument(stackId, BODY);

      const body = await ingestPinnedEnvelope(app, stackId, documentId);

      expect(body).toMatchObject({
        extraction_pending: true,
        entities_extracted: 0,
        relationships_extracted: 0,
        relationships_written: 0,
      });
      expect(body.chunks_created).toBeGreaterThan(0);
      expect(body.truncated).toBe(false);
      expect(body.entities_in_stack).toBe(0);
      expect(body.relationships_in_stack).toBe(0);
      expect(body.descriptions_synthesized).toBe(false);
    });

    it("marks a compile extraction_pending: false, where a zero would be a computed zero", async () => {
      const stackId = await createStack();
      const documentId = await createDocument(stackId, BODY);

      // The Stack declares no ontology, so this case names the OPEN contract: its fixture
      // answer is the free-form `deja sin efecto` triplet, which `strict` would drop.
      const compiled = await ingestAndCompile(app, stackId, documentId, [ANSWER], OPEN_QUERY);

      expect(Object.keys(compiled.body)).toEqual([...COMPILE_RESPONSE_KEYS]);
      expect(compiled.body.extraction_pending).toBe(false);
      // A real COUNT, not a placeholder: the answer names three entities and one edge.
      expect(compiled.body.entities_extracted).toBeGreaterThan(0);
      // The rest of the compile body is unchanged in value and in type.
      expect(compiled.body.chunks_read).toBeGreaterThan(0);
      expect(compiled.body.relationships_extracted).toBe(1);
      expect(compiled.body.relationships_written).toBe(1);
      expect(compiled.body.descriptions_synthesized).toBe(false);
      expect(typeof compiled.body.entities_in_stack).toBe("number");
      expect(typeof compiled.body.relationships_in_stack).toBe("number");
      expect(["assessed", "not-assessed"]).toContain(compiled.body.contradiction_assessment);
      expect(typeof compiled.body.contradiction_findings).toBe("number");
      expect(compiled.body).toHaveProperty("contradiction_reason");
      expect(compiled.body).toHaveProperty("contradiction_detail");
    });

    it("flips extraction_pending true to false, so the same entities_extracted reads unambiguously", async () => {
      // The whole point: one document, one key, two phases. Nothing except the flag separates
      // "nobody extracted yet" from "extraction ran and found this many".
      const stackId = await createStack();
      const documentId = await createDocument(stackId, BODY);

      const ingested = await ingestPinnedEnvelope(app, stackId, documentId);
      const compiled = await ingestThenCompile(app, stackId, documentId, [ANSWER]);

      expect(ingested.extraction_pending).toBe(true);
      expect(compiled.body.extraction_pending).toBe(false);
      expect(ingested.entities_extracted).toBe(0);
      expect(compiled.body.entities_extracted).toBeGreaterThan(0);
      expect(ingested.document_id).toBe(compiled.body.document_id);
    });

    it("writes nothing when the bytes cannot be read as UTF-8", async () => {
      // The refused ingest is asserted against what the Stack held BEFORE it, so an absent
      // chunk row and untouched counters are measured rather than assumed.
      const stackId = await createStack();
      const documentId = await createDocument(stackId, Uint8Array.from([0xff, 0xfe, 0x00, 0x01]));
      const before = await stackSnapshot(stackId);

      await request(app).post(ingestUrl(stackId, documentId)).expect(415);

      expect(before.chunks).toBe(0);
      expect(before.entities).toBe(0);
      expect(await stackSnapshot(stackId)).toEqual(before);
    });

    it("answers 422 for both malformed uuids, in declaration order", async () => {
      // Measured on the oracle: `stackId` entry first, then `doc_id`, each with
      // Pydantic's `uuid_parsing` details.
      const response = await request(app)
        .post("/stacks/not-a-uuid/documents/also-bad/ingest")
        .expect(422);

      const detail = response.body.detail as Array<{ type: string; loc: string[]; input: string }>;
      expect(detail).toHaveLength(2);
      expect(detail[0]?.loc).toEqual(["path", "stackId"]);
      expect(detail[0]?.input).toBe("not-a-uuid");
      expect(detail[0]?.type).toBe("uuid_parsing");
      expect(detail[1]?.loc).toEqual(["path", "doc_id"]);
      expect(detail[1]?.input).toBe("also-bad");
    });

    it("reports path and query failures together, path entries first", async () => {
      // Measured: three entries in the order stackId, doc_id, query.
      const response = await request(app)
        .post("/stacks/nope/documents/nope2/ingest?synthesize_descriptions=maybe")
        .expect(422);

      const detail = response.body.detail as Array<{ type: string; loc: string[] }>;
      expect(detail.map((entry) => entry.loc)).toEqual([
        ["path", "stackId"],
        ["path", "doc_id"],
        ["query", "synthesize_descriptions"],
      ]);
      expect(detail[2]?.type).toBe("bool_parsing");
    });

    it("rejects an unparseable query flag even with valid uuids", async () => {
      // Measured: `""` and `"maybe"` both answer bool_parsing.
      const response = await request(app)
        .post(ingestUrl(UNKNOWN_UUID, UNKNOWN_UUID, "?synthesize_descriptions="))
        .expect(422);

      const detail = response.body.detail as Array<{ loc: string[]; input: unknown }>;
      expect(detail).toHaveLength(1);
      expect(detail[0]?.loc).toEqual(["query", "synthesize_descriptions"]);
      expect(detail[0]?.input).toBe("");
    });

    it("answers 404 naming both the document and the stack", async () => {
      // Measured wording, including the stack id — an unknown stack and an unknown
      // document produce the same message because the lookup joins both tables.
      const response = await request(app)
        .post(ingestUrl(UNKNOWN_UUID, UNKNOWN_UUID))
        .expect(404);

      expect(response.body).toEqual({
        detail: `Document ${UNKNOWN_UUID} not found in Stack ${UNKNOWN_UUID}`,
      });
    });

    it("answers 404 when the document belongs to a different stack", async () => {
      // The lookup is scoped by `stack_id`, so a real document under the wrong
      // stack is a 404 carrying both ids, not a 500 or a cross-stack ingest.
      const stackA = await createStack();
      const stackB = await createStack();
      const documentId = await createDocument(stackA, "Some text.");

      const response = await request(app).post(ingestUrl(stackB, documentId)).expect(404);

      expect(response.body).toEqual({
        detail: `Document ${documentId} not found in Stack ${stackB}`,
      });
    });
  },
);
