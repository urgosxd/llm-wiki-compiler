/**
 * @file packages/llmwiki-kg/ts/src/routes/stacks-relationships-list-query-forms.test.ts
 * @description The THIRD suite over `GET /stacks/:stackId/relationships`: the accepted-VALUE matrix
 * of `include_retired` and the identity columns served verbatim (S2, S3, S4, S5).
 *
 * ## Why this file exists at all
 *
 * The first two suites prove the default, the two named booleans and the refusal SHAPE. What they
 * never pinned is the POPULATION the contract's own parser admits: `pydanticBoolean` accepts a
 * closed set of textual forms, an empty value is a present-but-unparseable one, and a repeated
 * parameter takes its LAST occurrence the way Starlette hands one to FastAPI. Those are the forms a
 * consumer UI and a shell user actually send, so they are pinned here rather than trusted.
 *
 * ## Why the identity assertions equalities are exact
 *
 * Polarity and modality ARE the edge's identity (`unique nulls not distinct (stack_id,
 * from_entity_id, to_entity_id, type, polarity, modality)`), so a read that coerced a null into a
 * string, or normalised a value it stored, would hand a client the identity of a different row.
 * The cases therefore compare the whole served row for the null case and the exact stored pair for
 * the set case, and both endpoints' labels come from the joined entity names.
 *
 * ## Why every case is deterministic and writes nothing through the route
 *
 * The rows are seeded by the case's own statements on the per-run database; the route under test is
 * only ever read. No case depends on the clock, on insertion order or on a vendor.
 */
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

useDomainPrefix("relationships-query-forms");

/** Every textual spelling `pydanticBoolean` accepts as TRUE, in the forms the matrix proves. */
const TRUE_FORMS = ["true", "1", "on", "t", "y", "yes", "TRUE", " yes "] as const;

/** Every textual spelling it accepts as FALSE. */
const FALSE_FORMS = ["false", "0", "off", "f", "n", "no", "FALSE"] as const;

/** One edge a case wants stored: its endpoints by name, its identity and whether it is marked. */
interface EdgeSpec {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity?: string | null;
  readonly modality?: string | null;
  readonly retired?: boolean;
}

/** A Stack with the two entities Alpha and Beta, and the ids the database minted for them. */
interface TwoEntities {
  readonly app: Express;
  readonly stackId: string;
  readonly ids: ReadonlyMap<string, string>;
}

/** That Stack plus the one live edge and one retired edge the matrix reads through. */
interface MarkedPair extends TwoEntities {
  readonly live: string;
  readonly retired: string;
}

/** Create one Stack through the public route and store its two entities. */
async function twoEntities(): Promise<TwoEntities> {
  const app = buildApp();
  const body = createBody(uniqueDomain("qforms"));
  const created = await request(app).post("/stacks").send(body);
  if (created.status !== 201) throw new Error(`stack create answered ${String(created.status)}`);
  const stackId: string = created.body.id;
  const rows = await database().execute<{ id: string; name: string }>(sql`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, 'Alpha', 'SYSTEM'), (${stackId}, 'Beta', 'SYSTEM')
    returning id, name`);
  const ids = new Map<string, string>();
  for (const row of rows) ids.set(row.name, row.id);
  return { app, stackId, ids };
}

/** Store each named edge in the Stack and answer the minted ids in the same order. */
async function storeEdges(stack: TwoEntities, edges: readonly EdgeSpec[]): Promise<string[]> {
  const stored: string[] = [];
  for (const edge of edges) {
    const rows = await database().execute<{ id: string }>(sql`
      insert into ontology_relationships
        (stack_id, from_entity_id, to_entity_id, type, polarity, modality, retired_at)
      values (${stack.stackId}, ${stack.ids.get(edge.from) ?? ""}, ${stack.ids.get(edge.to) ?? ""},
              ${edge.type}, ${edge.polarity ?? null}, ${edge.modality ?? null},
              case when ${edge.retired === true}::boolean then now() else null end)
      returning id`);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`relationship insert lost the type ${edge.type}`);
    stored.push(id);
  }
  return stored;
}

/**
 * The graph every matrix case reads: a live MENTIONS edge with both identity columns NULL and a
 * retired EMPLOYS edge whose polarity and modality are stored, its endpoints swapped.
 */
