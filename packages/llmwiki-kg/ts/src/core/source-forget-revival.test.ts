/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget-revival.test.ts
 * @description S20c's GRAPH half and the revival it implies, plus the identity fork a
 * retirement filter on a write-decision lookup produces. Verifier-authored and verified before
 * adoption: 8/8 green on T11's staged tree, 6/8 RED against `507999f6`, and every case reproduced
 * against the mutant that breaks it (L22's M-fork, T11's slot and revival arms).
 *
 * ## Why this file exists beside `source-forget-events.test.ts`
 *
 * The two files answer different questions about one command, and neither repeats the other's
 * assertion. `source-forget-events.test.ts` owns the COMMAND: which subjects the two predicates
 * name, the four claims (rows kept and marked, the log's retirements, the replay, the as-of read),
 * the rolled-back transaction, and the attribution counts the `stack_documents` cascade still
 * destroys. This file owns the LIFECYCLE that follows it — what the NEXT source does to a subject a
 * forget closed: the revival in the write path and in the fold (`0.7 → 0.75` with the fold equal to
 * the table), the occupied slot that must state `EdgeCorroborated` and replay the table's greatest,
 * the backfeed writer that must revive instead of answering `23505`, the identity a resolver must
 * keep seeing, and the read filters that must stay minimal while naming no closed subject. Deleting
 * either file would delete assertions, so both stay.
 *
 * The two cases that stayed GREEN against `507999f6` are the read invariants of the last describe
 * (the two-deep walk with the projection agreeing, and the closed endpoint neither walked nor
 * counted): they are PRESERVE pins, not new behaviour, and they are what keeps a fix for the write
 * path from being bought with a read.
 */
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { createEventStore, replayAll } from "@repo/foundation/graph-events";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { withClient } from "../testing/per-run-database.js";
import { bindCallerStack } from "./stack_resolver.js";
import { consolidateBackfeedProposal } from "./consolidation.js";
import { consolidateEntityRows, forgetDocumentRows, registerDocumentRow } from "./document-consolidation.js";
import { traverseGraph } from "./graph_read.js";
import { resolveIdentities } from "./identity/resolve.js";
import { projectStack } from "./rdf/projection.js";
import { readStackGraph } from "./stack_graph.js";
import { loadKnownIdentities } from "../routes/ingest/request.js";
import { kgGraphProjector } from "./kg-events/projector.js";
import { edge, node, shadowDriver } from "./kg-events/shadow-emission-harness.js";
import type { DocumentWrite } from "./kg-events/shadow-emission-harness.js";

const probe = await suiteDatabase("The forget revival suite needs a Postgres database.");
const driver = shadowDriver(probe.url);
const skipped = probe.skipReason !== false;
afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The `storage_path` the harness registers a document under. */
const source = (stackId: string, label: string): string => `kg-shadow/${stackId}/${label}.md`;

function onStack<T>(stackId: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      return await work(tx);
    }),
  );
}

const forget = (stackId: string, src: string): Promise<void> =>
  withClient(probe.url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, src)),
  );

/** Two nodes and the edge between them: the whole rule once. */
const CORPUS: DocumentWrite = {
  label: "only",
  nodes: [node("Alpha"), node("Beta")],
  edges: [edge("Alpha", "Beta", "RELATES_TO")],
};

type Mark = { readonly subject: string; readonly retired: boolean };

const marks = (stackId: string): Promise<Mark[]> =>
  onStack(stackId, (tx) => tx.execute<Mark>(sql`
    select identity_key as subject, retired_at is not null as retired
    from ontology_entities where stack_id = ${stackId} order by subject`));

type Slot = { readonly confidence: number; readonly retired: boolean };

const slotOf = (stackId: string, type: string): Promise<Slot[]> =>
  onStack(stackId, (tx) => tx.execute<Slot>(sql`
    select confidence, retired_at is not null as retired from ontology_relationships
    where stack_id = ${stackId} and type = ${type}`));

const folded = (stackId: string) =>
  onStack(stackId, (tx) => replayAll(createEventStore(tx), kgGraphProjector, { stackId, graphKind: "kg" }))
    .then((out) => out.state);

