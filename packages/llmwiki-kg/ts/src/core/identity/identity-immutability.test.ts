/**
 * @file packages/llmwiki-kg/ts/src/core/identity/identity-immutability.test.ts
 * @description The identity is fixed at DECLARATION: renaming a row moves its label, never its
 * identity, and a write that tries to move the identity is refused instead of forking the subject's
 * event stream.
 *
 * ## WHY THIS FILE EXISTS (S4, S10)
 *
 * `identity_key` was derived by a BEFORE INSERT OR UPDATE trigger from a MUTABLE column:
 * `kg_entity_identity_key()` writes `lower(btrim(new.name))` whenever the key is null or blank, and
 * the trigger fired on `update of name, identity_key`. Identity was therefore a function of the
 * current spelling, and one ordinary-looking statement forked a subject:
 *
 * ```sql
 * update ontology_entities set name = 'Billing Service (v2)', identity_key = null where id = ...;
 * ```
 *
 * The trigger sees no key, derives one from the NEW name, and the row keeps its `id` while changing
 * what it IS. Because the event log's stream key is the identity, the subject's history would be cut
 * in two at that write — the second half filed under a stream nobody had ever appended to. Nothing
 * in the graph looked wrong: the row still had one name, one type, one confidence.
 *
 * The feature that makes `graph_events` the source of truth cannot emit its first event over an
 * identity that moves, so the ordering is fixed by S10 and proven here, before any event exists:
 *
 * 1. a name-only rename keeps the row's `id` AND its `identity_key`;
 * 2. the node's stream key (`nodeStreamKey`, from `@repo/foundation/graph-events`) is byte-identical
 *    before and after that rename — the "does not fork the stream" claim, pinned directly because
 *    no event is emitted yet;
 * 3. the key-clearing rename is REFUSED, by a message that says identity is fixed at declaration, so
 *    a writer that believes it renamed an identity is told it cannot;
 * 4. the same refusal covers `ontology_relationships`, and covers a move to another NON-NULL key —
 *    which is the case that pins the GUARD rather than `not null`, since with the guard dropped the
 *    null-clearing statements still fail on the null constraint and a forged key is admitted;
 * 5. an update that rewrites the SAME key still succeeds, on both tables, because several existing
 *    writers set the whole row and a guard that refused those would be a guard every writer has to
 *    work around.
 *
 * ## How they are observed
 *
 * Through the PUBLIC write path: a fixture Stack, a document registered by `registerDocumentRow`,
 * one entity pass and one relationship pass. Every assertion then reads the stored row back (no
 * internal storage is reached) or catches the database's own refusal. The suite provisions its own
 * database and replays `scripts/apply-schemas.sh`, so the DDL under test is the file that ships, on a
 * database built from nothing.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { nodeStreamKey } from "@repo/foundation/graph-events";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { FixtureStacks } from "../../routes/fixture-tenant.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../document-consolidation.js";
import type {
  ConsolidationEntity,
  ConsolidationRelationship,
} from "../document-consolidation.js";

/** This process's database, and the gate for the block below. */
const probe = await suiteDatabase("The identity-immutability pins need a Postgres database.");

/** The fixture Stacks this file created, dropped in one place. */
const stacks = new FixtureStacks();

afterAll(async () => {
  if (probe.skipReason === false) {
    await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
  }
});

/** The two names this file seeds: a subject, and the object its edge points at. */
const SUBJECT = "Billing Service";
const OBJECT = "Ledger";

/** The spelling a rename moves the subject to. Folding it would derive a DIFFERENT identity. */
const RENAMED = "Billing Service (v2)";

/** The verb the seeded edge asserts, and the one a re-stating UPDATE would move it to. */
const PREDICATE = "requires";
const RESTATED = "requires at least";

/** A non-null identity key nobody declared: what a writer that thinks it RENAMED an identity writes. */
const FORGED = "forged key";