async function markedPair(): Promise<MarkedPair> {
  const stack = await twoEntities();
  const [live, retired] = await storeEdges(stack, [
    { from: "Alpha", to: "Beta", type: "MENTIONS" },
    {
      from: "Beta",
      to: "Alpha",
      type: "EMPLOYS",
      polarity: "negative",
      modality: "possible",
      retired: true,
    },
  ]);
  if (live === undefined || retired === undefined) {
    throw new Error("the marked pair was stored with fewer than two edges");
  }
  return { ...stack, live, retired };
}

/** GET one Stack's list with the raw query string a case builds. */
function list(stack: TwoEntities, query = ""): request.Test {
  return request(stack.app).get(`/stacks/${stack.stackId}/relationships${query}`);
}

/** Every served relationship id, in the order the response carried them. */
function idsOf(body: unknown): string[] {
  const rows = (body as { relationships: readonly { relationshipId: string }[] }).relationships;
  return rows.map(({ relationshipId }) => relationshipId);
}

/** One served row by its id, refusing an answer that omitted it. */
function servedRow(body: unknown, relationshipId: string): Record<string, unknown> {
  const rows = (body as { relationships: readonly Record<string, unknown>[] }).relationships;
  const hit = rows.find((row) => row["relationshipId"] === relationshipId);
  if (hit === undefined) throw new Error(`the response served no row ${relationshipId}`);
  return hit;
}

/** The two ids of a marked pair, sorted, so an inclusion assertion states a population. */
function bothIds(pair: MarkedPair): string[] {
  return [pair.live, pair.retired].sort();
}

beforeEach(deleteFixtureRows);

describe.skipIf(skipReason !== false)("every accepted spelling of include_retired", () => {
  it("includes a retired row for each TRUE form and excludes it for each FALSE form", async () => {
    const pair = await markedPair();

    for (const form of TRUE_FORMS) {
      const response = await list(pair, `?include_retired=${encodeURIComponent(form)}`).expect(200);
      expect(idsOf(response.body).sort()).toEqual(bothIds(pair));
    }
    for (const form of FALSE_FORMS) {
      const response = await list(pair, `?include_retired=${encodeURIComponent(form)}`).expect(200);
      expect(idsOf(response.body)).toEqual([pair.live]);
    }
  });

  it("refuses an empty value and reads the LAST occurrence of a repeated parameter", async () => {
    const pair = await markedPair();

    const empty = await list(pair, "?include_retired=");
    expect(empty.status).toBe(422);
    expect(empty.body.detail[0]).toMatchObject({ type: "bool_parsing", input: "" });

    const lastFalse = await list(pair, "?include_retired=true&include_retired=false").expect(200);
    expect(idsOf(lastFalse.body)).toEqual([pair.live]);

    const lastTrue = await list(pair, "?include_retired=false&include_retired=true").expect(200);
    expect(idsOf(lastTrue.body).sort()).toEqual(bothIds(pair));
  });
});

describe.skipIf(skipReason !== false)("the identity columns are served as stored", () => {
  it("serves nulls as null and the stored polarity and modality verbatim, with both labels", async () => {
    const pair = await markedPair();

    const response = await list(pair).expect(200);

    expect(servedRow(response.body, pair.live)).toEqual({
      relationshipId: pair.live,
      fromEntityId: pair.ids.get("Alpha"),
      toEntityId: pair.ids.get("Beta"),
      fromLabel: "Alpha",
      toLabel: "Beta",
      type: "MENTIONS",
      polarity: null,
      modality: null,
      retiredAt: null,
      supersededBy: null,
    });
    const retired = servedRow(response.body, pair.retired);
    expect(retired).toMatchObject({
      type: "EMPLOYS",
      polarity: "negative",
      modality: "possible",
      fromLabel: "Beta",
      toLabel: "Alpha",
    });
    expect(typeof retired["retiredAt"]).toBe("string");
    expect(String(retired["retiredAt"]).length).toBeGreaterThan(0);
  });
});

describe.skipIf(skipReason !== false)("the ordering under the filter", () => {
  it("orders two live edges of different types by type, not by insertion", async () => {
    const stack = await twoEntities();
    const [mentions, employs] = await storeEdges(stack, [
      { from: "Alpha", to: "Beta", type: "MENTIONS" },
      { from: "Alpha", to: "Beta", type: "EMPLOYS", polarity: "positive", modality: "asserted" },
    ]);

    const response = await list(stack, "?include_retired=false").expect(200);

    expect(idsOf(response.body)).toEqual([employs, mentions]);
  });
});
