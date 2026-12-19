/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget-events.test.ts
 * @description S20c and S20b: forgetting a source is a fact about VALIDITY, never erasure — the
 * node and the edge stay, closed by `retired_at`, and the log states `NodeRetired` / `EdgeRetired`
 * for exactly the subjects the two predicates name.
 *
 * ## Why a `DELETE` cannot pass these cases
 *
 * The evidence bar is not "the statement reached zero rows". A hard delete leaves the row
 * unrecoverable, so a replay of the log cannot reproduce the retired state and an as-of read taken
 * before the forget has nothing to compare against: one direction of the acceptance criterion is
 * empty because the SUBJECT is gone, not because the projection agrees. Every case below therefore
 * reads the ROWS BACK with their mark and folds the LOG, and the two observations are compared with
 * each other rather than with a sentence in a header.
 *
 * ## The four claims, one case each
 *
 * 1. after a forget the node and the edge rows are still there, closed, `retired_at` set;
 * 2. the log states a retirement for exactly the subjects the predicates name and for nothing else;
 * 3. replaying the log reproduces the retired state exactly — same subjects, same flags — against
 *    the live rows;
 * 4. an as-of read taken BEFORE the forget still sees the fact OPEN, bounded by `replayAll`'s
 *    `upToSeq` and not by a read of the tables.
 *
 * ## What this file deliberately does NOT fix, and measures instead
 *
 * The `stack_documents` delete stays exactly as it was: its four `on delete cascade` children
 * (`document_chunks`, `entity_source_documents`, `kg_evidence`, `relationship_source_documents`)
 * still go with it, and `stack_documents` carries no validity mark to close instead. S20c forbids
 * destroying an ATTRIBUTION row in the same sentence it forbids destroying a node or an edge, so
 * the attribution half of the bar is BLOCKED on a decision this task may not make. One case
 * measures what that costs today — the exact before/after counts of the four tables, stated as
 * numbers a reader can check instead of discovered later.
 *
 * ## What this file owns, and what it points at
 *
 * The FORGET is the precondition of everything here: the closures, the replay, the as-of read, and
 * the identity the resolver must keep seeing. The other two write-decision lookups a forget exposes
 * belong to the backfeed writer and are pinned where that writer is owned — the retired ENDPOINT and
 * the closed SLOT in `core/consolidation-relationships.test.ts`, the retired IDENTITY in
 * `core/consolidation-entities.test.ts`. Those files set `retired_at` directly: they need the
 * precondition, not the command that produces it.
 */
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { createEventStore, replayAll } from "@repo/foundation/graph-events";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { withClient } from "../testing/per-run-database.js";
import { bindCallerStack } from "./stack_resolver.js";
import { consolidateEntityRows, forgetDocumentRows, registerDocumentRow } from "./document-consolidation.js";
import { resolveIdentities } from "./identity/resolve.js";
import type { IdentityResolution } from "./identity/types.js";
import { loadKnownIdentities } from "../routes/ingest/request.js";
import { traverseGraph } from "./graph_read.js";
import { projectStack } from "./rdf/projection.js";
import { kgGraphProjector } from "./kg-events/projector.js";
import type { KgGraphState } from "./kg-events/state.js";
import { edge, node, shadowDriver } from "./kg-events/shadow-emission-harness.js";
import type { DocumentWrite, StoredKgEvent } from "./kg-events/shadow-emission-harness.js";

/** This process's database, and the gate every case below shares. */
const probe = await suiteDatabase("The forget facts suite needs a Postgres database.");

/** The observer for this process's database, and the fixture Stacks it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The source identity the harness registers a document under; `storage_path` is the match column. */
function sourceOf(stackId: string, label: string): string {
  return `kg-shadow/${stackId}/${label}.md`;
}

/** Forget `source` the way production does, in one transaction. */
function forget(stackId: string, source: string): Promise<void> {
  return withClient(probe.url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, source)),
  );
}

/** Run `work` on one transaction already bound to `stackId`, so the reads below behave as in production. */
function onStack<T>(stackId: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      return await work(tx);
    }),
  );
}

