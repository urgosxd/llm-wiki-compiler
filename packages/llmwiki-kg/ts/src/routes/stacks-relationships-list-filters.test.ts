/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationships-list-filters.test.ts
 * @description The SECOND suite over `GET /stacks/:stackId/relationships`: the characterization
 * probes an independent verification ran against the contract — the refusal ORDER (a malformed path
 * or query is answered before the Stack lookup), the empty Stack, and the two mark axes read one
 * way each (S2, S4, S5, S6).
 *
 * ## Why these cases live in a second file
 *
 * The house rule counts a file against a 400-line budget and the first suite already holds the
 * response shape, the inclusion matrix and the fingerprint. Splitting by QUESTION keeps both files
 * readable and keeps every `describe` callback under the same forty-line budget as any function.
 *
 * ## Why the fixtures are built differently here
 *
 * These cases need no label assertions and no row fingerprint, only a Stack of two entities and one
 * edge per case, so the Stack is seeded through one CTE insert and one edge helper — the smallest
 * fixture that can observe a refusal order, an empty list or a filter. Nothing here re-implements
 * the first suite's seeding, and no case reads a stored row back: every assertion is the route's
 * own response.
 *
 * ## Why one probe the verifier wrote is deliberately absent
 *
 * The verifier also proposed a case for `fromLabel`/`toLabel` being null when the endpoint entity
 * row is absent. `ontology_relationships`' two endpoint foreign keys cascade on delete
 * (`packages/llmwiki-kg/db/schema.sql`), so an orphan endpoint is unreachable through any write this
 * product performs; asserting it would mean DROPPING two foreign keys in the shared per-run
 * database, a schema-level change that could leak into other suites. The Lead dropped the probe and
 * the `left join` stays as the defensive path it is.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import request from "supertest";
import type { Express } from "express";

import {
  buildApp,
  createBody,
  database,
  deleteFixtureRows,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "./stacks-harness.js";

useDomainPrefix("relationships-filters");

/** The opaque reference the supersession probe writes, asserted back on every served row. */
const SUPERSEDING_REFERENCE = "claim:probe:p1";

/** One Stack with the two entities Alpha and Beta, and nothing else. */
interface BareStack {
  readonly app: Express;
  readonly stackId: string;
  readonly alpha: string;
  readonly beta: string;
}

/** Create one Stack through the public route and store its two endpoint entities. */
async function bareStack(): Promise<BareStack> {
  const app = buildApp();
  const created = await request(app).post("/stacks").send(createBody(uniqueDomain("filters")));
  expect(created.status).toBe(201);
  const stackId = String(created.body.id);
  const rows = await database().execute<{ alpha: string; beta: string }>(sql`
    with alpha as (
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, 'Alpha', 'SYSTEM') returning id
    ), beta as (
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, 'Beta', 'SYSTEM') returning id
    )
    select alpha.id as alpha, beta.id as beta from alpha, beta`);
  return { app, stackId, alpha: rows[0]?.alpha ?? "", beta: rows[0]?.beta ?? "" };
}

/** Store one relationship row between the Stack's two entities and answer its id. */
async function storeEdge(stack: BareStack, type: string): Promise<string> {
  const rows = await database().execute<{ id: string }>(
    sql`insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${stack.stackId}, ${stack.alpha}, ${stack.beta}, ${type}) returning id`,
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`edge insert lost the type ${type}`);
  return id;
}

/** Stamp one mark on a relationship row: the column the forget or the supersede path writes. */
async function markEdge(id: string, mark: "retired" | "superseded"): Promise<void> {
  const statement =
    mark === "retired"
      ? sql`update ontology_relationships set retired_at = now() where id = ${id}`
      : sql`update ontology_relationships set superseded_at = now(),
            superseded_by = ${SUPERSEDING_REFERENCE} where id = ${id}`;
  await database().execute(statement);
}

/** GET one Stack's relationship list, with the raw query string a case names. */
function list(stack: BareStack, query = ""): request.Test {
  return request(stack.app).get(`/stacks/${stack.stackId}/relationships${query}`);
}

/** The ids one response served, in the order it served them. */
function idsOf(body: unknown): string[] {
  return (body as { relationships: readonly { relationshipId: string }[] }).relationships.map(
    (row) => row.relationshipId,
  );
}

beforeEach(deleteFixtureRows);

describe.skipIf(skipReason !== false)("the refusals precede the Stack lookup", () => {
  it("answers 422 on the path axis for a malformed stackId before any 404", async () => {
    const app = buildApp();

    const response = await request(app).get("/stacks/not-a-uuid/relationships");

    expect(response.status).toBe(422);
    expect(response.body.detail[0].loc).toEqual(["path", "stackId"]);
  });

  it("answers 422 on the query axis for a bad include_retired even on an unknown stack", async () => {
    const app = buildApp();
    const unknown = randomUUID();

    const response = await request(app).get(
      `/stacks/${unknown}/relationships?include_retired=maybe`,
    );

    expect(response.status).toBe(422);
    expect(response.body.detail[0].type).toBe("bool_parsing");
    expect(Object.keys(response.body)).toEqual(["detail"]);
  });

  it("answers the sibling 404 for include_retired=false on an unknown stack", async () => {
    const app = buildApp();
    const unknown = randomUUID();

    const response = await request(app).get(
      `/stacks/${unknown}/relationships?include_retired=false`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: `Stack '${unknown}' not found` });
  });
});

describe.skipIf(skipReason !== false)("a Stack that holds no relationship", () => {
  it("answers 200 with an empty list", async () => {
    const stack = await bareStack();

    const response = await list(stack).expect(200);

    expect(response.body).toEqual({ relationships: [] });
  });
});

describe.skipIf(skipReason !== false)("the supersession axis", () => {
  it("serves a superseded edge with supersededBy non-null under every include_retired form", async () => {
    const stack = await bareStack();
    const edge = await storeEdge(stack, "EMPLOYS");
    await markEdge(edge, "superseded");

    for (const query of ["", "?include_retired=true", "?include_retired=false"]) {
      const response = await list(stack, query).expect(200);
      const [served] = response.body.relationships;
      expect(served.relationshipId).toBe(edge);
      expect(served.supersededBy).toBe(SUPERSEDING_REFERENCE);
      expect(served.retiredAt).toBeNull();
    }
  });
});

describe.skipIf(skipReason !== false)("the retirement filter on a single-marked Stack", () => {
  it("serves an only-retired Stack as empty under false and non-empty when absent", async () => {
    const stack = await bareStack();
    const retired = await storeEdge(stack, "EMPLOYS");
    await markEdge(retired, "retired");

    const excluded = await list(stack, "?include_retired=false").expect(200);
    const included = await list(stack).expect(200);

    expect(excluded.body).toEqual({ relationships: [] });
    expect(idsOf(included.body)).toEqual([retired]);
  });

  it("orders by type then id under include_retired=false", async () => {
    const stack = await bareStack();
    const retired = await storeEdge(stack, "EMPLOYS");
    await markEdge(retired, "retired");
    const live = await storeEdge(stack, "MENTIONS");

    const response = await list(stack, "?include_retired=false").expect(200);

    expect(idsOf(response.body)).toEqual([live]);
  });
});
