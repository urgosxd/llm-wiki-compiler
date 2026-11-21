/**
 * @file packages/llmwiki-kg/ts/src/core/health/class-composition.test.ts
 * @description A4, class composition: how many rows the ontology ACCEPTED and how many it
 * REJECTED — counted separately for entities and for relationships, each beside its own
 * denominator, with every rejected row named by identity.
 *
 * ## Why this axis exists at all
 *
 * Nothing in production counts composition. Six readers filter by `ontology_verdict` and
 * none of them reports the split, and the only digest of the graph that ever existed is a
 * test instrument whose key is `(name, type)` / `(from, type, to)` — identity only, so a
 * graph where every row flipped to `rejected` hashes exactly as before. This report is
 * therefore the ONLY observability of class composition that exists, and the counts here
 * are the reason it can be stated at all.
 *
 * ## Why the split is exact rather than sampled
 *
 * `population` counts EVERY row of the table in the Stack and `count` counts the rejected
 * ones, so the accepted figure is the exact complement — not an estimate. That arithmetic
 * is only honest because the schema closes the verdict domain to two values and forces the
 * reason present exactly when the verdict is `rejected`:
 * `check ((ontology_verdict = 'rejected') = (ontology_rejection_reason is not null));` at
 * `db/schema.sql:488-489` (entities) and `:516-517` (relationships). One case below asserts
 * that the database really REFUSES a rejected row with a null reason, so this axis rests on
 * an enforced invariant instead of a documented one.
 *
 * ## The two halves of S11
 *
 * S11 requires each axis bisected. Here both halves share ONE denominator on purpose — the
 * accepted-only fixture and the mixture hold the same number of rows per table — so the
 * cases differ in the numerator alone and a change that altered the denominator could not
 * hide behind a passing count. The mixture half names its rejected rows by identity (S4):
 * a count with nothing behind it is a number the reader cannot act on.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl, newStack, twoEntities } from "../../schema-open-classification-harness.js";
import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  CLASS_COMPOSITION_AXIS,
  measureClassComposition,
  type CompositionSplit,
} from "./class-composition.js";

/** How many rows of each class a fixture should hold. */
interface Composition {
  readonly entities: CompositionSplit;
  readonly relationships: CompositionSplit;
}

/** One fixture Stack with exactly the requested composition, and the ids it created. */
interface CompositionFixture {
  readonly stackId: string;
  readonly rejectedEntityIds: readonly string[];
  readonly rejectedRelationshipIds: readonly string[];
}

/** Spelled counts, so a named item reads as a sentence instead of as a number. */
const COUNT_WORDS = ["One", "Two", "Three", "Four", "Five"] as const;

/** Relationship predicates, one per edge, so `unique_edge_per_stack` admits them all. */
const EDGE_TYPE_PREFIX = "edge";
const REJECTED_EDGE_TYPE = "rejected-edge";

/** The reason a rejected entity carries; one of the four the CHECK admits. */
const ENTITY_REASON = "UNKNOWN_ENTITY_TYPE";
/** The reason a rejected relationship carries, from the same closed domain. */
const RELATIONSHIP_REASON = "UNKNOWN_RELATIONSHIP_TYPE";

/**
 * `count` names built from `prefix`, so a failure message can say which row it meant.
 *
 * @param prefix - What the rows are, `Accepted` or `Rejected`.
 * @param count - How many names to produce.
 * @returns The names, in a stable order.
 */
function namesFor(prefix: string, count: number): readonly string[] {
  return COUNT_WORDS.slice(0, count).map((word) => `${prefix} ${word}`);
}

/**
 * Insert `count` entities carrying `verdict`, returning their ids in insertion order.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the rows belong to.
 * @param prefix - What to name the rows.
 * @param count - How many to insert.
 * @param verdict - `accepted`, or `rejected` with its reason.
 * @returns The ids the database minted.
 */
