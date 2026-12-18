/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/engine-graph-pair-probe.test.ts
 * @description The go/no-go probe (S1-S3): do seeded entity and relationship ROWS yield at least
 * one candidate pair through PRODUCTION retrieval, after `selectCandidatePairs`'s `touchedEntityIds`
 * filter — and how much would the NODE side spend on top of a configured edge cap?
 *
 * Two cases pin the two directions of that filter over the same seed: the change that touches the
 * shared subject is ADMITTED (two edges, one pair), and the change that touches an entity no edge
 * reaches is REJECTED (no edge, no pair). One direction alone would leave a filter that returns
 * everything indistinguishable from one that returns what it should.
 *
 * ## What this probe answers, and where it deliberately stops
 *
 * It stops at the pair list. Nothing here is billable and nothing here opens a socket: no JEV client
 * is imported or constructed, `assessSemanticConflict`, `assessNodeCandidates`, `runNodePass`,
 * `runContradictionEngine` and `assessCommittedContradictions` are never called. The question is
 * whether the projection admits pairs and what the node pass would cost for them, so the answer
 * costs nothing — the end-to-end design changes before a billed call is ever spent.
 *
 * ## Why the seed is shaped the way it is
 *
 * Two merely INCIDENT edges are not a pair. `candidatesWithin` (`candidates.ts:182`) groups by
 * `(fromEntityId, type)` and keeps only the ordering where the two `toEntityId` values differ
 * (`candidates.ts:190`), so a pair needs two edges of ONE type leaving ONE subject toward two
 * objects. The seed writes exactly that collision SHAPE, and the change set touches only the shared
 * subject, so the pair is admitted THROUGH `touchedEntityIds` (`candidates.ts:270`) rather than
 * around it.
 *
 * ## Why `graphChangeFromCompile` is the entry point (S2)
 *
 * The change is built by production code from the rows this test seeded, because `prepareIngest`
 * (`routes/ingest/compile-chunks.ts:802`) is module-private and the full ingest path is not
 * drivable. That projection (`changeset.ts:98`) is the last production step before the committed
 * seam, so the seam stays under test instead of being bypassed with a hand-written `GraphChange`.
 */
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import {
  SERVICE_ROWS,
  kgAxisStack,
  type EntityRow,
  type KgAxisFixture,
  type RelationshipTriple,
} from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { loadStackCatalog } from "../catalog/stack-catalog.js";
import type { JevDecisionClient } from "../jev/types.js";
import { selectCandidatePairs, type CandidateSelection } from "./candidates.js";
import { graphChangeFromCompile } from "./changeset.js";
import { relationshipEdgesOnTransaction } from "./neighbourhood-on-transaction.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import { selectNodeCandidates, type GraphNode } from "./node-candidates.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/**
 * The four rows every case seeds: `SERVICE_ROWS` and the fourth service no edge reaches.
 *
 * The outsider is not padding. Without a stored entity that EXISTS and is touched while no row is
 * incident to it, the rejecting direction of the filter cannot be measured at all.
 */
const PROBE_ROWS: readonly EntityRow[] = [...SERVICE_ROWS, { name: "service d", type: "SERVICE" }];

/** What one case seeded and measured: the entity ids, the two rows, and the change set built from them. */
interface ProbeSeed {
  /** The four entity ids, in stored order: subject, two objects, then the outsider. */
  readonly ids: readonly [string, string, string, string];
  /** The ids of the two `DEPENDS_ON` rows. */
  readonly written: readonly string[];
  /** The change set `graphChangeFromCompile` projected from whichever entity `touched` names. */
  readonly change: GraphChange;
}

/**
 * Seed four services and the two rows that leave the first one, then project the change set.
 *
 * Both cases measure these same rows and differ ONLY in `touched`: `subject` names the entity both
 * rows leave from, `outsider` names the fourth service neither row mentions. A short population is
 * refused rather than defaulted, because an `undefined` id would make the rejecting case vacuous.
 *
 * @param stack - The Stack to seed.
 * @param touched - Which stored entity the compile's change set names.
 * @returns The ids, the row ids and the projected change set.
 */