describe.skipIf(skipped)("a forget closes validity and states it", () => {
  it("keeps both rows with the mark and states NodeRetired twice and EdgeRetired once", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, CORPUS);
    const before = (await driver.eventsOf(stackId)).length;

    await forget(stackId, source(stackId, CORPUS.label));

    expect(await marks(stackId)).toEqual([
      { subject: "alpha", retired: true },
      { subject: "beta", retired: true },
    ]);
    const stated = (await driver.eventsOf(stackId)).slice(before).map((event) => event.eventType);
    expect(stated.filter((type) => type === "NodeRetired")).toHaveLength(2);
    expect(stated.filter((type) => type === "EdgeRetired")).toHaveLength(1);
    // (i) S20d's refusal still holds, and it is now pinned by NAME rather than by a suffix: the
    // retirement fact is stated by `NodeRetired` / `EdgeRetired`, so no kind for the retired node or
    // the retired edge may be called `…Forgotten`. The suffix form this replaces (`some(type =>
    // type.endsWith("Forgotten"))` is false) was the wrong instrument for that rule: it over-matched
    // every future document-level kind whose name is honest — S23's `DocumentForgotten` is a fact
    // about the DOCUMENT row, not a synonym for the retirement — so it would have forbidden the
    // vocabulary from growing while claiming to forbid only a synonym.
    expect(stated.filter((type) => type === "NodeForgotten" || type === "EdgeForgotten")).toEqual([]);
    // (ii) ... and the document's own departure IS stated, exactly once and at its own grain (S23):
    // one `DocumentForgotten` for the one document, beside one `DocumentDetached` per attribution it
    // supported — two facts, two grains, neither standing in for the other.
    expect(stated.filter((type) => type === "DocumentForgotten")).toHaveLength(1);
    expect(stated.filter((type) => type === "DocumentDetached")).toHaveLength(3);
    // The whole append list, as counts per kind: stronger than any single predicate, because a kind
    // this forget does not state cannot appear and a kind it states cannot appear twice.
    const counts = new Map<string, number>();
    for (const type of stated) counts.set(type, (counts.get(type) ?? 0) + 1);
    expect([...counts.entries()].sort()).toEqual([
      ["DocumentDetached", 3],
      ["DocumentForgotten", 1],
      ["EdgeRetired", 1],
      ["NodeRetired", 2],
    ]);
  });

  it("retires nothing a second time, so a reconciler's retry writes no event", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, CORPUS);
    await forget(stackId, source(stackId, CORPUS.label));
    const once = (await driver.eventsOf(stackId)).length;
    await forget(stackId, source(stackId, CORPUS.label));
    expect((await driver.eventsOf(stackId)).length).toBe(once);
    expect(await marks(stackId)).toEqual([
      { subject: "alpha", retired: true },
      { subject: "beta", retired: true },
    ]);
  });
});

describe.skipIf(skipped)("the next source revives the node it re-states", () => {
  it("re-opens the node at R3's +0.05, and the fold holds the table's number", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "first", nodes: [node("Alpha")] });
    await forget(stackId, source(stackId, "first"));
    expect(await marks(stackId)).toEqual([{ subject: "alpha", retired: true }]);

    await driver.writeDocument(stackId, { label: "second", nodes: [node("Alpha")] });
    expect(await marks(stackId)).toEqual([{ subject: "alpha", retired: false }]);
    const node0 = (await folded(stackId)).nodes.get("alpha");
    expect(node0?.confidence).toBeCloseTo(0.75, 6);
  });
});

describe.skipIf(skipped)("a closed slot re-opens as a corroboration", () => {
  it("states EdgeCorroborated for a closed slot, and the fold reaches the TABLE's greatest", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, CORPUS);
    await forget(stackId, source(stackId, CORPUS.label));

    await driver.writeDocument(stackId, {
      label: "second",
      nodes: [node("Alpha"), node("Beta")],
      edges: [edge("Alpha", "Beta", "RELATES_TO", { confidence: 0.9 })],
    });

    const types = (await driver.eventsOf(stackId)).map((event) => event.eventType);
    const afterClose = types.slice(types.lastIndexOf("EdgeRetired"));
    expect(afterClose).toContain("EdgeCorroborated");
    expect(afterClose).not.toContain("EdgeDeclared");

    const [row] = await slotOf(stackId, "RELATES_TO");
    const foldedEdge = [...(await folded(stackId)).edges.values()].find(
      (held) => held.from === "alpha" && held.to === "beta" && held.type === "RELATES_TO",
    );
    expect(foldedEdge?.retired).toBe(false);
    expect(foldedEdge?.confidence).toBeCloseTo(Number(row?.confidence), 6);
  });
});

