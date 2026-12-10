/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/document-detach.test.ts
 * @description S21 as EVIDENCE: a document leaving a Stack CLOSES the attribution rows it supported
 * and PRESERVES them — `2` present and closed for `entity_source_documents`, `1` present and closed
 * for `relationship_source_documents` — a replay reproduces that closed state exactly, an as-of read
 * taken before the closure still sees the document attached, and the document row itself can no
 * longer be deleted while an attribution points at it.
 *
 * ## Why the numbers are the inverted ones
 *
 * L19/L20 measured the defect as `2 → 0` and `1 → 0`, i.e. the `stack_documents` cascade emptied the
 * attribution the moment the graph rows were closed. The ruling (S21) says a document delete is a
 * FACT and never an erasure, so the same measurement has to come out the other way round: the rows
 * are STILL THERE, and they carry the mark that closes their validity. Quoting a `DELETE` that
 * reached zero rows would be quoting the defect.
 *
 * ## Why the last case pins a REFUSAL
 *
 * The ruling's second clause (S21b) changes the two `document_id` foreign keys from `cascade` to
 * `restrict`, so that no delete can erase an attribution behind the log's back. The consequence is
 * measured here rather than argued: while an attribution still points at a document, `delete from
 * stack_documents` is REFUSED with SQLSTATE `23503` on `entity_source_documents_document_id_fkey`,
 * which means `forgetDocumentRows` — and therefore `DELETE /stacks/:stackId/documents/:doc_id` — can
 * no longer complete for a document the graph attributes anything to. That is a decision the Manager
 * owns (`stack_documents` carries no validity mark, and giving it one is DDL this task may not add),
 * so the case is written as an ALARM: it goes red the day the document side gains a mark, and the
 * record names the options instead of one being taken here.
 *
 * ## What is deliberately NOT measured
 *
 * No erasure (S21d): nothing in this file deletes an attribution row, and the closure deliberately
 * has no statement that could. The chunk and `kg_evidence` cascades are untouched — `kg_evidence` is
 * derived provenance and out of S2's Alcance — so this file says nothing about them.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createEventStore, replayAll } from "@repo/foundation/graph-events";
import type { DatabaseHandle } from "@repo/foundation";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import { fetchContributingDocuments } from "../aks_serializers.js";
import { detachDocumentAttributions } from "./attribution-detach.js";
import { canonicalJson, kgGraphProjector, openDocuments } from "./index.js";
import type { KgGraphState } from "./index.js";
import { edge, node, shadowDriver, sqlStateOf } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { describeMeasurement, measureShadowDiff, readKgLog } from "./shadow-diff.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The document-detach suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The document that leaves the Stack: two declarations and the edge between them. */
const LEAVING: DocumentWrite = {
  label: "origin",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** One attribution surface: how many rows are still stored, and how many of them are closed. */
type SurfaceCounts = { readonly present: number; readonly closed: number };

/** Both attribution surfaces, counted off the live tables — never off the projection. */
type AttributionCounts = {
  readonly entities: SurfaceCounts;
  readonly edges: SurfaceCounts;
};

/** How many attribution rows the Stack still holds, and how many carry the mark (S21c). */
async function attributionCounts(url: string, stackId: string): Promise<AttributionCounts> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx: Database) => {
      const rows = await tx.execute<{ entities: number; entitiesClosed: number; edges: number; edgesClosed: number }>(sql`
        select
          (select count(*)::int from entity_source_documents where stack_id = ${stackId}) as entities,
          (select count(*)::int from entity_source_documents
            where stack_id = ${stackId} and detached_at is not null) as "entitiesClosed",
          (select count(*)::int from relationship_source_documents where stack_id = ${stackId}) as edges,
          (select count(*)::int from relationship_source_documents
            where stack_id = ${stackId} and detached_at is not null) as "edgesClosed"
      `);
      const row = rows[0];
      if (row === undefined) throw new Error("the attribution count read returned no row");
      return {
        entities: { present: row.entities, closed: row.entitiesClosed },
        edges: { present: row.edges, closed: row.edgesClosed },
      };
    }),
  );
}

/** Run the closure the forget path runs, in its own transaction, and report what it closed. */
function detach(url: string, stackId: string, source: string) {
  return withClient(url, (client) =>
    createDatabase(client).transaction((tx: DatabaseHandle) =>
      detachDocumentAttributions(tx, stackId, { source }),
    ),
  );
}