async function seedProbeStack(
  stack: KgAxisFixture,
  touched: "subject" | "outsider",
): Promise<ProbeSeed> {
  const [subject, firstObject, secondObject, outsider] = await stack.entities(PROBE_ROWS);
  if (
    subject === undefined ||
    firstObject === undefined ||
    secondObject === undefined ||
    outsider === undefined
  ) {
    throw new Error("the probe fixture stored fewer than four service entities");
  }
  const ids = [subject, firstObject, secondObject, outsider] as const;
  const written = await stack.relationships(ids, [
    ["DEPENDS_ON", 0, 1],
    ["DEPENDS_ON", 0, 2],
  ]);
  const touchedId = touched === "subject" ? subject : outsider;
  const change = graphChangeFromCompile(
    { entityIds: new Map([["touched", touchedId]]), writtenRelationships: written.length },
    stack.stackId,
  );
  return { ids, written, change };
}

/** What one probe case retrieved and selected, so a case body is the figures it pins and nothing else. */
interface ProbeMeasurement {
  /** The Stack the rows were stored on, which the candidate key carries. */
  readonly stackId: string;
  /** The seed the case measured. */
  readonly seed: ProbeSeed;
  /** The edges production retrieval answered for that change set. */
  readonly edges: readonly RelationshipEdge[];
  /** What `selectCandidatePairs` selected from those edges under the default cap. */
  readonly selection: CandidateSelection;
}

/**
 * Seed the probe's rows on a Stack of its own, then retrieve and select the way production does.
 *
 * The wiring lives here rather than inside a case for a reason: the two directions of the filter
 * differ in ONE argument, and a body that also opened a connection and ran three awaits would bury
 * that difference under scaffolding instead of stating it.
 *
 * @param slug - The Stack's own slug, so no two cases share a population.
 * @param touched - Which stored entity the compile's change set names.
 * @returns The Stack id, the seed, the retrieved edges and the selection.
 */
async function measureProbe(
  slug: string,
  touched: "subject" | "outsider",
): Promise<ProbeMeasurement> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stack = await kgAxisStack(client, slug);
    const seed = await seedProbeStack(stack, touched);
    const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change);
    return {
      stackId: stack.stackId,
      seed,
      edges,
      selection: selectCandidatePairs(edges, seed.change),
    };
  });
}

/** The stored class spelling the spend case seeds; the default catalog declares it. */
const POLICY_TYPE = "Policy";

/** Three entities of ONE declared class, so every two of them are a comparable pair. */
const POLICY_NAMES = ["policy a", "policy b", "policy c"] as const;

/** The entity rows those three names become: one class, three subjects. */
const POLICY_ROWS: readonly EntityRow[] = POLICY_NAMES.map((name) => ({
  name,
  type: POLICY_TYPE,
}));

/** The two `DEPENDS_ON` rows leaving the first policy: the collision shape an EDGE pair needs. */
const POLICY_TRIPLES: readonly RelationshipTriple[] = [
  ["DEPENDS_ON", 0, 1],
  ["DEPENDS_ON", 0, 2],
];

/** What the spend case seeded: the nodes the node pass would receive, and the change set. */
interface NodeSpendSeed {
  /** The rows projected exactly as the engine's node pass expects them. */
  readonly nodes: readonly GraphNode[];
  /** The change set that names all three nodes as touched. */
  readonly change: GraphChange;
}

/**
 * Project the three seeded rows into the `GraphNode` values the node pass would receive.
 *
 * `type` is the STORED spelling, verbatim: `selectNodeCandidates` groups by it and resolves it
 * against the catalog's declaration, so normalising it here would hide the resolution under test.
 *
 * @param stackId - The Stack the rows were written into.
 * @param ids - The entity ids, in stored order.
 * @returns One node per seeded row.
 */