/**
 * One stored row's identity: the id the database owns, the label, and the key that IS the row.
 *
 * A type alias rather than an interface because the row reader binds it as `execute`'s row type,
 * which an interface does not satisfy: only an object type gets the implicit index signature.
 */
type StoredIdentity = {
  readonly id: string;
  readonly name: string;
  readonly identity_key: string;
};

/** Runs `work` inside one transaction on this process's database. */
function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) => createDatabase(client).transaction(work));
}

/** The one row a single-row `select` returned, or a failure naming the query. */
function only<Row>(rows: readonly Row[], query: string): Row {
  const row = rows[0];
  if (row === undefined) throw new Error(`${query} returned no row`);
  return row;
}

/** A Stack with one node and one edge, both written through the shipped write path. */
interface SeededGraph {
  readonly stackId: string;
  readonly node: StoredIdentity;
  readonly edge: StoredIdentity;
}

/** One extracted node, as the written path's own input type. */
function nodeOf(name: string, type: string): ConsolidationEntity {
  return { name, type, description: "", confidence: 0.7, sourceChunkIndices: [] };
}

/** The single extracted edge this file writes: `SUBJECT --PREDICATE--> OBJECT`. */
function edgeOf(): ConsolidationRelationship {
  return {
    fromEntityName: SUBJECT,
    toEntityName: OBJECT,
    type: "depends_on",
    predicate: PREDICATE,
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
  };
}

/** Seeds a Stack with one node (`SUBJECT`) and one edge (`SUBJECT --PREDICATE--> OBJECT`). */
async function seedGraph(): Promise<SeededGraph> {
  const stackId = randomUUID();
  const domain = `identity-immutability-${stackId.slice(0, 8)}`;
  const seeded = await inTransaction(async (tx) => {
    await tx.execute(sql`
      insert into stacks (id, name, domain) values (${stackId}, ${domain}, ${domain})
    `);
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: `identity-immutability/${stackId}.md`,
      body: `${SUBJECT} ${PREDICATE} ${OBJECT}.`,
      title: "identity-immutability.md",
    });
    const names = await consolidateEntityRows(tx, stackId, documentId, [
      nodeOf(SUBJECT, "service"),
      nodeOf(OBJECT, "concept"),
    ]);
    await consolidateRelationshipRowsDetailed(tx, stackId, [edgeOf()], names);
    return {
      node: await readSeededNode(tx, stackId),
      edge: await readSeededEdge(tx, stackId),
    };
  });
  stacks.add(stackId);
  return { stackId, ...seeded };
}

/** The Stack's stored node `SUBJECT`, as the identity columns the guard governs. */
async function readSeededNode(tx: Database, stackId: string): Promise<StoredIdentity> {
  const rows = await tx.execute<StoredIdentity>(sql`
    select id, name, identity_key from ontology_entities
    where stack_id = ${stackId} and name = ${SUBJECT}
  `);
  return only(rows, "select ontology_entities");
}

/** The Stack's stored edge, as the identity columns the guard governs (`predicate` is its name). */
async function readSeededEdge(tx: Database, stackId: string): Promise<StoredIdentity> {
  const rows = await tx.execute<StoredIdentity>(sql`
    select id, predicate as name, identity_key from ontology_relationships
    where stack_id = ${stackId} and predicate = ${PREDICATE}
  `);
  return only(rows, "select ontology_relationships");
}

/** Re-reads the seeded node by ID, so a renamed label is still the row that is read. */
function nodeNow(id: string): Promise<StoredIdentity> {
  return inTransaction(async (tx) => {
    const rows = await tx.execute<StoredIdentity>(sql`
      select id, name, identity_key from ontology_entities where id = ${id}
    `);
    return only(rows, "select ontology_entities");
  });
}

/** Re-reads the seeded edge by ID, for the same reason. */
function edgeNow(id: string): Promise<StoredIdentity> {
  return inTransaction(async (tx) => {
    const rows = await tx.execute<StoredIdentity>(sql`
      select id, predicate as name, identity_key from ontology_relationships where id = ${id}
    `);
    return only(rows, "select ontology_relationships");
  });
}