/** The document rows a Stack holds, with whether their own validity is closed (S21e). */
async function documentMarks(
  url: string,
  stackId: string,
): Promise<readonly { readonly id: string; readonly closed: boolean }[]> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx: Database) =>
      (
        await tx.execute<{ id: string; forgotten: string | null }>(sql`
          select id, forgotten_at::text as forgotten
          from stack_documents
          where stack_id = ${stackId}
          order by id
        `)
      ).map((row) => ({ id: row.id, closed: row.forgotten !== null })),
    ),
  );
}

/** The graph rows a Stack holds, with how many carry the retirement mark. */
async function graphMarks(url: string, stackId: string): Promise<AttributionCounts> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx: Database) => {
      const rows = await tx.execute<{
        entities: number;
        entitiesClosed: number;
        edges: number;
        edgesClosed: number;
      }>(sql`
        select
          (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
          (select count(*)::int from ontology_entities
            where stack_id = ${stackId} and retired_at is not null) as "entitiesClosed",
          (select count(*)::int from ontology_relationships where stack_id = ${stackId}) as edges,
          (select count(*)::int from ontology_relationships
            where stack_id = ${stackId} and retired_at is not null) as "edgesClosed"
      `);
      const row = rows[0];
      if (row === undefined) throw new Error("the graph count read returned no row");
      return {
        entities: { present: row.entities, closed: row.entitiesClosed },
        edges: { present: row.edges, closed: row.edgesClosed },
      };
    }),
  );
}

/** Run the shipped forget `source` triggers, in one transaction, the way production composes it. */
function forget(url: string, stackId: string, source: string): Promise<void> {
  return withClient(url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, source)),
  );
}

/** The thrown value of one statement, or `undefined` when it was admitted. */
function refusalOf(url: string, statement: SQL): Promise<unknown> {
  return withClient(url, (client) =>
    createDatabase(client)
      .transaction((tx: Database) => tx.execute(statement))
      .then(() => undefined)
      .catch((error: unknown) => error),
  );
}

/** The storage path the harness registers a document under, which is the source the closure names. */
function sourceOf(stackId: string, label: string): string {
  return `kg-shadow/${stackId}/${label}.md`;
}

/** The documents a projection still presents as sources, sorted, across every subject. */
function attributed(state: KgGraphState): readonly string[][] {
  return [
    ...[...state.nodes.values()].map((subject) => [...openDocuments(subject)].sort()),
    ...[...state.edges.values()].map((subject) => [...openDocuments(subject)].sort()),
  ];
}

/** The documents a projection holds as CLOSED, sorted, across every subject. */
function closed(state: KgGraphState): readonly string[][] {
  return [...state.nodes.values(), ...state.edges.values()].map((subject) =>
    [...subject.detached].sort(),
  );
}

it.skipIf(skipped)(
  "the attribution rows survive the document leaving, closed: 2 present and closed, 1 present and closed (S21a, S21c)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);

    // The precondition, measured so the case cannot be true about an empty corpus.
    const before = await attributionCounts(probe.url, stackId);
    expect(before).toEqual({
      entities: { present: 2, closed: 0 },
      edges: { present: 1, closed: 0 },
    });

    const outcome = await detach(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // The inverted number the ruling asks for: nothing left, nothing erased.
    expect(outcome).toEqual({ entityAttributions: 2, edgeAttributions: 1 });
    const after = await attributionCounts(probe.url, stackId);
    expect(after.entities).toEqual({ present: 2, closed: 2 });
    expect(after.edges).toEqual({ present: 1, closed: 1 });

    // `contributed_at` is untouched, so the row still says WHICH document stated the subject and
    // when — the closure is a validity mark and not a rewrite.
    const stamps = await withClient(probe.url, (client) =>
      createDatabase(client).transaction((tx: Database) =>
        tx.execute<{ contributed: string; detached: string | null }>(sql`
          select contributed_at::text as contributed, detached_at::text as detached
          from entity_source_documents where document_id = ${written.documentId}
          order by contributed_at
        `),
      ),
    );
    expect(stamps.length).toBe(2);
    for (const stamp of stamps) expect(stamp.detached).not.toBeNull();
  },
);