function policyNodes(stackId: string, ids: readonly string[]): readonly GraphNode[] {
  return POLICY_NAMES.map((name, index) => {
    const id = ids[index];
    if (id === undefined) throw new Error(`the spend fixture stored no ${name}`);
    return { id, stackId, name, type: POLICY_TYPE };
  });
}

/**
 * Seed three declared-class entities and the two rows leaving the first, then project the change set.
 *
 * All three entities are named by the change set, because the node pass pairs only TOUCHED nodes: a
 * change naming one of them would measure retrieval instead of the pair count.
 *
 * @param stack - The Stack to seed.
 * @returns The projected nodes and the change set built from the rows.
 */
async function seedNodeSpendStack(stack: KgAxisFixture): Promise<NodeSpendSeed> {
  const ids = await stack.entities(POLICY_ROWS);
  const nodes = policyNodes(stack.stackId, ids);
  const written = await stack.relationships(ids, POLICY_TRIPLES);
  const change = graphChangeFromCompile(
    {
      entityIds: new Map(nodes.map((node) => [node.name, node.id])),
      writtenRelationships: written.length,
    },
    stack.stackId,
  );
  return { nodes, change };
}

/** A decision client that REFUSES: nothing measured here may spend a decision. */
const REFUSING_CLIENT: JevDecisionClient = {
  decide: () => {
    throw new Error("the node-spend probe must never make a decision");
  },
};

/** A delegating decision client, plus the count of what passed through it. */
interface RecordingClient {
  /** The client a caller would use; every call through it is counted first. */
  readonly client: JevDecisionClient;
  /** How many `decide()` calls reached the delegate. */
  readonly calls: number;
}

/**
 * Wrap a decision client so every call is counted before it is delegated.
 *
 * Delegation rather than a canned answer is the point: a counter over a client that could never
 * answer would only prove the double was hollow. The delegate here REFUSES, so a billing site this
 * probe must not reach fails the case loudly instead of being counted as a quiet zero.
 *
 * @param inner - The client every counted call is delegated to.
 * @returns The counting client and the live count.
 */
function recordingClient(inner: JevDecisionClient): RecordingClient {
  const state = { calls: 0 };
  return {
    client: {
      decide: (request) => {
        state.calls += 1;
        return inner.decide(request);
      },
    },
    get calls() {
      return state.calls;
    },
  };
}

/** The figures the spend case pins: the node pre-cap count, what the caps kept, and the decisions. */
interface NodeSpend {
  /** How many node candidates existed BEFORE any cap. */
  readonly nodePreCap: number;
  /** How many the default node cap kept. */
  readonly nodeKept: number;
  /** The node cap that was applied. */
  readonly nodeMaxPairs: number;
  /** The cap the EDGE side was given. */
  readonly edgeMaxPairs: number;
  /** How many edge candidates that cap kept. */
  readonly edgeKept: number;
  /** How many `decide()` calls the whole measured body made. */
  readonly decisions: number;
}

/**
 * Measure what the node pass WOULD hand to the classifier for three declared-class entities.
 *
 * `selectNodeCandidates` is called with three arguments and NO `options`, so the cap that answers is
 * the module's own default `DEFAULT_MAX_CANDIDATE_PAIRS` and not one this case chose. That is no
 * longer what `runNodePass` does — it passes the configured pair ceiling, which bounds BOTH
 * passes — so this helper measures the module default, and the engine's wiring is pinned in
 * `pair-cap-both-passes.test.ts`. The vocabulary is the Stack's own resolution, the same value
 * `prepareIngest` passes as `prepared.catalog` (`compile-chunks.ts:465`).
 *
 * @param slug - The Stack's own slug.
 * @returns The pre-cap count, what the caps kept, and the measured decision count.
 */
