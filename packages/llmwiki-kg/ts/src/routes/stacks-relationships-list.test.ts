/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationships-list.test.ts
 * @description S1-S7 of `odd/tasks/relationships-list-contract.md`: `GET
 * /stacks/:stackId/relationships` publishes the edge identity (type, polarity, modality) beside the
 * retire and supersede state that `GET /domain/kg/stacks/:stackId/graph` withholds.
 *
 * ## Why every case drives the real router
 *
 * The contract is what a consumer UI receives, so each case seeds rows and reads them back through
 * `createStacksRouter` on `/stacks`: the query parsing, the tenant binding, the 404 sentence and the
 * response serialization are all the route's own, and no case inspects a helper in isolation.
 *
 * ## Why the marks are stamped by the case
 *
 * Nothing in these cases ingests, so the marks a Stack wears are the fixture's: `retired_at`,
 * `superseded_at` and `superseded_by` are set on the rows the case stored, which is the column
 * mechanism itself rather than a second stand-in for it.
 *
 * ## Why the fingerprint is a case of its own
 *
 * The route is a READ, and "mutates nothing" is the half of S7 that no status assertion can show:
 * the same rows, read before and after four calls, prove that no statement of this route writes.
 *
 * ## Why the suites are split and the fixtures named
 *
 * The house rule counts a `describe` callback against the same forty-line budget as any other
 * function, so one suite per question keeps each suite a readable whole; and the graph every case
 * reads through — one Stack, one live edge, one marked one — is built once in a named helper rather
 * than copied into every case.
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
  expectOracleTimestamp,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "./stacks-harness.js";

useDomainPrefix("relationships-list");

/** The ten response keys every relationship row carries, in the order S1 names them. */
const RELATIONSHIP_KEYS = [
  "relationshipId",
  "fromEntityId",
  "toEntityId",
  "fromLabel",
  "toLabel",
  "type",
  "polarity",
  "modality",
  "retiredAt",
  "supersededBy",
] as const;

/** The route under test, spelled once so a rename cannot leave a case asking a dead path. */
const route = (stackId: string): string => `/stacks/${stackId}/relationships`;

/** One edge a case wants stored: its endpoints by entity name, its identity and its two qualifiers. */
interface SeedEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity?: string | null;
  readonly modality?: string | null;
}

/** The two-endpoint graph every case below reads through, seeded with one Stack of its own. */
interface SeededStack {
  readonly app: Express;
  readonly stackId: string;
  readonly entities: Map<string, string>;
}

/** The graph the retirement cases read: one live MENTIONS edge and one retired EMPLOYS beside it. */
interface MarkedStack {
  readonly stack: SeededStack;
  readonly live: string;
  readonly retired: string;
}

/** One Alpha-to-Beta edge of this type, with the qualifiers a case names. */
function edgeOf(type: string, qualifiers: Partial<SeedEdge> = {}): SeedEdge {
  return { from: "Alpha", to: "Beta", type, ...qualifiers };
}

/** Create one Stack through the public route and answer its id. */
async function createStack(app: Express): Promise<string> {
  const created = await request(app).post("/stacks").send(createBody(uniqueDomain("list")));
  expect(created.status).toBe(201);
  return String(created.body.id);
}