/**
 * What refusing looks like: the DATABASE's own sentence, or `undefined` when the write was admitted.
 *
 * The driver wraps a failed statement in its own error (`Failed query: ...`), so the server's message
 * is one `cause` down. Reading to the end of that chain keeps the assertion about the rule the DDL
 * states rather than about how the driver chose to report it. Returned rather than asserted so the
 * caller can ALSO read the row back, and so a run against a schema that admits the write reports the
 * identity it derived instead of only the absence of a refusal.
 */
async function refusalOf(attempt: Promise<unknown>): Promise<string | undefined> {
  const failure = await attempt.then(
    () => undefined,
    (error: unknown) => error,
  );
  let sentence: string | undefined;
  let current: unknown = failure;
  while (current instanceof Error) {
    sentence = current.message;
    current = (current as { readonly cause?: unknown }).cause;
  }
  return sentence;
}

/** Renames the node, the way an ingest write replaces a spelling: the label moves, nothing else. */
function renameNode(graph: SeededGraph): Promise<unknown> {
  return inTransaction((tx) =>
    tx.execute(sql`
      update ontology_entities set name = ${RENAMED} where id = ${graph.node.id}
    `),
  );
}

/** The fork this file exists to forbid: one statement that moves the label AND clears the key. */
function renameNodeAndClearKey(graph: SeededGraph): Promise<unknown> {
  return inTransaction((tx) =>
    tx.execute(sql`
      update ontology_entities
      set name = ${RENAMED}, identity_key = null
      where id = ${graph.node.id}
    `),
  );
}

/** The edge half of the same fork: restate the predicate and clear the key in one UPDATE. */
function restateEdgeAndClearKey(graph: SeededGraph): Promise<unknown> {
  return inTransaction((tx) =>
    tx.execute(sql`
      update ontology_relationships
      set predicate = ${RESTATED}, identity_key = null
      where id = ${graph.edge.id}
    `),
  );
}

/**
 * The same fork with a key that is NOT null: `FORGED` is a real, non-blank key nobody declared.
 *
 * This is the statement that separates the guard from `not null`. With the key cleared, a missing
 * guard is masked by the constraint (the write then fails on `null value in column "identity_key"`
 * instead), so a case built only on the null form cannot tell a working guard from a dropped one.
 * A forged key is admissible to every constraint the table has — and refused by the rule.
 */
function forgeNodeKey(graph: SeededGraph): Promise<unknown> {
  return inTransaction((tx) =>
    tx.execute(sql`
      update ontology_entities set identity_key = ${FORGED} where id = ${graph.node.id}
    `),
  );
}

/** The edge half of the forged-key move, for the same reason. */
function forgeEdgeKey(graph: SeededGraph): Promise<unknown> {
  return inTransaction((tx) =>
    tx.execute(sql`
      update ontology_relationships set identity_key = ${FORGED} where id = ${graph.edge.id}
    `),
  );
}

/**
 * Asserts that `attempt` was refused by the rule AND that the row it targeted did not move.
 *
 * One helper for every refusal case, because the two facts it checks are the two halves of the same
 * rule: a refusal that still wrote, or a write that published a rule's sentence, is not what the DDL
 * claims. The row is read whatever the statement did, so a schema that ADMITS the write reports the
 * identity it published instead of only the absence of a refusal.
 */
async function expectRefused(
  attempt: Promise<unknown>,
  readRow: () => Promise<StoredIdentity>,
  before: StoredIdentity,
): Promise<void> {
  // The row is read AFTER the statement is settled, and it is read through a THUNK for exactly that
  // reason: an eagerly started read races the write it is meant to observe, and a schema that admitted
  // the write would then still report the old row — a green assertion about a corruption.
  const refusal = await refusalOf(attempt);
  expect({ refusal, row: await readRow() }).toEqual({
    refusal: expect.stringMatching(/identity is fixed at declaration/),
    row: before,
  });
}