/**
 * One edge row with NO attribution, the shape a backfeed (`core/consolidation.ts`) writes.
 *
 * Raw SQL because no document-bearing writer produces one, and the attribution is the whole point:
 * `source-forget.ts` never closes a row it cannot attribute, so an edge like this one outlives a
 * forget that closes the entity it hangs off — which is the shape the reads must not serve.
 *
 * @param stackId - Stack to write into.
 * @param from - The source endpoint's `identity_key`.
 * @param to - The target endpoint's `identity_key`.
 * @param type - The edge's relation type.
 */
async function insertUnattributedEdge(stackId: string, from: string, to: string, type: string): Promise<void> {
  await onStack(stackId, (tx) =>
    tx.execute(sql`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      select ${stackId}, source.id, target.id, ${type}
      from ontology_entities source, ontology_entities target
      where source.stack_id = ${stackId} and source.identity_key = ${from}
        and target.stack_id = ${stackId} and target.identity_key = ${to}
    `),
  );
}

/**
 * One row's domain subject and whether its validity is closed.
 *
 * A type alias rather than an interface because the row reader binds it as `execute`'s row type,
 * which only an object type satisfies: an interface has no implicit index signature.
 */
type Validity = {
  readonly subject: string;
  readonly retired: boolean;
};

/** `subject` for an edge: the identity tuple the log and the tables both name. */
function edgeSlot(from: string, to: string, type: string): string {
  return `${from}->${to} ${type}`;
}

/** Every node row's mark, read from the table the readers use, with NO validity filter. */
function nodeValidity(stackId: string): Promise<Validity[]> {
  return onStack(stackId, (tx) => tx.execute<Validity>(sql`
    select identity_key as subject, retired_at is not null as retired
    from ontology_entities where stack_id = ${stackId} order by subject`));
}

/** Every edge row's mark, keyed on the identity tuple rather than on the row's uuid. */
function edgeValidity(stackId: string): Promise<Validity[]> {
  return onStack(stackId, (tx) => tx.execute<Validity>(sql`
    select source.identity_key || '->' || target.identity_key || ' ' || edge.type as subject,
           edge.retired_at is not null as retired
    from ontology_relationships edge
    join ontology_entities source on source.id = edge.from_entity_id
    join ontology_entities target on target.id = edge.to_entity_id
    where edge.stack_id = ${stackId} order by subject`));
}

