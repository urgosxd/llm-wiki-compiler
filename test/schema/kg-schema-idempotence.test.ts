/**
 * @file test/schema/kg-schema-idempotence.test.ts
 * @description A second apply of the registered schema files must be a NO-OP over a database
 * that already holds a force-differing pair of edges.
 *
 * ## The defect this file pins
 *
 * `packages/llmwiki-kg/db/schema.sql` fills `identity_key` twice in a collision backfill whose
 * window was `(stack_id, from_entity_id, to_entity_id, identity_key)` — the four columns the edge
 * identity constraint used to carry. A legitimate opposite-polarity pair (`requires X` and `does
 * not require X`) shares `identity_key` by design, because the key is predicate-only, so the
 * second row landed at `position = 2` and was UPDATEd. The guard trigger `kg_identity_key_is_fixed`
 * refuses every change of a live key, so the re-apply aborted instead of doing nothing.
 *
 * ## Why the database comes from the suite fixture
 *
 * `createSuiteDatabase` mints a per-run `llmwiki_suite_*` database and applies the file list
 * `scripts/apply-schemas.sh` registers — the same list an operator's `up` runs — so the second
 * apply here is the same replay, against a database that already holds the pair. The database is
 * dropped by this suite and by nothing else.
 */
import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";

import { applySchema, createSuiteDatabase, withClient } from "../fixtures/per-run-database.js";

/** One stored edge identity, in the order the backfill ranks rows in. */
interface KeyRow {
  readonly id: string;
  readonly identity_key: string;
}

/** The two forces this suite states for one triple; modality is held constant. */
type Polarity = "positive" | "negative";

/**
 * Run `work` against a database of its own, dropped whatever happens.
 *
 * @param label - Suffix that makes the database name readable in a failure.
 * @param work - The case, given a connection to that database.
 */
async function withFreshDatabase(label: string, work: (client: Sql) => Promise<void>): Promise<void> {
  const database = await createSuiteDatabase(`identity-idempotence-${label}`);
  try {
    await withClient(database.url, work);
  } finally {
    await database.drop();
  }
}

/** Insert one stack and return its id. */
async function newStack(client: Sql, slug: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stacks (name, domain) values (${slug}, ${slug}) returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("stack insert returned no row");
  return id;
}