async function entityRows(
  client: Sql,
  stackId: string,
  prefix: string,
  count: number,
  verdict: "accepted" | "rejected",
): Promise<readonly string[]> {
  const ids: string[] = [];
  for (const name of namesFor(prefix, count)) {
    const rows =
      verdict === "accepted"
        ? await client<{ id: string }[]>`
            insert into ontology_entities (stack_id, name, type)
            values (${stackId}, ${name}, 'SYSTEM') returning id`
        : await client<{ id: string }[]>`
            insert into ontology_entities
              (stack_id, name, type, ontology_verdict, ontology_rejection_reason)
            values (${stackId}, ${name}, 'SYSTEM', 'rejected', ${ENTITY_REASON}) returning id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`entity insert lost the row named ${name}`);
    ids.push(id);
  }
  return ids;
}

/**
 * Create a Stack holding exactly `composition`'s rows.
 *
 * Both halves of the bisection use the SAME totals, so the fixtures differ in the numerator
 * alone and a change to the denominator cannot hide behind a passing count.
 *
 * @param slug - Name of the Stack, visible in a failure message.
 * @param composition - How many accepted and rejected rows each table should hold.
 * @returns The Stack id and the ids of the rows that were rejected.
 */
async function fixture(slug: string, composition: Composition): Promise<CompositionFixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const accepted = await entityRows(
      client,
      stackId,
      "Accepted",
      composition.entities.accepted,
      "accepted",
    );
    const rejected = await entityRows(
      client,
      stackId,
      "Rejected",
      composition.entities.rejected,
      "rejected",
    );
    await edgeRows(client, stackId, accepted, composition.relationships);
    return {
      stackId,
      rejectedEntityIds: rejected,
      rejectedRelationshipIds:
        composition.relationships.rejected === 0 ? [] : await rejectedEdgeIds(client, stackId),
    };
  });
}

/**
 * Hang `counts` edges over the first two accepted entities of the Stack.
 *
 * The endpoints are always accepted entities, so the relationship fixture never rests on a
 * rejected row resolving to anything — that is A3's subject, not A4's.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the edges belong to.
 * @param accepted - Ids of the accepted entities, at least two.
 * @param counts - How many accepted and rejected edges to create.
 */
async function edgeRows(
  client: Sql,
  stackId: string,
  accepted: readonly string[],
  counts: CompositionSplit,
): Promise<void> {
  const [fromEntityId, toEntityId] = accepted;
  if (fromEntityId === undefined || toEntityId === undefined) {
    throw new Error("a fixture needs at least two accepted entities to hang edges on");
  }
  for (let index = 0; index < counts.accepted; index += 1) {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${fromEntityId}, ${toEntityId}, ${`${EDGE_TYPE_PREFIX}-${String(index)}`})`;
  }
  if (counts.rejected > 0) {
    await client`
      insert into ontology_relationships
        (stack_id, from_entity_id, to_entity_id, type, ontology_verdict, ontology_rejection_reason)
      values (${stackId}, ${fromEntityId}, ${toEntityId}, ${REJECTED_EDGE_TYPE},
        'rejected', ${RELATIONSHIP_REASON})`;
  }
}

/**
 * The ids of the rejected edges in `stackId`, read from the table the axis reads.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack holding the edges.
 * @returns One id per rejected edge.
 */
async function rejectedEdgeIds(client: Sql, stackId: string): Promise<readonly string[]> {
  const rows = await client<{ id: string }[]>`
    select id from ontology_relationships
    where stack_id = ${stackId} and ontology_verdict = 'rejected'`;
  return rows.map((row) => row.id);
}

/** The two records A4 contributes, run the way the route will: one connection, one handle. */
async function measure(stackId: string): Promise<readonly [CompositionSplitRecord, CompositionSplitRecord]> {
  return await withClient(freshDatabaseUrl(), async (client) =>
    measureClassComposition(createDatabase(client), stackId),
  );
}

/**
 * The two records, destructured as the tables they describe.
 *
 * Declared here rather than imported as the module's return type so a change in ORDER is a
 * failure in this file instead of an assignment that silently still compiles.
 */
interface CompositionSplitRecord {
  readonly axis: string;
  readonly state: string;
  readonly count: number;
  readonly population: number;
  readonly populationLabel?: string;
  readonly items: readonly { readonly id: string; readonly detail: string }[];
}

/**
 * Attempt both unreasoned rejections the CHECKs forbid, and require each to be refused.
 *
 * Both tables carry the same equivalence, so both are attempted: an axis that reported a
 * null reason as evidence would be resting on whichever of the two constraints a migration
 * forgot.
 *
 * @param client - Connection to the fixture database.
 * @param stackId - The Stack the attempted rows name.
 */
async function requireRefusalOfUnreasonedRejections(client: Sql, stackId: string): Promise<void> {
  await expect(
    client`
      insert into ontology_entities (stack_id, name, type, ontology_verdict)
      values (${stackId}, 'Rejected Without Reason', 'SYSTEM', 'rejected')`,
  ).rejects.toThrow(/violates check constraint/);
  await expect(
    client`
      insert into ontology_relationships
        (stack_id, from_entity_id, to_entity_id, type, ontology_verdict)
      select ${stackId}, from_entity_id, to_entity_id, 'rejected-without-reason', 'rejected'
      from ontology_relationships where stack_id = ${stackId} limit 1`,
  ).rejects.toThrow(/violates check constraint/);
}

/** The accepted-only fixture: five accepted entities and three accepted edges, none rejected. */
const ACCEPTED_ONLY: Composition = {
  entities: { accepted: 5, rejected: 0 },
  relationships: { accepted: 3, rejected: 0 },
};

/** The mixture: the SAME totals, with two rejected entities and one rejected edge. */
const MIXTURE: Composition = {
  entities: { accepted: 3, rejected: 2 },
  relationships: { accepted: 2, rejected: 1 },
};