/** Fold this Stack's `kg` log up to `upToSeq`, or to its head when no bound is given. */
async function foldLog(stackId: string, upToSeq?: string): Promise<KgGraphState> {
  const bound = upToSeq === undefined ? {} : { upToSeq };
  const folded = await onStack(stackId, (tx) =>
    replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg", ...bound }));
  return folded.state;
}

/** The `seq` of the last event this Stack's log holds, as the cursor `upToSeq` takes. */
async function headSeq(stackId: string): Promise<string> {
  const [row] = await onStack(stackId, (tx) => tx.execute<{ seq: string | null }>(sql`
    select max(seq)::text as seq from public.graph_events where stack_id = ${stackId}`));
  if (row?.seq === null || row?.seq === undefined) throw new Error("the ingest stated no event");
  return row.seq;
}

/** The projection's own marks, in the shape {@link nodeValidity} answers. */
function foldedValidity(state: KgGraphState): { nodes: Validity[]; edges: Validity[] } {
  const bySubject = (left: Validity, right: Validity): number => left.subject.localeCompare(right.subject);
  return {
    nodes: [...state.nodes.values()].map((n) => ({ subject: n.identityKey, retired: n.retired })).sort(bySubject),
    edges: [...state.edges.values()]
      .map((e) => ({ subject: edgeSlot(e.from, e.to, e.type), retired: e.retired })).sort(bySubject),
  };
}

/** The retirement subjects the log states, as the identity each event names. */
function retiredSubjects(events: readonly StoredKgEvent[]): { nodes: string[]; edges: string[] } {
  const payloads = (type: string): readonly Record<string, unknown>[] =>
    events.filter((event) => event.eventType === type).map((event) => event.payload);
  return {
    nodes: payloads("NodeRetired").map((payload) => String(payload["identityKey"])).sort(),
    edges: payloads("EdgeRetired")
      .map((payload) => edgeSlot(String(payload["from"]), String(payload["to"]), String(payload["type"])))
      .sort(),
  };
}

/** How many rows each of the five tables holds, and how many of them carry a validity mark. */
type CascadeCounts = {
  readonly entities: number; readonly retiredEntities: number;
  readonly edges: number; readonly retiredEdges: number;
  readonly documents: number; readonly forgottenDocuments: number;
  readonly entityAttribution: number; readonly closedEntityAttribution: number;
  readonly edgeAttribution: number; readonly closedEdgeAttribution: number;
};

/** Every count S20c/S21 is about, measured on the tables themselves. */
async function cascadeCounts(stackId: string): Promise<CascadeCounts> {
  const [row] = await onStack(stackId, (tx) => tx.execute<CascadeCounts>(sql`
      select
        (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
        (select count(*)::int from ontology_entities e where e.stack_id = ${stackId} and e.retired_at is not null) as "retiredEntities",
        (select count(*)::int from ontology_relationships where stack_id = ${stackId}) as edges,
        (select count(*)::int from ontology_relationships r where r.stack_id = ${stackId} and r.retired_at is not null) as "retiredEdges",
        (select count(*)::int from stack_documents where stack_id = ${stackId}) as documents,
        (select count(*)::int from stack_documents d where d.stack_id = ${stackId} and d.forgotten_at is not null) as "forgottenDocuments",
        (select count(*)::int from entity_source_documents where stack_id = ${stackId}) as "entityAttribution",
        (select count(*)::int from entity_source_documents esd where esd.stack_id = ${stackId} and esd.detached_at is not null) as "closedEntityAttribution",
        (select count(*)::int from relationship_source_documents where stack_id = ${stackId}) as "edgeAttribution",
        (select count(*)::int from relationship_source_documents rsd where rsd.stack_id = ${stackId} and rsd.detached_at is not null) as "closedEdgeAttribution"`));
  if (row === undefined) throw new Error("the counts returned no row");
  return row;
}

/**
 * How many graph rows carry the mark and how many events the log holds, read on the given handle.
 *
 * A read on the CALLER'S transaction, which is the only place both facts are visible before the
 * rollback: taken anywhere else it would answer what was committed, which is the opposite question.
 *
 * @param tx - The transaction under observation.
 * @param stackId - The Stack to count in.
 * @returns The two counts.
 */
async function marksAndEvents(
  tx: Database,
  stackId: string,
): Promise<{ readonly marked: number; readonly events: number }> {
  const [row] = await tx.execute<{ marked: number; events: number }>(sql`
    select
      (select count(*)::int from ontology_entities
        where stack_id = ${stackId} and retired_at is not null) as marked,
      (select count(*)::int from public.graph_events where stack_id = ${stackId}) as events`);
  if (row === undefined) throw new Error("the marks-and-events read returned no row");
  return row;
}

/** The stored confidence of the `RELATES_TO` slot, read from the table S7 compares the fold to. */
async function edgeConfidenceOf(stackId: string): Promise<number> {
  const [row] = await onStack(stackId, (tx) => tx.execute<{ confidence: number }>(sql`
    select confidence from ontology_relationships
    where stack_id = ${stackId} and type = 'RELATES_TO'`));
  if (row === undefined) throw new Error("the edge slot holds no row");
  return Number(row.confidence);
}

/**
 * What the log states about one identity AFTER its last retirement.
 *
 * Counts rather than indexes, because "revived" is a fact about what came after the close: a
 * declaration at version 1 followed by a retirement and a corroboration is a revival, and a second
 * declaration on the same stream is the upsert S14 forbids — which is why it is asserted to be zero.
 *
 * @param events - Every event this Stack's log holds, in registration order.
 * @param identityKey - The subject to read.
 * @returns How many declarations and corroborations came after its last `NodeRetired`.
 */
function revivalEventsOf(
  events: readonly StoredKgEvent[],
  identityKey: string,
): { readonly declared: number; readonly corroborated: number } {
  const closedAt = events.findLastIndex(
    (event) => event.eventType === "NodeRetired" && event.payload["identityKey"] === identityKey,
  );
  const after = events.slice(closedAt + 1);
  const of = (type: string): number =>
    after.filter((event) => event.eventType === type && event.payload["identityKey"] === identityKey).length;
  return { declared: of("NodeDeclared"), corroborated: of("NodeCorroborated") };
}

/** One document that states two nodes and the edge between them: the whole rule, once. */
const ONLY_SOURCE: DocumentWrite = {
  label: "only",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

/** The marks the two states must carry: `Alpha` open or closed, `Beta` closed either way. */
const ALPHA_CLOSED: readonly Validity[] = [{ subject: "alpha", retired: true }, { subject: "beta", retired: true }];

describe.skipIf(skipped)("a forget closes validity and keeps the rows", () => {
  it("keeps the node and the edge, marked, and states both retirements", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    const before = await driver.eventsOf(stackId);

    await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));

    // The rows SURVIVE: a hard delete would answer zero here.
    expect(await nodeValidity(stackId)).toEqual(ALPHA_CLOSED);
    expect(await edgeValidity(stackId)).toEqual([{ subject: edgeSlot("alpha", "beta", "RELATES_TO"), retired: true }]);

    const stated = retiredSubjects((await driver.eventsOf(stackId)).slice(before.length));
    expect(stated).toEqual({ nodes: ["alpha", "beta"], edges: [edgeSlot("alpha", "beta", "RELATES_TO")] });
    const retired = (await driver.eventsOf(stackId)).find((e) => e.eventType === "EdgeRetired");
    expect(retired?.payload["reason"]).toBe("sources alone supported this edge");
    expect(retired?.payload["actor"]).toBe("source-forget");
  });
});