it.skipIf(skipped)(
  "a replay reproduces the closed attribution state exactly, and the diff is empty on all four surfaces (S21c)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    // S23: the FORGET, not the bare closure — `forgotten` compares the DOCUMENT's own fact now.
    await forget(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // Two folds of one log, inside one transaction, are byte-identical — and the fold CONSUMED the
    // log, so "the same bytes" is not two empty states agreeing.
    const folds = await withClient(probe.url, (client) =>
      createDatabase(client).transaction(async (tx: Database) => [
        await replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg" }),
        await replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg" }),
      ]),
    );
    const [firstFold, secondFold] = folds;
    if (firstFold === undefined || secondFold === undefined) throw new Error("two folds expected");
    expect(canonicalJson(firstFold.state)).toBe(canonicalJson(secondFold.state));
    expect(firstFold.consumed).toBeGreaterThan(0);

    // The closed state is REPRODUCED rather than merely stable: every attribution the tables closed
    // is closed in the fold, and the fold presents no document the reads would not serve.
    const state = firstFold.state;
    expect(closed(state)).toEqual([
      [written.documentId],
      [written.documentId],
      [written.documentId],
    ]);
    expect(attributed(state)).toEqual([[], [], []]);
    const live = await attributionCounts(probe.url, stackId);
    expect(live.entities).toEqual({ present: 2, closed: 2 });
    expect(live.edges).toEqual({ present: 1, closed: 1 });

    const measured = await measureShadowDiff(probe.url, stackId);
    console.log(describeMeasurement(measured));
    expect(measured.empty).toBe(true);

    // The document's OWN validity is in the projection too, at its own grain (S23): the forget that
    // closed these attributions also marked this row, and the log states the document as forgotten.
    expect([...state.forgottenDocuments]).toEqual([written.documentId]);
  },
);

it.skipIf(skipped)(
  "an AS-OF read taken before the closure still sees the document attached (S21c)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    const before = await readKgLog(probe.url, stackId);
    const bound = before[before.length - 1]?.seq;
    if (bound === undefined) throw new Error("the log held no event before the closure");
    await detach(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // The two folds differ in exactly the fact the closure states: the bound sees the attachment
    // OPEN, the unbounded read sees it CLOSED, and neither is an empty state. The optional bound is
    // spread rather than passed as `undefined`, which is this tree's idiom for an absent optional
    // property under `exactOptionalPropertyTypes`.
    const asOf = await withClient(probe.url, (client) =>
      createDatabase(client).transaction((tx: Database) =>
        replayAll(createEventStore(tx), kgGraphProjector, {
          stackId,
          graphKind: "kg",
          upToSeq: bound,
        }),
      ),
    );
    expect(attributed(asOf.state)).toEqual([
      [written.documentId],
      [written.documentId],
      [written.documentId],
    ]);
    expect(closed(asOf.state)).toEqual([[], [], []]);
    const now = await withClient(probe.url, (client) =>
      createDatabase(client).transaction((tx: Database) =>
        replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg" }),
      ),
    );
    expect(attributed(now.state)).toEqual([[], [], []]);
    expect(now.consumed).toBeGreaterThan(asOf.consumed);
  },
);

it.skipIf(skipped)(
  "a READ stops serving the closed attachment while the row stays (S21a)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    const entityIds = async () =>
      withClient(probe.url, (client) =>
        createDatabase(client).transaction(async (tx: Database) =>
          (
            await tx.execute<{ id: string }>(sql`
              select id from ontology_entities where stack_id = ${stackId} order by identity_key
            `)
          ).map((row) => row.id),
        ),
      );

    // The served attribution list, exactly as the entity list endpoint builds it.
    const served = async (ids: readonly string[]) =>
      withClient(probe.url, (client) =>
        createDatabase(client).transaction((tx: Database) => fetchContributingDocuments(tx, ids)),
      );

    const ids = await entityIds();
    expect(ids.length).toBe(2);
    const before = await served(ids);
    expect([...before.values()]).toEqual([[written.documentId], [written.documentId]]);

    await detach(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // The row is still stored — the case above counts it — and nothing is served from it. A document
    // list is keyed only for entities that HAVE a serving attribution, so an entity whose every
    // contribution is closed has no entry at all rather than an empty one.
    const after = await served(ids);
    expect(after.size).toBe(0);
    expect([...after.values()]).toEqual([]);
    expect((await attributionCounts(probe.url, stackId)).entities).toEqual({
      present: 2,
      closed: 2,
    });
  },
);