/** Insert two entities in `stackId`, returning their ids in insertion order. */
async function twoEntities(
  client: Sql,
  stackId: string,
  names: readonly [string, string],
): Promise<readonly [string, string]> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type) values
      (${stackId}, ${names[0]}, 'SYSTEM'), (${stackId}, ${names[1]}, 'SYSTEM')
    returning id`;
  const ids = rows.map((row) => row.id);
  if (ids[0] === undefined || ids[1] === undefined) throw new Error("entity insert lost a row");
  return [ids[0], ids[1]];
}

/** One edge to insert; `predicate` is stated only when it must differ from `type`. */
interface EdgeSpec {
  readonly from: string;
  readonly to: string;
  readonly polarity: Polarity;
  readonly modality?: string;
  readonly type?: string;
  readonly predicate?: string;
}

/**
 * Insert one edge naming no `identity_key`, so the BEFORE INSERT trigger derives it.
 *
 * @param client - Connection to the database under test.
 * @param stackId - Owning stack.
 * @param edge - Endpoints, force, and the optional `type`/`predicate` split.
 */
async function insertEdge(client: Sql, stackId: string, edge: EdgeSpec): Promise<void> {
  await client`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, predicate, polarity, modality)
    values (${stackId}, ${edge.from}, ${edge.to}, ${edge.type ?? "requires"},
      ${edge.predicate ?? null}, ${edge.polarity}, ${edge.modality ?? "required"})`;
}

/**
 * Replay the registered schema files and report every statement that failed.
 *
 * `applySchema` does NOT throw on a failed statement: it retries the file statement by statement
 * and reports each failure through `console.warn`, so a suite that only awaits it would pass over
 * an aborted replay. The warnings ARE the failure channel, and a clean replay emits none.
 *
 * @param client - Connection to the database being replayed over.
 * @returns One message per failed statement; empty when the replay was a no-op.
 */
async function replayFailures(client: Sql): Promise<string[]> {
  const messages: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    messages.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    await applySchema(client);
  } finally {
    spy.mockRestore();
  }
  return messages;
}

/** Every edge identity of `stackId`, in the deterministic order the backfill ranks them. */
async function keysById(client: Sql, stackId: string): Promise<KeyRow[]> {
  return client<KeyRow[]>`
    select id, identity_key from ontology_relationships
    where stack_id = ${stackId} order by created_at, id`;
}

/** Is `name` a constraint the database currently carries? */
async function hasConstraint(client: Sql, name: string): Promise<boolean> {
  const rows = await client<{ count: number }[]>`
    select count(*)::int as count from pg_constraint where conname = ${name}`;
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Drop what a pre-constraint, pre-guard database did not have.
 *
 * The repair path is the FIRST apply of `schema.sql`, which installs the force-aware uniqueness
 * rules and the guard at the end of the same file: a database that predates the constraint also
 * predates the guard, so both are removed to simulate it.
 */
async function dropCollisionGuards(client: Sql): Promise<void> {
  await client`alter table ontology_relationships drop constraint if exists unique_edge_identity_per_stack`;
  await client`drop trigger if exists identity_key_is_fixed on ontology_relationships`;
}

/**
 * The guard still refuses a real key change, and the refused row keeps its value.
 *
 * @param client - Connection to the database under test.
 * @param id - The row whose key the update tries to move.
 */
async function expectGuarded(client: Sql, id: string): Promise<void> {
  await expect(
    client`update ontology_relationships set identity_key = 'other' where id = ${id}`,
  ).rejects.toThrow("refusing to change identity_key");
  const rows = await client<KeyRow[]>`
    select id, identity_key from ontology_relationships where id = ${id}`;
  expect(rows[0]?.identity_key).not.toBe("other");
}

/** The force fields of one edge, as the differing axis of a pair names them. */
type Force = Pick<EdgeSpec, "polarity" | "modality">;

/**
 * Assert the whole no-op contract for one force-differing pair.
 *
 * Both edges share a triple and a predicate, so they share `identity_key` by design and only their
 * force differs. A re-apply must leave both keys byte-identical, and the guard must still refuse a
 * real key change.
 *
 * @param label - Suffix for the database and stack names, so a failure names its axis.
 * @param forces - The two forces, inserted between the same endpoints in this order.
 */
async function expectForceDifferingPairIntact(
  label: string,
  [firstForce, secondForce]: readonly [Force, Force],
): Promise<void> {
  await withFreshDatabase(label, async (client) => {
    const stackId = await newStack(client, `idempotence-${label}`);
    const [from, to] = await twoEntities(client, stackId, ["Approver", "Identifier"]);
    await insertEdge(client, stackId, { from, to, ...firstForce });
    await insertEdge(client, stackId, { from, to, ...secondForce });

    const before = await keysById(client, stackId);
    expect(before.map((row) => row.identity_key)).toEqual(["requires", "requires"]);

    expect(await replayFailures(client)).toEqual([]);
    expect(await keysById(client, stackId)).toEqual(before);

    const first = before[0];
    if (first === undefined) throw new Error("the pair lost both rows");
    await expectGuarded(client, first.id);
  });
}

describe("re-applying the schema over a force-differing pair", () => {
  it("leaves both identity keys byte-identical and keeps the guard", async () => {
    await expectForceDifferingPairIntact("pair", [
      { polarity: "positive" },
      { polarity: "negative" },
    ]);
  });
});

describe("re-applying the schema over a genuine identity collision", () => {
  it("suffixes exactly one key once and is stable on a third apply", async () => {
    await withFreshDatabase("collision", async (client) => {
      await dropCollisionGuards(client);
      const stackId = await newStack(client, "collision-dup");
      const [from, to] = await twoEntities(client, stackId, ["Approver", "Identifier"]);
      await insertEdge(client, stackId, { from, to, polarity: "positive", type: "requires" });
      await insertEdge(client, stackId, {
        from,
        to,
        polarity: "positive",
        type: "REQUIERE",
        predicate: "requires",
      });
      expect((await keysById(client, stackId)).map((row) => row.identity_key)).toEqual([
        "requires",
        "requires",
      ]);

      expect(await replayFailures(client)).toEqual([]);
      expect(await hasConstraint(client, "unique_edge_identity_per_stack")).toBe(true);
      const repaired = await keysById(client, stackId);
      const kept = repaired.filter((row) => row.identity_key === "requires");
      const suffixed = repaired.filter((row) => row.identity_key !== "requires");
      expect(kept).toHaveLength(1);
      expect(suffixed.map((row) => row.identity_key)).toEqual([`requires#${suffixed[0]?.id}`]);

      expect(await replayFailures(client)).toEqual([]);
      expect(await keysById(client, stackId)).toEqual(repaired);
    });
  });
});

describe("re-applying the schema over a modality-differing pair", () => {
  it("leaves both identity keys byte-identical and keeps the guard", async () => {
    await expectForceDifferingPairIntact("modality", [
      { polarity: "positive", modality: "asserted" },
      { polarity: "positive", modality: "possible" },
    ]);
  });
});