describe.skipIf(skipped)("the log states a retirement for exactly the subjects the predicates name", () => {
  it("names the subjects only the forgotten source supported, and no other", async () => {
    const stackId = await driver.newStack();
    const forgotten: DocumentWrite = {
      label: "origin",
      nodes: [node("Alpha"), node("Beta"), node("Gamma"), node("Carried")],
      edges: ["Alpha->Beta", "Alpha->Gamma", "Carried->Alpha"].map((slot) => {
        const [from, to] = slot.split("->") as [string, string];
        return edge(from, to, "RELATES_TO");
      }),
    };
    const survivor: DocumentWrite = {
      label: "kept",
      nodes: [node("Alpha"), node("Beta"), node("Gamma")],
      edges: [edge("Alpha", "Beta", "RELATES_TO")],
    };
    await driver.writeDocument(stackId, forgotten);
    await driver.writeDocument(stackId, survivor);
    const before = await driver.eventsOf(stackId);

    await forget(stackId, sourceOf(stackId, forgotten.label));

    // `Carried` is the only node the survivor does not also support; `Alpha->Beta` is the only
    // edge it also stated, so it is the one an over-eager closure would have retired.
    expect(retiredSubjects((await driver.eventsOf(stackId)).slice(before.length))).toEqual({
      nodes: ["carried"],
      edges: [edgeSlot("alpha", "gamma", "RELATES_TO"), edgeSlot("carried", "alpha", "RELATES_TO")],
    });
  });
});

describe.skipIf(skipped)("a replay of the log reproduces the retired state exactly", () => {
  it("agrees with the live rows on every subject and every mark", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));

    const folded = foldedValidity(await foldLog(stackId));

    // Same identity SET, not only the same retirements: a projection that dropped the retired
    // subject would agree about every mark it still held, which is what a delete makes invisible.
    expect(folded.nodes).toEqual(await nodeValidity(stackId));
    expect(folded.edges).toEqual(await edgeValidity(stackId));
    expect(folded.nodes.map((row) => row.retired)).toEqual([true, true]);
  });
});

