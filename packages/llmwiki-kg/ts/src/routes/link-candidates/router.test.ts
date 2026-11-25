/**
 * @file packages/llmwiki-kg/ts/src/routes/link-candidates/router.test.ts
 * @description `GET /aks/v1/link-candidates/:stackId` over the composed app: what it answers, which
 * Stack it answers FROM, and what it refuses.
 *
 * ## Why the whole app and not the router alone
 *
 * The claim being tested is that the endpoint is reachable at that path on the shipped application,
 * so the mount line is part of what is under test — a locally mounted router would prove everything
 * except the wiring. No listening socket is opened: supertest drives the app in process.
 *
 * ## Why the database is a stub (no Postgres, no Docker, no skips)
 *
 * Precedent: `kg-app-harness.ts:103-111` injects a router `wrap` that hands the handler a stub
 * `Database`, so the REAL handler runs and only the SQL is replaced. The stub here answers by the
 * Stack its query *names*: the id arrives as a bind parameter and travels inside the query object, so
 * the stub reads it back instead of counting calls. A query that names no known Stack therefore
 * answers nothing, which is what makes scoping observable from the outside — a route that lost the id
 * (or substituted a default Stack) would answer with an empty list instead of another Stack's rows.
 *
 * ## What the score in the fixtures is
 *
 * One chunk of one document, which is `0.35`: the value `core/link-candidates/detect.test.ts` pins for
 * that shape. It is asserted here as the response body, not re-derived, so this suite fails if the
 * route ever stops forwarding the detector's own records.
 */

import request from "supertest";
import type { Express, NextFunction, Request, RequestHandler, Response as ExpressResponse } from "express";
import { describe, expect, it } from "vitest";

import { createRequireApiKey, type ApiKeyMiddleware } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { evidenceRef } from "../../core/link-candidates/pairs.js";
import type { Database, TransactionalHandler } from "../../db.js";
import { INVALID_API_KEY_DETAIL, PASS_THROUGH, TEST_API_KEY } from "../../kg-app-harness.js";
import { createApp } from "../../server.js";

/** The two Stacks this suite addresses. Neither is any kind of default. */
const STACK_A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const STACK_B = "1c9e3a44-5b2d-4f6a-9c31-8f0e2d4b6a55";

/** The document each Stack's single fixture chunk belongs to. */
const DOCUMENT_A = "0b5d0f5c-6f5f-4a2b-9f7e-1d3c5b7a9e11";
const DOCUMENT_B = "1a2b3c4d-0000-4000-8000-000000000002";

/** The four fixture entities: the mention text and the cached page each one resolves to. */
const ENTITIES = {
  a1: { identityKey: "ada lovelace", pageSlug: "Ada Lovelace" },
  b2: { identityKey: "analytical engine", pageSlug: "Analytical Engine" },
  d4: { identityKey: "difference engine", pageSlug: "Difference Engine" },
  e5: { identityKey: "charles babbage", pageSlug: "Charles Babbage" },
} as const;

/** One fixture entity id. */
type EntityId = keyof typeof ENTITIES;

/**
 * One `kg_evidence` mention row, in the column shape the detector's read selects.
 *
 * Every entity fixture has a cached page, so each mention of a two-entity chunk is a candidate.
 */
function mention(documentId: string, chunkIndex: number, entityId: EntityId): Record<string, unknown> {
  const entity = ENTITIES[entityId];
  return {
    document_id: documentId,
    chunk_index: chunkIndex,
    evidence_text: entity.identityKey,
    candidate_ref: evidenceRef(documentId, entity.identityKey),
    entity_id: entityId,
    identity_key: entity.identityKey,
    entity_name: entity.pageSlug,
    page_slug: entity.pageSlug,
  };
}

/** The mention rows each Stack's read answers with. No Stack owns an edge, so none suppresses a pair. */
const ROWS: ReadonlyMap<string, readonly unknown[]> = new Map([
  [STACK_A, [mention(DOCUMENT_A, 0, "a1"), mention(DOCUMENT_A, 0, "b2")]],
  [STACK_B, [mention(DOCUMENT_B, 2, "d4"), mention(DOCUMENT_B, 2, "e5")]],
]);

/** The answer Stack A's rows support: both mentions of one chunk, ordered by page slug. */
const EXPECTED_A = [
  {
    pageSlug: "Ada Lovelace",
    entityId: "a1",
    anchorText: "ada lovelace",
    chunkRef: `${DOCUMENT_A}:0`,
    score: 0.35,
  },
  {
    pageSlug: "Analytical Engine",
    entityId: "b2",
    anchorText: "analytical engine",
    chunkRef: `${DOCUMENT_A}:0`,
    score: 0.35,
  },
];