/** The one gate every block below shares: no database means no execution, and no silent skip. */
const skip = probe.skipReason !== false;

describe.skipIf(skip)("a rename moves the label, never the identity (S4)", () => {
  it("keeps the row id and the identity key when only the name changes", async () => {
    const graph = await seedGraph();
    expect(graph.node.identity_key).toBe("billing service");

    await renameNode(graph);

    // The label moved and the identity did not: one row, one id, one key.
    expect(await nodeNow(graph.node.id)).toEqual({
      id: graph.node.id,
      name: RENAMED,
      identity_key: graph.node.identity_key,
    });
  });

  it("keeps the node's stream key byte-identical across a rename, instead of forking it", async () => {
    const graph = await seedGraph();
    const before = nodeStreamKey(graph.node.identity_key);

    await renameNode(graph);

    const after = nodeStreamKey((await nodeNow(graph.node.id)).identity_key);
    // The history that will be appended from here on lands in the SAME stream.
    expect(after).toBe(before);
    // And it is genuinely a different stream from the one this rename would have opened, so the
    // assertion above is not passing because both sides are derived from a constant.
    expect(after).not.toBe(nodeStreamKey(RENAMED));
  });
});

describe.skipIf(skip)("a write that changes the identity key is refused (S10)", () => {
  it("refuses a rename that clears the identity key, instead of deriving a new identity", async () => {
    const graph = await seedGraph();

    // This is the statement that used to succeed: the trigger re-derived the key from the new name.
    await expectRefused(renameNodeAndClearKey(graph), () => nodeNow(graph.node.id), graph.node);
  });

  it("refuses an edge update that clears the identity key", async () => {
    const graph = await seedGraph();
    expect(graph.edge.identity_key).toBe("requires");

    await expectRefused(restateEdgeAndClearKey(graph), () => edgeNow(graph.edge.id), graph.edge);
  });

  // The two cases above are pinned by `not null` as much as by the rule: with the guard dropped they
  // still fail, only on `null value in column "identity_key"`. These two cannot be satisfied by any
  // constraint the table has, so they are what pins the GUARD.
  it("refuses a node update that moves the identity key to another NON-NULL value", async () => {
    const graph = await seedGraph();

    await expectRefused(forgeNodeKey(graph), () => nodeNow(graph.node.id), graph.node);
  });

  it("refuses an edge update that moves the identity key to another NON-NULL value", async () => {
    const graph = await seedGraph();

    await expectRefused(forgeEdgeKey(graph), () => edgeNow(graph.edge.id), graph.edge);
  });
});

describe.skipIf(skip)("the guard refuses a CHANGE, not a rewrite", () => {
  it("admits a node update that rewrites the same identity key", async () => {
    const graph = await seedGraph();

    // Several writers set the whole row, key included. Refusing those would make the guard
    // something every writer has to work around instead of a rule they already satisfy.
    await inTransaction((tx) =>
      tx.execute(sql`
        update ontology_entities
        set name = ${RENAMED}, identity_key = ${graph.node.identity_key}
        where id = ${graph.node.id}
      `),
    );

    expect(await nodeNow(graph.node.id)).toEqual({
      id: graph.node.id,
      name: RENAMED,
      identity_key: graph.node.identity_key,
    });
  });

  // The edge's anti-over-restriction pin, and the shape a restated claim takes before any event
  // exists: the predicate moves, the identity it was declared with does not.
  it("admits an edge update that rewrites its own identity key", async () => {
    const graph = await seedGraph();

    await inTransaction((tx) =>
      tx.execute(sql`
        update ontology_relationships
        set predicate = ${RESTATED}, identity_key = ${graph.edge.identity_key}
        where id = ${graph.edge.id}
      `),
    );

    expect(await edgeNow(graph.edge.id)).toEqual({
      id: graph.edge.id,
      name: RESTATED,
      identity_key: graph.edge.identity_key,
    });
  });
});