describe.skipIf(skipped)("an as-of read taken before the forget sees the fact open", () => {
  it("folds the prefix before the forget to live rows, and the whole log to closed ones", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    const before = await headSeq(stackId);

    await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));

    // The bound is `replayAll`'s `upToSeq`, so the as-of state comes from the LOG and not from a
    // table read: nothing in the tables remembers what the subject looked like before the forget.
    const asOf = foldedValidity(await foldLog(stackId, before));
    expect(asOf.nodes.map((row) => row.retired)).toEqual([false, false]);
    expect(asOf.edges.map((row) => row.retired)).toEqual([false]);

    // And the same fold, bounded only by the head of the log, is the closed state: the case is
    // about the bound and not about two empty states agreeing.
    const now = foldedValidity(await foldLog(stackId));
    expect(now.nodes.map((row) => row.retired)).toEqual([true, true]);
    expect(now.nodes).not.toEqual(asOf.nodes);
  });
});

describe.skipIf(skipped)("a repeated forget states nothing a second time", () => {
  it("is idempotent, because a reconciler retries", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    const source = sourceOf(stackId, ONLY_SOURCE.label);
    await forget(stackId, source);
    const afterFirst = await driver.eventsOf(stackId);

    await expect(forget(stackId, source)).resolves.not.toThrow();

    // The predicate reads the source's support rows, and they went with its document row, so the
    // second pass closes nothing — the log must not gain a second retirement to replay.
    expect((await driver.eventsOf(stackId)).length).toBe(afterFirst.length);
    expect(await nodeValidity(stackId)).toEqual(ALPHA_CLOSED);
  });
});

