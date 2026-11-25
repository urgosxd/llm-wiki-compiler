/**
 * @file packages/llmwiki-kg/ts/src/routes/link-candidates/router.db.test.ts
 * @description `GET /aks/v1/link-candidates/:stackId` end to end over a REAL, fully migrated
 * schema: which Stack the answer comes from, which pair a stored edge suppresses, what the read
 * leaves behind, and what the boundary refuses.
 *
 * ## Why this file exists beside `router.test.ts`
 *
 * That suite stubs `Database`, so the SQL is never executed and its assertions hold whatever the
 * statements say. Measured against this file's cases: widening `readMentionRows` to
 * `where e.stack_id = ${stackId} or true` leaves every stubbed case green while THIS file answers
 * with the other Stack's pages, and widening `readLinkedPairKeys` the same way leaves a Stack
 * answering `[]` because a DIFFERENT Stack holds a row over its entities. Both statements are
 * therefore observable here or nowhere.
 *
 * ## Why two Stacks, always
 *
 * A single-Stack fixture cannot tell scoping from silence: a route that read every row of the
 * database and a route that read one Stack's would answer the same thing. Every case therefore
 * seeds TWO Stacks whose answers differ, and each request must produce its own and only its own.
 *
 * ## Why the relationship case is not just "the candidate vanishes"
 *
 * `ontology_relationships`' two endpoint columns are foreign keys into `ontology_entities(id)`, not
 * into `(stack_id, id)`, so a row stored under ANOTHER Stack can name this Stack's entities — the
 * shape `core/lint/orphan-entity.test.ts` uses for the same scope question. Two cases state the rule
 * from both sides: an edge this Stack holds suppresses its pair, and an edge another Stack holds
 * does not.
 *
 * ## Why nothing may be written
 *
 * S1 says a candidate is computed and returned, never persisted. The four tables this feature reads
 * are counted before and after the request, and the figures must be equal — a write anywhere in the
 * read would move one of them.
 */
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createClient, createDatabase, createRequestTransactionWrapper } from "../../db.js";
import { PASS_THROUGH } from "../../kg-app-harness.js";
import { entityRef } from "../../routes/ingest/candidates.js";
import { createApp } from "../../server.js";
import { idOf, kgAxisStack } from "../../testing/kg-axis-suite.js";
import { suiteDatabase } from "../../testing/suite-database.js";

/** This process's database, and the gate every case below runs behind. */
const probe = await suiteDatabase("Live link-candidate route coverage needs a Postgres database.");

/** One connection for the whole file: the seed writes and the served reads share it. */
const client = createClient(probe.url, 3);

/** The shipped application, bound to this file's database instead of the process-wide pool. */
const app = createApp({
  wrap: createRequestTransactionWrapper(createDatabase(client)),
  apiKey: PASS_THROUGH,
});

/** One Stack a case seeds: its entities, the page each caches, and the chunk they are mentioned in. */
interface SeedSpec {
  readonly slug: string;
  readonly names: readonly string[];
  readonly chunkIndex: number;
}

/** A seeded Stack, named by the ids the assertions read it with. */
interface SeededStack {
  readonly stackId: string;
  readonly documentId: string;
  readonly ids: ReadonlyMap<string, string>;
}

/**
 * Store one Stack: its entities, one cached page each, and one `entity` evidence mention each.
 *
 * The identity key is the entities' own lowercased name, which is what the `fill_identity_key`
 * trigger derives, and the ref is `entityRef`'s — the one string the ingest writer stores.
 */