describe.skipIf(skipped)("the backfeed writer revives the identity it names", () => {
  it("revives through the backfeed writer instead of failing with 23505", async () => {
    const stackId = await driver.newStack();
    const propose = () =>
      onStack(stackId, (tx) =>
        consolidateBackfeedProposal(tx, stackId, [
          { name: "Corp", type: "concept", description: null, confidence: 0.5, properties: {} },
        ], []));
    await propose();
    await onStack(stackId, (tx) =>
      tx.execute(sql`update ontology_entities set retired_at = now() where stack_id = ${stackId}`));

    const result = await propose();
    expect(result.entitiesAbsorbed).toBe(1);
    const [row] = await onStack(stackId, (tx) => tx.execute<Slot>(sql`
      select confidence, retired_at is not null as retired from ontology_entities
      where stack_id = ${stackId} and lower(name) = 'corp'`));
    expect(row).toEqual({ confidence: 0.6, retired: false });
  });
});

describe.skipIf(skipped)("identity survives a forget, or the subject forks", () => {
  /**
   * The DISCRIMINATING shape: a stored key that is not the derivation of its own name.
   * MEASURED under the mutant (`loadKnownIdentities` re-gaining `retirementClause()`): the
   * resolver answers `new` with `acme corporation` and the Stack ends with TWO rows —
   * `acme corp` still closed beside it. A `#ctx:` key does NOT discriminate, because a
   * disambiguated mention re-derives its own key and lands on the stored row either way.
   */
  it("writes the STORED key for a subject whose key its name no longer derives", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "origin", nodes: [node("Acme Corporation", { identityKey: "acme corp" })] });
    await forget(stackId, source(stackId, "origin"));

    const resolution = await onStack(stackId, async (tx) => {
      const known = await loadKnownIdentities(tx, stackId);
      return resolveIdentities([{ ref: "m1", name: "Acme Corporation" }], { known })[0];
    });
    expect(resolution?.status).toBe("matched");
    const writtenKey = resolution?.status === "matched" || resolution?.status === "new" ? resolution.identityKey : "";
    expect(writtenKey).toBe("acme corp");

    await onStack(stackId, async (tx) => {
      const documentId = await registerDocumentRow(tx, {
        stackId, source: source(stackId, "second"), body: "second source", title: "second.md",
      });
      await consolidateEntityRows(tx, stackId, documentId, [node("Acme Corporation", { identityKey: writtenKey })]);
    });
    expect(await marks(stackId)).toEqual([{ subject: "acme corp", retired: false }]);
  });
});

describe.skipIf(skipped)("a live chain walks two deep and every read agrees", () => {
  it("walks a live chain two deep and the projection agrees", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, {
      label: "chain",
      nodes: [node("One"), node("Two"), node("Three")],
      edges: [edge("One", "Two", "NEXT"), edge("Two", "Three", "NEXT")],
    });
    const walk = await onStack(stackId, (tx) =>
      traverseGraph(tx, { start: "One", stackId, domain: null, maxDepth: 2, relationshipTypes: null }));
    if (!walk.ok) throw new Error("the walk failed");
    expect(walk.value.steps.map((step) => `${step.from_entity}>${step.to_entity}`)).toEqual(["One>Two", "Two>Three"]);
    expect(walk.value.entityCount).toBe(3);
    const projection = await onStack(stackId, (tx) => projectStack(tx, stackId));
    expect({ entities: projection.entityCount, relationships: projection.relationshipCount })
      .toEqual({ entities: 3, relationships: 2 });
    const graph = await onStack(stackId, (tx) => readStackGraph(tx, { stackId, minConfidence: 0, limit: 50 }));
    expect(graph.ok ? { nodes: graph.value.node_count, edges: graph.value.edge_count } : null)
      .toEqual({ nodes: 3, edges: 2 });
  });
});

describe.skipIf(skipped)("a closed endpoint is neither walked nor counted", () => {
  it("does not walk to, or count, an edge whose endpoint a forget closed", async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, { label: "keep", nodes: [node("Gamma")] });
    await driver.writeDocument(stackId, CORPUS);
    await forget(stackId, source(stackId, CORPUS.label));
    // An attribution-free edge is one `source-forget.ts` can never close (absence is not ownership).
    await onStack(stackId, (tx) => tx.execute(sql`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      select ${stackId}, held.id, gone.id, 'APPROVES'
      from ontology_entities held, ontology_entities gone
      where held.stack_id = ${stackId} and held.identity_key = 'gamma'
        and gone.stack_id = ${stackId} and gone.identity_key = 'alpha'`));

    const walk = await onStack(stackId, (tx) =>
      traverseGraph(tx, { start: "Gamma", stackId, domain: null, maxDepth: 3, relationshipTypes: null }));
    if (!walk.ok) throw new Error("the walk from a live entity failed");
    expect(walk.value.steps).toEqual([]);
    const projection = await onStack(stackId, (tx) => projectStack(tx, stackId));
    expect({ entities: projection.entityCount, relationships: projection.relationshipCount })
      .toEqual({ entities: 1, relationships: 0 });
  });
});