describe.skipIf(skipped)("no half of a forget is an erasure (S20c, S21a, S21e)", () => {
  it("keeps the graph rows, the document row and the attribution rows, every one of them CLOSED", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    const before = await cascadeCounts(stackId);

    await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));

    const after = await cascadeCounts(stackId);
    console.log(`source-forget cascade: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    // The BEFORE state is a number too, so "everything that was there is still there" is checkable
    // instead of asserted by the console line above: two nodes, one edge, one document, and their
    // three attribution rows, none of them marked yet.
    expect(before).toEqual({ entities: 2, retiredEntities: 0, edges: 1, retiredEdges: 0, documents: 1,
      forgottenDocuments: 0, entityAttribution: 2, closedEntityAttribution: 0,
      edgeAttribution: 1, closedEdgeAttribution: 0 });
    // Every row survives and carries its own mark: the graph rows `retired_at`, the document
    // `forgotten_at`, the attribution `detached_at`. This case used to assert the opposite for the
    // last two — `entityAttribution 2 → 0`, `edgeAttribution 1 → 0` — and that fall WAS the defect
    // the ruling named, so the assertion moved with the fact rather than the fact with the
    // assertion.
    expect(after).toEqual({ entities: 2, retiredEntities: 2, edges: 1, retiredEdges: 1, documents: 1,
      forgottenDocuments: 1, entityAttribution: 2, closedEntityAttribution: 2,
      edgeAttribution: 1, closedEdgeAttribution: 1 });
  });
});

/**
 * REVIVAL, which the verifier's blocker forced and the Manager ruled intended.
 *
 * Keeping the row made `unique_identity_per_stack` (no retirement filter) collide with a write path
 * whose lookup DID filter: a re-ingest of a forgotten source, and a BRAND-NEW source declaring the
 * same identity, both threw `23505` where HEAD inserted. A retired identity is still the same
 * identity, so the lookup finds the row and the write REVIVES it: the mark is cleared by the
 * statement that states the subject again, and the log states the same fact so a replay revives it
 * too.
 *
 * The event is a `NodeCorroborated` and NOT a second `NodeDeclared`: the row is not re-inserted (the
 * corroboration UPDATE runs its confidence, description and mark), and a second declaration on one
 * stream is the upsert S14 forbids — `folds.ts` refuses it by design. Asserting a DECLARED event
 * here, as the hand-off expected, would have pinned an event the write path does not produce.
 */
/** The marks a revival must leave: `Alpha` open again, `Beta` still closed. */
const ALPHA_REVIVED: readonly Validity[] = [{ subject: "alpha", retired: false }, { subject: "beta", retired: true }];

/** A Stack where `ONLY_SOURCE` was written and then forgotten: two closed nodes, one closed edge. */
async function forgottenStack(): Promise<string> {
  const stackId = await driver.newStack();
  await driver.writeDocument(stackId, ONLY_SOURCE);
  await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));
  return stackId;
}

describe.skipIf(skipped)("a retired identity is revived by the next source that states it", () => {
  it("admits a brand-new source resolving no identity key, and clears the mark", async () => {
    const stackId = await forgottenStack();
    // A DIFFERENT source and no `identityKey`: the name fallback is the branch it takes.
    await expect(
      driver.writeDocument(stackId, { label: "second", nodes: [node("Alpha")] }),
    ).resolves.toBeDefined();

    expect(await nodeValidity(stackId)).toEqual(ALPHA_REVIVED);
    expect(revivalEventsOf(await driver.eventsOf(stackId), "alpha")).toEqual({ declared: 0, corroborated: 1 });
    // THE FOLD MUST MIRROR IT: a replay of the same log revives the same subject, so a rebuild
    // cannot reproduce a row no read serves. Compared with the live marks, not with a literal.
    expect(foldedValidity(await foldLog(stackId)).nodes).toEqual(await nodeValidity(stackId));
  });

  it("admits a brand-new source that resolved the identity key", async () => {
    const stackId = await forgottenStack();
    // The identity BRANCH of the lookup, which is the other half of the same defect.
    const revival: DocumentWrite = { label: "second", nodes: [node("Alpha", { identityKey: "alpha" })] };
    await expect(driver.writeDocument(stackId, revival)).resolves.toBeDefined();

    expect(await nodeValidity(stackId)).toEqual(ALPHA_REVIVED);
    expect(revivalEventsOf(await driver.eventsOf(stackId), "alpha")).toEqual({ declared: 0, corroborated: 1 });
  });
});

describe.skipIf(skipped)("an occupied slot is a corroboration", () => {
  it("states the corroboration an occupied slot is, and replays the confidence the table holds", async () => {
    const stackId = await forgottenStack();
    expect((await edgeValidity(stackId)).map((row) => row.retired)).toEqual([true]);

    await driver.writeDocument(stackId, {
      label: "second",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO", { confidence: 0.9 })],
    });

    const types = (await driver.eventsOf(stackId)).map((event) => event.eventType);
    const reopened = types.slice(types.indexOf("EdgeRetired"));
    // The FACT an occupied slot is: a corroboration. A declaration here would re-open the slot and
    // rewrite nothing (S14, R6), so `greatest(0.7, 0.9)` would never reach the projection.
    expect(reopened).toContain("EdgeCorroborated");
    expect(reopened).not.toContain("EdgeDeclared");

    const folded = [...(await foldLog(stackId)).edges.values()].find(
      (row) => edgeSlot(row.from, row.to, row.type) === edgeSlot("alpha", "beta", "RELATES_TO"),
    );
    const table = await edgeConfidenceOf(stackId);
    console.log(`edge confidence: table=${String(table)} fold=${String(folded?.confidence)}`);
    // `confidence` is a column S7 COMPARES: the fold must hold the table's `greatest`, and the
    // table's own value is quoted beside it so a divergence is a number and not a sentence.
    expect(folded?.retired).toBe(false);
    expect(folded?.confidence).toBeCloseTo(0.9, 6);
    expect(folded?.confidence).toBeCloseTo(table, 6);
  });

});

/**
 * THE FORK. `resolveIdentityKeys` decides the key each mention is WRITTEN with, so the resolver's
 * known set is a write decision: a retired identity hidden from it falls back to the key derived from
 * the mention, and a subject the Stack already holds gains a SECOND identity — silently, because the
 * rows and their attribution have moved (S4, S28, S43).
 *
 * MEASURED SHAPE, twice. The hand-off named a `#ctx:` identity, and a `#ctx:` MENTION re-derives its
 * own key (`deriveIdentityKey`), so that shape cannot discriminate — MEASURED with the retirement
 * clause restored: the same case on a row held as `jordan#ctx:legal` resolved
 * `{"status":"new","identityKey":"jordan#ctx:legal"}` and stayed GREEN (one row, open), because the
 * write path finds that row by the very key the mention derives. What discriminates is the case the
 * anchor rule exists for — a stored key that is NOT the derivation of its name, which is what a
 * RENAME produces (S4) and exactly the identity the resolver has to keep seeing. Under the same
 * restored clause this shape answered `{"status":"new","identityKey":"acme corporation"}` and left
 * TWO rows.
 */

/**
 * The key a resolution hands the WRITE path.
 *
 * Narrowed by STATUS instead of cast: `undecided` carries no key by construction (S29), so it is an
 * answer this case cannot write through. `new` DOES carry one — and it is the forged key the fork is
 * made of — so it is returned rather than thrown on, which is what makes the fork measurable in
 * ROWS instead of in a status.
 *
 * @param resolution - What the resolver answered for the mention, when it answered at all.
 * @returns The `identity_key` the ingest would write the mention with.
 */
function keyOfResolution(resolution: IdentityResolution | undefined): string {
  if (resolution === undefined || resolution.status === "undecided") {
    throw new Error(`the resolver answered ${JSON.stringify(resolution)}: no key to write with`);
  }
  return resolution.identityKey;
}

describe.skipIf(skipped)("a retired identity stays KNOWN to the resolver", () => {
  it("resolves the mention to the stored key, and writes ONE row that is open again", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "origin",
      nodes: [node("Acme Corporation", { identityKey: "acme corp" })],
    });
    await forget(stackId, sourceOf(stackId, "origin"));
    expect(await nodeValidity(stackId)).toEqual([{ subject: "acme corp", retired: true }]);

    // The second ingest resolves the mention exactly as `compile-chunks` does: known set first.
    const resolution = await onStack(stackId, async (tx) => {
      const known = await loadKnownIdentities(tx, stackId);
      const [first] = resolveIdentities([{ ref: "m1", name: "Acme Corporation" }], { known });
      return first;
    });
    const writtenKey = keyOfResolution(resolution);

    await onStack(stackId, async (tx) => {
      const documentId = await registerDocumentRow(tx, {
        stackId,
        source: sourceOf(stackId, "second"),
        body: "the second source's body",
        title: "second.md",
      });
      await consolidateEntityRows(tx, stackId, documentId, [
        node("Acme Corporation", { identityKey: writtenKey }),
      ]);
    });

    // THE FORK, measured in ROWS: a resolver that lost the retired identity writes the key derived
    // from the mention, and the subject ends up with TWO identities — the stored one still closed and
    // a fresh `acme corporation` open beside it. ONE row, open, is the whole bar.
    expect(await nodeValidity(stackId)).toEqual([{ subject: "acme corp", retired: false }]);
    // And the same fact from the write's side: the key the ingest WROTE is the STORED one.
    expect(writtenKey).toBe("acme corp");
  });
});