async function measureNodeSpend(slug: string): Promise<NodeSpend> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const recorded = recordingClient(REFUSING_CLIENT);
    const stack = await kgAxisStack(client, slug);
    const seed = await seedNodeSpendStack(stack);
    const vocabulary = await loadStackCatalog(stack.db, stack.stackId);
    const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change);
    const nodes = selectNodeCandidates(seed.nodes, seed.change, vocabulary.catalog);
    const capped = selectCandidatePairs(edges, seed.change, { maxPairs: 1 });
    return {
      nodePreCap: nodes.totalCandidates,
      nodeKept: nodes.candidates.length,
      nodeMaxPairs: nodes.maxPairs,
      edgeMaxPairs: capped.maxPairs,
      edgeKept: capped.candidates.length,
      decisions: recorded.calls,
    };
  });
}

describe("engine graph pair probe — do seeded rows reach the classifier's pair list?", () => {
  it("admits one candidate pair from two rows sharing a subject and a type", async () => {
    const { stackId, seed, edges, selection } = await measureProbe("engine-graph-pair-probe", "subject");
    // The change set names the shared subject alone, so both edges had to pass the filter.
    expect(seed.change.touchedEntityIds).toEqual([seed.ids[0]]);
    expect(seed.written.length).toBe(2);
    expect(edges.length).toBe(2);
    expect(selection.totalCandidates).toBe(1);
    expect(selection.candidates.length).toBe(1);
    const candidate = selection.candidates[0];
    expect([candidate?.touchedEdge.id, candidate?.peerEdge.id].sort()).toEqual([...seed.written].sort());
    expect([candidate?.touchedEdge.toEntityId, candidate?.peerEdge.toEntityId].sort()).toEqual(
      [seed.ids[1], seed.ids[2]].sort(),
    );
    expect(candidate?.touchedEdge.fromEntityId).toBe(seed.ids[0]);
    expect(candidate?.key).toBe(
      `${stackId}|${seed.ids[0]}|DEPENDS_ON|${[seed.ids[1], seed.ids[2]].sort().join("|")}`,
    );
  });

  it("admits nothing when the change touches an entity no edge reaches (S1)", async () => {
    const { seed, edges, selection } = await measureProbe("engine-graph-pair-probe-negative", "outsider");
    // The two rows exist and carry the pairable shape, yet neither is incident to the touched
    // entity, so retrieval's own scoping answers no edge and nothing can pair.
    expect(seed.written.length).toBe(2);
    expect(seed.change.touchedEntityIds).toEqual([seed.ids[3]]);
    expect(edges.length).toBe(0);
    expect(selection.totalCandidates).toBe(0);
    expect(selection.candidates.length).toBe(0);
  });

  it("measures three spendable node candidates and no decision against a cap of one edge pair", async () => {
    const spend = await measureNodeSpend("engine-graph-node-spend");
    // 3 node-ontology pairs (one per node whose class the catalog declares), counted BEFORE the
    // cap; the node-node family that added C(3,2) = 3 pairs was removed (`odd/tasks/node-pass-cull.md`
    // S1).
    expect(spend.nodePreCap).toBe(3);
    // DEFAULT_MAX_CANDIDATE_PAIRS is 200, so the default cap does not bite at this size: all 3 are
    // spendable.
    expect(spend.nodeKept).toBe(3);
    expect(spend.nodeMaxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    // `maxPairs: 1` is what LLMWIKI_CONTRADICTION_MAX_PAIRS=1 hands the EDGE pass: one edge pair is
    // kept. The node figures above are the module default and NOT what that configuration selects:
    // the engine threads the same ceiling into the node pass, so production keeps ONE node pair
    // under that setting (`pair-cap-both-passes.test.ts`).
    expect(spend.edgeMaxPairs).toBe(1);
    expect(spend.edgeKept).toBe(1);
    // The MECHANICAL reason the spend is zero, and it is NOT "the double ran out of scripted steps":
    // this probe stops at the pair list, so `runNodePass` is never entered, and
    // `selectNodeCandidates` is pure — computing the pre-cap count engages no client at all. In
    // production those same 3 node candidates each become one `decide()` call under the default
    // ceiling: that is finding F2, since FIXED — the configured cap now bounds the node pass too.
    expect(spend.decisions).toBe(0);
  });
});