it.skipIf(skipped)(
  "a FORGET closes the document, its attribution and its graph rows — all three present and closed (S21e)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    const before = await readKgLog(probe.url, stackId);
    const bound = before[before.length - 1]?.seq;
    if (bound === undefined) throw new Error("the log held no event before the forget");

    // Before the forget the document is OPEN: `forgotten_at` is a validity mark and nothing has
    // marked it yet, which is the state the as-of read below has to still see.
    expect(await documentMarks(probe.url, stackId)).toEqual([{ id: written.documentId, closed: false }]);

    await forget(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // The DOCUMENT row is PRESENT and CLOSED — a delete would answer zero here.
    expect(await documentMarks(probe.url, stackId)).toEqual([{ id: written.documentId, closed: true }]);
    // Its attribution and its graph rows, by the same rule.
    expect(await attributionCounts(probe.url, stackId)).toEqual({
      entities: { present: 2, closed: 2 },
      edges: { present: 1, closed: 1 },
    });
    expect(await graphMarks(probe.url, stackId)).toEqual({
      entities: { present: 2, closed: 2 },
      edges: { present: 1, closed: 1 },
    });

    // The log states every closure this forget performed: the edge retirement, the two node
    // retirements, one detachment per attribution, and the DOCUMENT-level fact (S23). Sorted,
    // because the detachment statement is an `update … returning` and the ORDER of the rows it
    // closed is the planner's business, not part of the fact.
    const appended = (await readKgLog(probe.url, stackId)).slice(before.length);
    expect(appended.map((event) => event.eventType).sort()).toEqual([
      "DocumentDetached",
      "DocumentDetached",
      "DocumentDetached",
      "DocumentForgotten",
      "EdgeRetired",
      "NodeRetired",
      "NodeRetired",
    ]);

    // And an as-of read taken BEFORE the forget still sees the document attached and OPEN: the
    // bounded fold presents it on all three subjects and closes nothing.
    const asOf = await withClient(probe.url, (client) =>
      createDatabase(client).transaction((tx: Database) =>
        replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg", upToSeq: bound }),
      ),
    );
    expect(attributed(asOf.state)).toEqual([
      [written.documentId],
      [written.documentId],
      [written.documentId],
    ]);
    expect(closed(asOf.state)).toEqual([[], [], []]);
  },
);

it.skipIf(skipped)(
  "a raw document delete is still REFUSED while attribution points at it — which is why the forget marks (S21b)",
  async () => {
    const stackId = await driver.newStack();
    const written = await driver.writeDocument(stackId, LEAVING);
    await forget(probe.url, stackId, sourceOf(stackId, LEAVING.label));

    // The forget no longer deletes, so the two statements that still try are the ones the schema
    // must refuse: the forget's own old statement, and `routes/documents/delete.ts`'s, which is a
    // WRITE path this round does not own. Both are measured here so the refusal is pinned by the
    // schema rather than by the code that stopped issuing them.
    const byStoragePath = await refusalOf(probe.url, sql`
      delete from stack_documents
      where stack_id = ${stackId} and storage_path = ${sourceOf(stackId, LEAVING.label)}
    `);
    expect(sqlStateOf(byStoragePath)).toBe("23503");
    expect(constraintOf(byStoragePath)).toBe("entity_source_documents_document_id_fkey");

    const byId = await refusalOf(probe.url, sql`
      delete from stack_documents
      where id = ${written.documentId} and stack_id = ${stackId}
      returning storage_path
    `);
    expect(sqlStateOf(byId)).toBe("23503");
    expect(constraintOf(byId)).toBe("entity_source_documents_document_id_fkey");

    // Both refusals left the closed rows closed and present, which is the whole point.
    expect(await attributionCounts(probe.url, stackId)).toEqual({
      entities: { present: 2, closed: 2 },
      edges: { present: 1, closed: 1 },
    });
    expect(await documentMarks(probe.url, stackId)).toEqual([{ id: written.documentId, closed: true }]);
  },
);

/**
 * The constraint name a refusal names, walked through the cause chain like {@link sqlStateOf}.
 *
 * @param error - Whatever was thrown.
 * @returns The constraint the database blamed, or `undefined` when the chain carries none.
 */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = current as { constraint_name?: unknown; constraint?: unknown; cause?: unknown };
    const named = candidate.constraint_name ?? candidate.constraint;
    if (typeof named === "string") return named;
    current = candidate.cause;
  }
  return undefined;
}