/** The rollback probe's own error, carrying what the transaction saw before it was undone. */
class RolledBack extends Error {
  constructor(readonly observed: { readonly marked: number; readonly events: number }) {
    super("synthetic rollback after the closures");
  }
}

describe.skipIf(skipped)("a rolled-back forget leaves nothing behind", () => {
  it("writes both facts inside the transaction and commits neither", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, ONLY_SOURCE);
    const eventsBefore = (await driver.eventsOf(stackId)).length;
    const source = sourceOf(stackId, ONLY_SOURCE.label);

    // The observation is taken INSIDE the transaction and carried out of it by the throw, so the
    // probe cannot pass for a closure that wrote nothing: the marks and the appends must both be
    // visible there, and neither may survive the rollback.
    const failure = await onStack(stackId, async (tx) => {
      await forgetDocumentRows(tx, stackId, source);
      throw new RolledBack(await marksAndEvents(tx, stackId));
    }).then(
      () => null,
      (error: unknown) => error,
    );

    if (!(failure instanceof RolledBack)) throw new Error(`the probe threw something else: ${String(failure)}`);
    // Two node marks, one edge mark, and now (S21a, S21e) three detachments: every fact the forget
    // states is an append, and the rollback must undo all of them. The count is SIX and not five
    // because S23 added a fact: ONE `DocumentForgotten`, stated once per document the source-wide
    // forget marks — the detachments are still THREE and the retirements still THREE, so what grew is
    // exactly one document-level fact and not a closure that fired twice.
    expect(failure.observed).toEqual({ marked: 2, events: eventsBefore + 7 });
    // ONE transaction: the closures are a statement and an append, so nothing of either survives.
    expect(await nodeValidity(stackId)).toEqual([
      { subject: "alpha", retired: false },
      { subject: "beta", retired: false },
    ]);
    expect((await driver.eventsOf(stackId)).length).toBe(eventsBefore);
  });
});