describe("A4 — a graph the ontology accepted entirely reports silence, with its population", () => {
  it("reports 0 rejected over both tables, and names nothing", async () => {
    const { stackId } = await fixture("a4-accepted", ACCEPTED_ONLY);

    const [entities, relationships] = await measure(stackId);

    expect(entities.axis).toBe(`${CLASS_COMPOSITION_AXIS}/entities`);
    expect(entities.state).toBe("measured");
    expect(entities.count).toBe(0);
    expect(entities.population).toBe(5);
    expect(entities.items).toEqual([]);

    expect(relationships.axis).toBe(`${CLASS_COMPOSITION_AXIS}/relationships`);
    expect(relationships.state).toBe("measured");
    expect(relationships.count).toBe(0);
    expect(relationships.population).toBe(3);
    expect(relationships.items).toEqual([]);
  });

  it("states the whole split in words, both classes and the constraint that makes it exact", async () => {
    const { stackId } = await fixture("a4-accepted-label", ACCEPTED_ONLY);

    const [entities, relationships] = await measure(stackId);

    expect(entities.populationLabel).toBe(
      "5 ontology entity rows in this Stack: 5 accepted and 0 rejected. The verdict domain is " +
        "closed to those two values, and the reason is present exactly when the verdict is " +
        "rejected (check at db/schema.sql:488-489), so the split is exact rather than sampled.",
    );
    expect(relationships.populationLabel).toBe(
      "3 ontology relationship rows in this Stack: 3 accepted and 0 rejected. The verdict domain " +
        "is closed to those two values, and the reason is present exactly when the verdict is " +
        "rejected (check at db/schema.sql:516-517), so the split is exact rather than sampled.",
    );
  });
});

describe("A4 — a known mixture reports the split and names every rejected row", () => {
  it("keeps the denominator and moves only the numerator", async () => {
    const acceptedOnly = await fixture("a4-denominator", ACCEPTED_ONLY);
    const mixture = await fixture("a4-mixture", MIXTURE);

    const [acceptedEntities, acceptedRelationships] = await measure(acceptedOnly.stackId);
    const [entitySplit, relationshipSplit] = await measure(mixture.stackId);

    // Same population in both cases, so the two numerators are comparable.
    expect(entitySplit.population).toBe(acceptedEntities.population);
    expect(relationshipSplit.population).toBe(acceptedRelationships.population);
    expect(entitySplit.population).toBe(5);
    expect(relationshipSplit.population).toBe(3);
    expect(entitySplit.count).toBe(2);
    expect(relationshipSplit.count).toBe(1);
  });

  it("names each rejected entity and edge by identity", async () => {
    const { stackId, rejectedEntityIds, rejectedRelationshipIds } = await fixture(
      "a4-named",
      MIXTURE,
    );

    const [entities, relationships] = await measure(stackId);

    expect(entities.items.map((item) => item.id).sort()).toEqual(
      rejectedEntityIds.map((id) => `ontology_entities:${id}`).sort(),
    );
    expect(entities.items.map((item) => item.detail)).toEqual([
      `entity "Rejected One" rejected: ${ENTITY_REASON}`,
      `entity "Rejected Two" rejected: ${ENTITY_REASON}`,
    ]);

    expect(relationships.items.map((item) => item.id)).toEqual(
      rejectedRelationshipIds.map((id) => `ontology_relationships:${id}`),
    );
    expect(relationships.items.map((item) => item.detail)).toEqual([
      `relationship "${REJECTED_EDGE_TYPE}" rejected: ${RELATIONSHIP_REASON}`,
    ]);
  });

});

describe("A4 — the mixture states both figures beside the same denominator", () => {
  it("names the accepted and rejected counts of each table in words", async () => {
    const { stackId } = await fixture("a4-mixture-label", MIXTURE);

    const [entities, relationships] = await measure(stackId);

    expect(entities.populationLabel).toContain("5 ontology entity rows");
    expect(entities.populationLabel).toContain("3 accepted and 2 rejected");
    expect(relationships.populationLabel).toContain("3 ontology relationship rows");
    expect(relationships.populationLabel).toContain("2 accepted and 1 rejected");
  });
});

describe("A4 — the invariant the split rests on is enforced by the database", () => {
  it("refuses a rejected row with no reason, on both tables, leaving the counts unmoved", async () => {
    const { stackId } = await fixture("a4-check", MIXTURE);
    const before = await measure(stackId);

    await withClient(freshDatabaseUrl(), async (client) =>
      requireRefusalOfUnreasonedRejections(client, stackId),
    );

    // A constraint that throws after a partial write would still have moved the counts, so
    // the report is compared whole rather than only by its total.
    expect(await measure(stackId)).toEqual(before);
  });
});