async function seedStack(spec: SeedSpec): Promise<SeededStack> {
  const fixture = await kgAxisStack(client, spec.slug);
  const documentId = await fixture.document();
  const ids = await fixture.namedEntities(
    spec.names.map((name) => ({ name, identityKey: name.toLowerCase() })),
  );
  for (const name of spec.names) {
    const entityId = idOf(ids, name);
    await client`
      insert into entity_pages (entity_id, stack_id, entity_name, markdown, graph_version)
      values (${entityId}, ${fixture.stackId}, ${name}, ${`# ${name}`}, 'gv-1')`;
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${fixture.stackId}, 'entity', ${entityRef(documentId, name.toLowerCase())},
              ${documentId}, ${spec.chunkIndex}, ${name})`;
  }
  return { stackId: fixture.stackId, documentId, ids };
}

/** The page slugs one answer carries, in the order the endpoint returned them. */
function slugsOf(body: unknown): readonly string[] {
  return (body as readonly { readonly pageSlug: string }[]).map((entry) => entry.pageSlug);
}

/** Assert every entity an answer names belongs to `own` and to no member of `foreign`. */
function expectOwnEntities(
  body: unknown,
  own: ReadonlyMap<string, string>,
  foreign: ReadonlyMap<string, string>,
): void {
  const answered = (body as readonly { readonly entityId: string }[]).map((entry) => entry.entityId);
  const foreignIds = new Set(foreign.values());
  expect(answered).toHaveLength(own.size);
  // The answer is this Stack's whole population, and never one of the other Stack's entities.
  expect([...own.values()]).toEqual(expect.arrayContaining(answered));
  expect(answered.some((id) => foreignIds.has(id))).toBe(false);
}

/** How many rows of each of the four tables this feature reads one Stack holds, right now. */
async function countsOf(stackId: string): Promise<Readonly<Record<string, number>>> {
  const rows = await client<{ table_name: string; count: number }[]>`
    select 'kg_evidence' as table_name, count(*)::int as count
      from kg_evidence where stack_id = ${stackId}
    union all
    select 'ontology_relationships', count(*)::int
      from ontology_relationships where stack_id = ${stackId}
    union all
    select 'entity_pages', count(*)::int from entity_pages where stack_id = ${stackId}
    union all
    select 'ontology_entities', count(*)::int from ontology_entities where stack_id = ${stackId}`;
  return Object.fromEntries(rows.map((row) => [row.table_name, row.count]));
}

describe.skipIf(probe.skipReason !== false)("GET /aks/v1/link-candidates/:stackId over a live schema", () => {
  it("answers each Stack with its own pages and no entity of the other", async () => {
    const first = await seedStack({ slug: "rc-live-a", names: ["Ada Lovelace", "Analytical Engine"], chunkIndex: 0 });
    const second = await seedStack({ slug: "rc-live-b", names: ["Difference Engine", "Charles Babbage"], chunkIndex: 2 });

    const fromFirst = await request(app).get(`/aks/v1/link-candidates/${first.stackId}`);
    const fromSecond = await request(app).get(`/aks/v1/link-candidates/${second.stackId}`);

    expect(fromFirst.status).toBe(200);
    expect(slugsOf(fromFirst.body)).toEqual(["Ada Lovelace", "Analytical Engine"]);
    expect(slugsOf(fromSecond.body)).toEqual(["Charles Babbage", "Difference Engine"]);
    expectOwnEntities(fromFirst.body, first.ids, second.ids);
    expectOwnEntities(fromSecond.body, second.ids, first.ids);
  });
});

// Split from the block above so neither callback crosses the 39-line ceiling this repo enforces on
// every function, tests included (`scripts/lint-ratchet.ts`). The split is on the effect axis: what
// the read ANSWERS from a pair, then what it leaves stored.
describe.skipIf(probe.skipReason !== false)("Link-candidate edges and stored rows over a live schema", () => {
  it("suppresses the pair its own Stack's edge joins, and answers the other Stack in full", async () => {
    const linked = await seedStack({ slug: "rc-live-linked", names: ["Billing Service", "Ledger"], chunkIndex: 0 });
    const free = await seedStack({ slug: "rc-live-free", names: ["Billing Service", "Ledger"], chunkIndex: 0 });
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${linked.stackId}, ${idOf(linked.ids, "Billing Service")}, ${idOf(linked.ids, "Ledger")}, 'links')`;

    const suppressed = await request(app).get(`/aks/v1/link-candidates/${linked.stackId}`);
    const answered = await request(app).get(`/aks/v1/link-candidates/${free.stackId}`);

    // The edge joins the ONLY pair the linked Stack mentions, so it proposes nothing at all.
    expect(suppressed.body).toEqual([]);
    expect(slugsOf(answered.body)).toEqual(["Billing Service", "Ledger"]);
  });

  it("ignores a relationship row another Stack holds over this Stack's own entities", async () => {
    const host = await seedStack({ slug: "rc-live-foreign-host", names: ["Payment Service", "Invoice"], chunkIndex: 0 });
    const holder = await seedStack({ slug: "rc-live-foreign-holder", names: ["Payment Service", "Invoice"], chunkIndex: 1 });
    // The endpoints are the HOST's entities while the row belongs to the OTHER Stack: the same pair
    // an unscoped edge read would answer with, and the one case the `stack_id` filter exists for.
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${holder.stackId}, ${idOf(host.ids, "Payment Service")}, ${idOf(host.ids, "Invoice")}, 'mirrors')`;

    const fromHost = await request(app).get(`/aks/v1/link-candidates/${host.stackId}`);
    const fromHolder = await request(app).get(`/aks/v1/link-candidates/${holder.stackId}`);

    expect(slugsOf(fromHost.body)).toEqual(["Invoice", "Payment Service"]);
    expect(slugsOf(fromHolder.body)).toEqual(["Invoice", "Payment Service"]);
  });

  it("leaves the four tables exactly as it found them", async () => {
    const seeded = await seedStack({ slug: "rc-live-counts", names: ["Billing Service", "Ledger"], chunkIndex: 0 });
    const before = await countsOf(seeded.stackId);

    const response = await request(app).get(`/aks/v1/link-candidates/${seeded.stackId}`);

    expect(response.status).toBe(200);
    expect(slugsOf(response.body)).toHaveLength(2);
    expect(await countsOf(seeded.stackId)).toEqual(before);
    // Not vacuous: every table the read touches held the fixture's rows before the request.
    expect(before).toEqual({ kg_evidence: 2, ontology_entities: 2, ontology_relationships: 0, entity_pages: 2 });
  });
});

describe.skipIf(probe.skipReason !== false)("GET /aks/v1/link-candidates boundary over a live schema", () => {
  it("answers 404 in the API's own words when the path names no Stack", async () => {
    const response = await request(app).get("/aks/v1/link-candidates");

    expect(response.status).toBe(404);
    expect(response.text).toBe('{"detail":"Not Found"}');
  });

  it("refuses `null` as a Stack id with the API's own 422 and its uuid_parsing body", async () => {
    const response = await request(app).get("/aks/v1/link-candidates/null");

    expect(response.status).toBe(422);
    expect(response.body).toEqual({
      detail: [
        {
          type: "uuid_parsing",
          loc: ["path", "stackId"],
          msg: "Input should be a valid UUID, invalid character: found `n` at 0",
          input: "null",
          ctx: { error: "invalid character: found `n` at 0" },
        },
      ],
    });
  });
});