/**
 * DEFECT 2's pin, and the ruling it carries: the edge stays OPEN and no read presents it.
 *
 * `source-forget.ts` closes only what it can attribute, so an attribution-free edge hanging off a
 * retired entity keeps its validity. What may not happen is a read SERVING it: the walk must not step
 * to a closed subject, and the RDF projection must not count an edge it cannot attach to a projected
 * entity. `stack_graph.loadEdges` and `aks/export.ts` are already safe — each restricts its edges to
 * the LIVE node ids its own retirement-filtered entity read returned — so they are not touched.
 */

/** One traversal query, so a case states the anchor and not the six fields around it. */
function walkFrom(stackId: string, start: string) {
  return { start, stackId, domain: null, maxDepth: 3, relationshipTypes: null } as const;
}

/**
 * One Stack where a forget closed an entity that an ATTRIBUTION-FREE edge still touches.
 *
 * `Gamma` is live (a second source supports it), `Alpha` and `Beta` are closed, and the two edges
 * carry no `relationship_source_documents` row at all — the shape a backfeed writes, which
 * `source-forget.ts` can never close.
 *
 * @returns The Stack's id.
 */
async function closedSubjectStack(): Promise<string> {
  const stackId = await driver.newStack();
  await driver.writeDocument(stackId, { label: "keep", nodes: [node("Gamma")] });
  await driver.writeDocument(stackId, ONLY_SOURCE);
  await forget(stackId, sourceOf(stackId, ONLY_SOURCE.label));
  await insertUnattributedEdge(stackId, "gamma", "alpha", "APPROVES");
  await insertUnattributedEdge(stackId, "alpha", "gamma", "APPROVES");
  return stackId;
}

describe.skipIf(skipped)("no read names a closed subject", () => {
  it("does not walk to a closed endpoint, and stays not-found from one", async () => {
    const stackId = await closedSubjectStack();

    const walk = await onStack(stackId, (tx) => traverseGraph(tx, walkFrom(stackId, "Gamma")));
    if (!walk.ok) throw new Error(`the walk from a live entity failed: ${walk.error.message}`);
    expect(walk.value.steps).toEqual([]);
    expect(walk.value.entityCount).toBe(1);

    // The anchor itself is closed, and that read was already right: it must stay not-found.
    const fromClosed = await onStack(stackId, (tx) => traverseGraph(tx, walkFrom(stackId, "Alpha")));
    expect(fromClosed.ok).toBe(false);
  });

  it("counts only the edges it can present with both ends", async () => {
    const stackId = await closedSubjectStack();

    const projection = await onStack(stackId, (tx) => projectStack(tx, stackId));

    // One entity is projected and TWO edges touch a closed subject, so a projection that counted
    // them would ship quads pointing at an entity IRI it never declares.
    expect({ entities: projection.entityCount, relationships: projection.relationshipCount }).toEqual({
      entities: 1,
      relationships: 0,
    });
  });
});