/** The answer Stack B's rows support: a different chunk of a different document, different entities. */
const EXPECTED_B = [
  {
    pageSlug: "Charles Babbage",
    entityId: "e5",
    anchorText: "charles babbage",
    chunkRef: `${DOCUMENT_B}:2`,
    score: 0.35,
  },
  {
    pageSlug: "Difference Engine",
    entityId: "d4",
    anchorText: "difference engine",
    chunkRef: `${DOCUMENT_B}:2`,
    score: 0.35,
  },
];

/** A stub database, plus the serialized queries it was asked, so a test can count reads. */
interface StubbedDatabase {
  readonly database: Database;
  readonly queries: string[];
}

/**
 * A `Database` stand-in that answers by the Stack its query names.
 *
 * A mention read (`from kg_evidence`) answers that Stack's rows; the relationship read answers no
 * edge; a query naming no known Stack answers nothing at all.
 */
function stubDatabase(): StubbedDatabase {
  const queries: string[] = [];
  const database = {
    execute: (query: unknown) => {
      const text = JSON.stringify(query) ?? "";
      queries.push(text);
      for (const [stackId, rows] of ROWS) {
        if (!text.includes(stackId)) continue;
        return Promise.resolve(text.includes("kg_evidence") ? rows : []);
      }
      return Promise.resolve([]);
    },
  } as unknown as Database;
  return { database, queries };
}

/** A router `wrap` that runs the handler against `tx`, with no transaction (harness precedent). */
function stubWrap(tx: Database): (handler: TransactionalHandler) => RequestHandler {
  return (handler) => (req: Request, res: ExpressResponse, next: NextFunction): void => {
    void handler(req, res, tx).catch(next);
  };
}

/** The composed app under test: real mounts, stubbed database, caller-chosen guard. */
function appWith(apiKey: ApiKeyMiddleware = PASS_THROUGH): StubbedDatabase & { readonly app: Express } {
  const stubbed = stubDatabase();
  const app = createApp({ wrap: stubWrap(stubbed.database), apiKey });
  return { ...stubbed, app };
}

describe("GET /aks/v1/link-candidates/:stackId", () => {
  it("answers with the candidates the detector derives, strongest first", async () => {
    const { app, queries } = appWith();

    const response = await request(app).get(`/aks/v1/link-candidates/${STACK_A}`);

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.body).toEqual(EXPECTED_A);
    // Two reads and no third: the Stack's mentions, then its relationship endpoints.
    expect(queries).toHaveLength(2);
  });

  it("answers only from the Stack the path names", async () => {
    const { app } = appWith();

    const first = await request(app).get(`/aks/v1/link-candidates/${STACK_A}`);
    const second = await request(app).get(`/aks/v1/link-candidates/${STACK_B}`);

    expect(first.body).toEqual(EXPECTED_A);
    expect(second.body).toEqual(EXPECTED_B);
  });
});

// Split from the block above so neither callback crosses the 39-line ceiling this repo enforces on
// every function, tests included (`scripts/lint-ratchet.ts`). The split is on the answer axis:
// what the read returns, then what it refuses to do.
describe("GET /aks/v1/link-candidates/:stackId refusals", () => {
  it("refuses a malformed stackId with the API's own 422 and reads nothing", async () => {
    const { app, queries } = appWith();

    const response = await request(app).get("/aks/v1/link-candidates/not-a-uuid");

    expect(response.status).toBe(422);
    expect(response.body).toEqual({
      detail: [
        {
          type: "uuid_parsing",
          loc: ["path", "stackId"],
          msg: "Input should be a valid UUID, invalid character: found `n` at 0",
          input: "not-a-uuid",
          ctx: { error: "invalid character: found `n` at 0" },
        },
      ],
    });
    expect(queries).toEqual([]);
  });

  it("never reaches a Stack when the path names none", async () => {
    const { app, queries } = appWith();

    const response = await request(app).get("/aks/v1/link-candidates");

    expect(response.status).toBe(404);
    expect(response.text).toBe('{"detail":"Not Found"}');
    expect(queries).toEqual([]);
  });

  it("requires the API key, exactly like every other KG read", async () => {
    const { app } = appWith(createRequireApiKey(parseConfig({ AKS_API_KEY: TEST_API_KEY })));
    const path = `/aks/v1/link-candidates/${STACK_A}`;

    const refused = await request(app).get(path);
    const accepted = await request(app).get(path).set("X-API-Key", TEST_API_KEY);

    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({ detail: INVALID_API_KEY_DETAIL });
    expect(accepted.status).toBe(200);
  });
});