/** Store one entity row per name in one Stack and answer their ids keyed by name. */
async function seedEntities(stackId: string, names: readonly string[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const name of names) {
    const rows = await database().execute<{ id: string }>(sql`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, ${name}, 'SYSTEM') returning id`);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost ${name}`);
    ids.set(name, id);
  }
  return ids;
}

/** A fresh Stack holding the two entities Alpha and Beta, ready for edges. */
async function seededStack(): Promise<SeededStack> {
  const app = buildApp();
  const stackId = await createStack(app);
  const entities = await seedEntities(stackId, ["Alpha", "Beta"]);
  return { app, stackId, entities };
}

/** Store one relationship row and answer the id the database minted for it. */
async function seedEdge(stack: SeededStack, edge: SeedEdge): Promise<string> {
  const rows = await database().execute<{ id: string }>(sql`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, polarity, modality)
    values (${stack.stackId}, ${stack.entities.get(edge.from) ?? ""},
            ${stack.entities.get(edge.to) ?? ""},
            ${edge.type}, ${edge.polarity ?? null}, ${edge.modality ?? null})
    returning id`);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`relationship insert lost the type ${edge.type}`);
  return id;
}

/** A Stack with one live MENTIONS edge and one retired EMPLOYS edge beside it. */
async function markedStack(): Promise<MarkedStack> {
  const stack = await seededStack();
  const live = await seedEdge(stack, edgeOf("MENTIONS"));
  const retired = await seedEdge(stack, edgeOf("EMPLOYS"));
  await database().execute(
    sql`update ontology_relationships set retired_at = now() where id = ${retired}`,
  );
  return { stack, live, retired };
}

/** Stamp the supersession mark on one relationship row, the columns a supersession writes. */
async function supersedeEdge(relationshipId: string, reference: string): Promise<void> {
  await database().execute(sql`
    update ontology_relationships
    set superseded_at = now(), superseded_by = ${reference}
    where id = ${relationshipId}`);
}

/** Stamp the retirement mark on one entity row, so the label join is proved unfiltered. */
async function retireEntity(entityId: string): Promise<void> {
  await database().execute(
    sql`update ontology_entities set retired_at = now() where id = ${entityId}`,
  );
}

/** GET one Stack's relationship list, optionally narrowed by the query string a case names. */
function listRelationships(stack: SeededStack, query = ""): request.Test {
  return request(stack.app).get(`${route(stack.stackId)}${query}`);
}

/** Every graph row one Stack holds, serialized, so a read that wrote anything shows up. */
async function graphFingerprint(stackId: string): Promise<string> {
  const relationships = await database().execute<Record<string, unknown>>(sql`
    select id, retired_at, superseded_at, superseded_by from ontology_relationships
    where stack_id = ${stackId} order by id`);
  const entities = await database().execute<Record<string, unknown>>(sql`
    select id, name, retired_at from ontology_entities
    where stack_id = ${stackId} order by id`);
  return JSON.stringify({ relationships, entities });
}

/** The ids one response served, in the order it served them. */
function servedIds(body: unknown): string[] {
  const relationships = (body as { relationships: readonly { relationshipId: string }[] })
    .relationships;
  return relationships.map((row) => row.relationshipId);
}

/** One served row by its id, or undefined when the response omitted it. */
function rowOf(body: unknown, relationshipId: string): Record<string, unknown> | undefined {
  const relationships = (
    body as { relationships: readonly Record<string, unknown>[] }
  ).relationships;
  return relationships.find((row) => row["relationshipId"] === relationshipId);
}

beforeEach(deleteFixtureRows);

describe.skipIf(skipReason !== false)("the served relationship row", () => {
  it("answers 200 with the exact camelCase shape S1 names and both labels joined", async () => {
    const stack = await seededStack();
    const edge = edgeOf("EMPLOYS", { polarity: "positive", modality: "asserted" });
    const relationshipId = await seedEdge(stack, edge);

    const response = await listRelationships(stack).expect(200);

    expect(Object.keys(response.body)).toEqual(["relationships"]);
    const [served] = response.body.relationships;
    expect(Object.keys(served)).toEqual([...RELATIONSHIP_KEYS]);
    expect(served).toEqual({
      relationshipId,
      fromEntityId: stack.entities.get("Alpha"),
      toEntityId: stack.entities.get("Beta"),
      fromLabel: "Alpha",
      toLabel: "Beta",
      type: "EMPLOYS",
      polarity: "positive",
      modality: "asserted",
      retiredAt: null,
      supersededBy: null,
    });
  });
});

describe.skipIf(skipReason !== false)("the retirement filter widens by default", () => {
  it("serves a retired row beside the live one when include_retired is absent", async () => {
    const { stack, live, retired } = await markedStack();

    const response = await listRelationships(stack).expect(200);

    expect(servedIds(response.body)).toContain(live);
    expectOracleTimestamp(rowOf(response.body, retired)?.["retiredAt"]);
  });

  it("serves a retired row when include_retired is true", async () => {
    const { stack, retired } = await markedStack();

    const response = await listRelationships(stack, "?include_retired=true").expect(200);

    expect(servedIds(response.body)).toContain(retired);
    expectOracleTimestamp(rowOf(response.body, retired)?.["retiredAt"]);
  });
});

describe.skipIf(skipReason !== false)("include_retired=false narrows one axis only", () => {
  it("excludes the retired row and keeps the live one beside it", async () => {
    const { stack, live, retired } = await markedStack();

    const response = await listRelationships(stack, "?include_retired=false").expect(200);

    expect(servedIds(response.body)).toEqual([live]);
    expect(rowOf(response.body, retired)).toBeUndefined();
    expect(response.body.relationships[0].retiredAt).toBeNull();
  });

  it("keeps a superseded row, served with supersededBy non-null", async () => {
    const stack = await seededStack();
    const superseded = await seedEdge(stack, edgeOf("EMPLOYS"));
    await supersedeEdge(superseded, "claim:manual:p4");

    const response = await listRelationships(stack, "?include_retired=false").expect(200);

    expect(servedIds(response.body)).toEqual([superseded]);
    expect(response.body.relationships[0].supersededBy).toBe("claim:manual:p4");
    expect(response.body.relationships[0].retiredAt).toBeNull();
  });
});

describe.skipIf(skipReason !== false)("the refusals this route answers", () => {
  it("answers 422 on the query axis for a value that cannot mean either boolean", async () => {
    const stack = await seededStack();

    const response = await listRelationships(stack, "?include_retired=maybe");

    expect(response.status).toBe(422);
    expect(response.body).toEqual({
      detail: [
        {
          type: "bool_parsing",
          loc: ["query", "include_retired"],
          msg: "Input should be a valid boolean, unable to interpret input",
          input: "maybe",
        },
      ],
    });
  });

  it("answers the sibling 404 sentence for a Stack no row carries", async () => {
    const stack = await seededStack();
    const unknownStack = randomUUID();

    const response = await request(stack.app).get(route(unknownStack));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: `Stack '${unknownStack}' not found` });
  });
});

describe.skipIf(skipReason !== false)("the ordering the list serves", () => {
  it("orders by type and then by id, whatever order the rows were stored in", async () => {
    const stack = await seededStack();
    const rows = [
      { id: await seedEdge(stack, edgeOf("MENTIONS")), type: "MENTIONS" },
      {
        id: await seedEdge(stack, edgeOf("EMPLOYS", { polarity: "positive", modality: "asserted" })),
        type: "EMPLOYS",
      },
      {
        id: await seedEdge(stack, edgeOf("EMPLOYS", { polarity: "negative", modality: "asserted" })),
        type: "EMPLOYS",
      },
    ];
    const expected = [...rows]
      .sort((left, right) => left.type.localeCompare(right.type) || left.id.localeCompare(right.id))
      .map((row) => row.id);

    const response = await listRelationships(stack).expect(200);

    expect(servedIds(response.body)).toEqual(expected);
  });
});

describe.skipIf(skipReason !== false)("the endpoint label joins", () => {
  it("still names both endpoints of an edge whose target entity is retired", async () => {
    const stack = await seededStack();
    const relationshipId = await seedEdge(stack, edgeOf("EMPLOYS"));
    await retireEntity(stack.entities.get("Beta") ?? "");

    const response = await listRelationships(stack).expect(200);

    expect(servedIds(response.body)).toEqual([relationshipId]);
    expect(response.body.relationships[0].fromLabel).toBe("Alpha");
    expect(response.body.relationships[0].toLabel).toBe("Beta");
  });
});

describe.skipIf(skipReason !== false)("what the read costs the Stack", () => {
  it("leaves every graph row unchanged across included, excluded and refused reads", async () => {
    const { stack, retired } = await markedStack();
    await supersedeEdge(retired, "claim:manual:p4");
    const before = await graphFingerprint(stack.stackId);

    await listRelationships(stack).expect(200);
    await listRelationships(stack, "?include_retired=false").expect(200);
    await listRelationships(stack, "?include_retired=maybe").expect(422);
    await request(stack.app).get(route(randomUUID())).expect(404);

    expect(await graphFingerprint(stack.stackId)).toBe(before);
  });
});
