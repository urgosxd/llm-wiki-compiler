/**
 * @file packages/llmwiki-kg/ts/src/core/lint/engine-graph-live.e2e.ts
 * @description The end-to-end leg of the engine graph slice: seeded entity and relationship ROWS,
 * the change set PRODUCTION projects from them, the committed seam the ingest path calls, and the
 * REAL JEV client on the other end.
 *
 * ## STATUS: EXECUTED ONCE, GREEN — 2026-11-27
 *
 * It ran on 2026-11-27 under Node `v24.21.0` through `pnpm test:engine-e2e`, so the preflight gated
 * it: both cases passed (`Tests 2 passed (2)`, exit `0`), the seam answered `assessed`, and
 * `verdicts.length` and `decisions` were both `1` — ONE billed call. The one-line phase report read
 * 15.8 / 3.8 / 12.9 / 503.4 ms (total 536.0). OBSERVATIONS of one call, never expectations: not even
 * the model id is read or pinned here, and `docs/vendor-integration-tests.md` says what it proves.
 *
 * ## Why this file exists at all
 *
 * The opt-in vendor suite proves the vendor HTTP contract and the single-pair consumer; it feeds
 * hand-written claim literals plus one hardcoded evidence id, so the candidate pair's SHAPE is
 * authored by the test and a projection defect is invisible to it. Here the test authors DATA only
 * — entity rows, relationship rows, and which rows the compile is said to have touched — and
 * production derives the pairs: `graphChangeFromCompile` (`contradiction/changeset.ts:98`) →
 * `relationshipEdgesOnTransaction(tx).edgesFor(change)`
 * (`contradiction/neighbourhood-on-transaction.ts:112`) → `selectCandidatePairs`
 * (`contradiction/candidates.ts:265`) → `assessSemanticConflict` (`semantic/assess.ts:340`) → the
 * client's `decide()`. `fixedEdgeSource` (`contradiction/contradiction-test-fixtures.ts:228`) is
 * deliberately absent: it drops its `change` argument, which is the exact defect under test.
 *
 * ## STRUCTURAL assertions only — the rule that is easiest to violate here
 *
 * No observed vendor value becomes an expectation: no model id, no classification label, no
 * severity band, no sufficiency, no confidence, no token count. Two live runs of the sibling suite
 * differed on sufficiency (0.5 versus 0.52) with everything else identical, which is all the proof
 * needed that such an expectation would be a coin toss dressed as a check. What is pinned instead
 * is `kind` discriminants, pass kinds, counts and the RELATIONSHIPS between counts.
 *
 * ## The client is the real one, wrapped and FORWARDED to (S1, S3)
 *
 * `contradictionRuntime()` — production's own factory (`contradiction-runtime.ts:57`) — builds the
 * runtime, and ONLY its `client` is replaced, by a wrapper that forwards every call to the real one
 * and counts it. A canned double would make every claim below a statement about the fake. That is
 * also why the ONE billed call this suite permits is spent on a real request: the assertion
 * `decisions === 1` means something only if the delegate could have answered.
 *
 * ## The node-spend leg: a zero that is EARNED, not vacuous
 *
 * The corpus seeds three entities with three DISTINCT stored classes — `SERVICE`, `QUEUE`,
 * `BUCKET` — and the change set touches all three. `runNodePass` (`contradiction/evaluate.ts:637`)
 * calls `selectNodeCandidates(input.nodes ?? [], input.change, input.classVocabulary, { maxPairs:
 * deps.config.maxPairs })` (`evaluate.ts:642-647`) — the configured ceiling, which bounds BOTH passes —
 * so `maxPairs` here is the runtime's ceiling, whose unset value is `DEFAULT_MAX_CANDIDATE_PAIRS`
 * (200, `contradiction/candidates.ts:84`); the node
 * candidates come from two places: `nodeNodeCandidates`
 * (`node-candidates.ts:294`), which pairs nodes INSIDE one `groupsByType` group, and
 * `nodeOntologyCandidates` (`node-candidates.ts:323`), which asks whether a stored class is
 * DECLARED. `groupsByType` (`node-candidates.ts:277`) groups by the stored spelling, so three
 * distinct classes are
 * three singleton groups and yield no pair; and the Stack's catalog resolves to the default one,
 * which declares `Role`, `Process`, `Document`, `Policy` and `System` — `normalizeType` upper-cases
 * (`core/ontology-declaration.ts:50`), so `SERVICE`, `QUEUE` and `BUCKET` match none of them and no
 * node-ontology candidate is built. Zero node candidates, therefore zero node spend. The zero is
 * not vacuous because the pair probe measured the SAME code producing six node candidates for
 * declared, shared classes (`contradiction/engine-graph-pair-probe.test.ts`), and because the edge
 * side of this very corpus is asserted to carry one pairable pair: the shape that produces pairs is
 * present, it simply has no node pair to produce.
 *
 * ## The error taxonomy this suite is the FIRST caller of
 *
 * `assessCommittedContradictions` swallows every throw into
 * `{kind:"not-assessed", reason:"assessment-failed", detail}` (`semantic-contradiction.ts:654-656`),
 * so `kind === "assessed"` is asserted FIRST and an unassessed run fails with an `Error` naming
 * BOTH the integration and the classified failure class. `classifyVendorFailure` has no production
 * caller today (`core/jev/classify-vendor-failure.ts:144`); this suite is its first, and the API key
 * value is passed as a secret so it is redacted out of any cause text.
 *
 * ## Per-phase wall time is REPORTED, and was OBSERVED once on 2026-11-27
 *
 * The four phases — adoption, schema probe, seed, one billed call — are timed separately with
 * `performance.now()` and printed on ONE line, so a slow seed can never be read as a slow vendor.
 * That run printed 15.8 / 3.8 / 12.9 / 503.4 ms (total 536.0): one call's figures, not a budget.
 * The container itself starts in `globalSetup` before collection, so no Docker start is timed here.
 *
 * ## One environment hazard, kept closed by the import graph
 *
 * `core/extraction-provider-env.ts` DELETES both variables (`:54-55`). Nothing imported here reaches
 * it, and nothing here imports it: the vendor preflight scans `packages/llmwiki-kg/ts/vendor/**`
 * only, so this suite's key survives on the strength of its own imports. Keep it that way.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createTransactionRunner } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { kgAxisStack } from "../../testing/kg-axis-suite.js";
import type { EntityRow, KgAxisFixture, RelationshipTriple } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { loadStackCatalog } from "../catalog/stack-catalog.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS, selectCandidatePairs } from "../contradiction/candidates.js";
import type { CandidateSelection } from "../contradiction/candidates.js";
import { graphChangeFromCompile } from "../contradiction/changeset.js";
import { relationshipEdgesOnTransaction } from "../contradiction/neighbourhood-on-transaction.js";
import { selectNodeCandidates } from "../contradiction/node-candidates.js";
import type { GraphNode, NodeCandidateSelection } from "../contradiction/node-candidates.js";
import type { GraphChange } from "../contradiction/types.js";
import { classifyVendorFailure } from "../jev/classify-vendor-failure.js";
import type { VendorFailure } from "../jev/classify-vendor-failure.js";
import type { JevDecisionClient } from "../jev/types.js";
import { contradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import type { ContradictionVerdictInput } from "./contradiction-verdict-store.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import type { ContradictionAssessment, ContradictionNotAssessed } from "./semantic-contradiction.js";

/** The integration this suite's failure message must name. */
const INTEGRATION = "TypeSafe System One (JEV) decision calls";

/** The predicate both seeded rows carry: one subject, one type, two different objects. */
const PREDICATE = "DEPENDS_ON";

/** The subject's stored class: the first class the default catalog does NOT declare. */
const SUBJECT_TYPE = "SERVICE";

/** The first object's stored class: distinct from the subject's, and undeclared too. */
const FIRST_OBJECT_TYPE = "QUEUE";

/** The second object's stored class: distinct from both, and undeclared too. */
const SECOND_OBJECT_TYPE = "BUCKET";

/** The row both seeded edges leave: the entity the compile is said to have written. */
const SUBJECT_ROW: EntityRow = { name: "billing service", type: SUBJECT_TYPE };

/** The two rows the edges point at, one per undeclared class. */
const OBJECT_ROWS: readonly EntityRow[] = [
  { name: "settlement queue", type: FIRST_OBJECT_TYPE },
  { name: "archive bucket", type: SECOND_OBJECT_TYPE },
];

/**
 * The three rows the corpus stores: one entity per class.
 *
 * Distinct classes are what make the node pass empty, so the shape is the assertion: the same
 * three rows with one class for all of them would yield three `node-node` pairs.
 */
const LIVE_ROWS: readonly EntityRow[] = [SUBJECT_ROW, ...OBJECT_ROWS];

/** The two rows leaving the subject toward the two objects: the collision an EDGE pair needs. */
const LIVE_TRIPLES: readonly RelationshipTriple[] = [
  [PREDICATE, 0, 1],
  [PREDICATE, 0, 2],
];

/** How many pairs this corpus can produce: one edge pair, and no node pair (see the header). */
const EXPECTED_BILLED_PAIRS = 1;

/** A decision client that forwards every call to a real one, and counts what passed through. */
interface RecordedClient {
  /** The client the runtime is built with; every `decide()` it takes is counted first. */
  readonly client: JevDecisionClient;
  /** How many `decide()` calls reached the delegate so far. */
  readonly calls: () => number;
  /** The classified failure of the first call that threw, once one has. */
  readonly failure: () => VendorFailure | undefined;
}

/** The real runtime, plus the counter wrapped around its client. */
interface RecordingRuntime {
  /** The runtime `assessCommittedContradictions` receives, identical but for its client. */
  readonly runtime: ContradictionRuntime;
  /** The counter and the classified failure, read by the case after the seam returns. */
  readonly recorded: RecordedClient;
}

/** One corpus: everything the seeded rows project into, before any client exists. */
interface LiveSeed {
  /** The Stack the rows were stored on, which the candidate key carries. */
  readonly stackId: string;
  /** The row ids, keyed by the name each row was stored under. */
  readonly ids: ReadonlyMap<string, string>;
  /** The subject both edges leave, and the compile's touched row. */
  readonly subject: string;
  /** The two object rows the edges point at, in stored order. */
  readonly objects: readonly string[];
  /** The two relationship row ids, in stored order. */
  readonly written: readonly string[];
  /** The rows projected exactly as the engine's node pass receives them. */
  readonly nodes: readonly GraphNode[];
  /** The change set `graphChangeFromCompile` projected from these rows. */
  readonly change: GraphChange;
}

/** One billed run's figures: what the seam answered, what it cost and what each phase took. */
interface LiveMeasurement {
  /** The corpus the run was made over. */
  readonly seed: LiveSeed;
  /** What the committed seam returned: the findings, or the reason there are none. */
  readonly assessment: ContradictionAssessment;
  /** How many `decide()` calls reached the real client. */
  readonly decisions: number;
  /** The classified failure of the first call that threw, when one did. */
  readonly clientFailure: VendorFailure | undefined;
  /** The four phases, measured separately so they are never conflated. */
  readonly phases: PhaseDurations;
}

/** The four measured phases, in milliseconds. */
interface PhaseDurations {
  /** This worker's first statement against the run's database. */
  readonly adoptionMs: number;
  /** One statement that cannot answer without the migrated schema. */
  readonly schemaMs: number;
  /** Storing the rows, resolving the catalog and projecting the change set. */
  readonly seedMs: number;
  /** The committed seam, which is ONE billed decision. */
  readonly billedMs: number;
}

/** What the unbilled node leg selected, so the zero is asserted beside the non-zero it contrasts. */
interface NodeSelectionMeasurement {
  /** How many entities the change set named; all three have to be touched to be paired at all. */
  readonly touched: number;
  /** The node candidates `runNodePass` would receive, with the cap it applies. */
  readonly nodes: NodeCandidateSelection;
  /** The edge candidates the same change set produces, which must NOT be empty. */
  readonly edges: CandidateSelection;
}

/**
 * Wrap a decision client so every call is counted, and every failure is classified, before it is
 * delegated. Nothing is answered here: the delegate is the real client.
 *
 * @param inner - The client every counted call is forwarded to, unchanged.
 * @param secrets - Credential values that must not survive into a classified message.
 * @returns The wrapper, its call count, and the first classified failure.
 */
function recordingDecisionClient(
  inner: JevDecisionClient,
  secrets: readonly string[],
): RecordedClient {
  let calls = 0;
  let failure: VendorFailure | undefined;
  const client: JevDecisionClient = {
    decide: async (request) => {
      calls += 1;
      try {
        return await inner.decide(request);
      } catch (error) {
        // Classified HERE because the seam below swallows throws: by the time it answers
        // `not-assessed`, the only thing left of the vendor's failure is this remembered class.
        failure ??= classifyVendorFailure(error, secrets);
        throw error;
      }
    },
  };
  return { client, calls: () => calls, failure: () => failure };
}

/**
 * Build the runtime production builds, then replace ONLY its client.
 *
 * The env is `process.env`, which is what the deployment's own wiring reads: the preflight has
 * already refused an absent key or switch, so an `undefined` runtime here is a REAL failure to
 * report rather than a reason to skip.
 *
 * @returns The runtime, and the counter wrapped around the real client it was built with.
 * @throws {Error} When the runtime is unconfigured, because this run cannot prove anything without it.
 */
function recordingRuntime(): RecordingRuntime {
  const real = contradictionRuntime();
  if (real === undefined) {
    throw new Error(
      `the contradiction runtime is unconfigured: ${INTEGRATION} need TYPESAFE_API_KEY and ` +
        "LLMWIKI_CONTRADICTION_ENGINE=1 in this shell",
    );
  }
  const secrets = [process.env["TYPESAFE_API_KEY"] ?? ""];
  const recorded = recordingDecisionClient(real.client, secrets);
  return { runtime: { ...real, client: recorded.client }, recorded };
}

/**
 * Project the seeded row ids into the `GraphNode` values the node pass receives.
 *
 * @param stackId - The Stack the rows were written into.
 * @param ids - The row ids, keyed by stored name.
 * @returns One node per seeded row, carrying the STORED class spelling verbatim.
 */
function storedNodes(
  stackId: string,
  ids: ReadonlyMap<string, string>,
): readonly GraphNode[] {
  return LIVE_ROWS.map((row) => {
    const id = ids.get(row.name);
    if (id === undefined) throw new Error(`the live corpus stored no "${row.name}"`);
    return { id, stackId, name: row.name, type: row.type ?? "" };
  });
}

/** The subject and its two objects, resolved from the ids the fixture minted. */
interface LiveCorpus {
  /** The subject both edges leave. */
  readonly subject: string;
  /** The two objects the edges point at, in stored order. */
  readonly objects: readonly string[];
}

/**
 * Resolve the subject and the two objects, refusing a corpus that stored fewer than three rows.
 *
 * A short population is refused rather than defaulted: an `undefined` id would make the node
 * case vacuous, because a corpus of two rows cannot produce a pair either way.
 *
 * @param ids - The row ids, keyed by stored name.
 * @returns The subject and the two objects.
 */
function corpusOf(ids: ReadonlyMap<string, string>): LiveCorpus {
  const subject = ids.get(SUBJECT_ROW.name);
  if (subject === undefined) throw new Error(`the live corpus stored no "${SUBJECT_ROW.name}"`);
  const objects: string[] = [];
  for (const row of OBJECT_ROWS) {
    const id = ids.get(row.name);
    if (id === undefined) throw new Error(`the live corpus stored no "${row.name}"`);
    objects.push(id);
  }
  return { subject, objects };
}

/**
 * Store the corpus and project the change set the compile seam would have reported.
 *
 * The change set names EVERY seeded row as touched, because the node pass pairs only touched
 * entities: naming one row would measure retrieval instead of the pair count. It is built by
 * production's own `graphChangeFromCompile` rather than hand-written, because `prepareIngest` is
 * module-private and that projection is the last production step before the seam under test.
 *
 * @param stack - The Stack to seed.
 * @returns The ids, the two row ids, the projected nodes and the change set.
 */
async function seedLiveStack(stack: KgAxisFixture): Promise<LiveSeed> {
  const ids = await stack.namedEntities(LIVE_ROWS);
  const corpus = corpusOf(ids);
  const written = await stack.relationships([corpus.subject, ...corpus.objects], LIVE_TRIPLES);
  const change = graphChangeFromCompile(
    { entityIds: ids, writtenRelationships: written.length },
    stack.stackId,
  );
  return {
    stackId: stack.stackId,
    ids,
    subject: corpus.subject,
    objects: corpus.objects,
    written,
    nodes: storedNodes(stack.stackId, ids),
    change,
  };
}

/** Time this worker's first statement against the run's database: the ADOPTION half of the run. */
async function adoptedDatabase(client: Sql): Promise<number> {
  const startedAt = performance.now();
  await client`select 1`;
  return performance.now() - startedAt;
}

/** Time one statement that cannot answer unless the per-run database carries the migrated schema. */
async function verifiedSchema(client: Sql): Promise<number> {
  const startedAt = performance.now();
  await client`
    select count(*)::int as tables from information_schema.tables
    where table_name = 'ontology_relationships'`;
  return performance.now() - startedAt;
}

/**
 * Print the four phases on one line, so a slow seed can never be misread as a slow vendor call.
 *
 * @param phases - What each phase measured.
 */
function reportPhases(phases: PhaseDurations): void {
  const total =
    phases.adoptionMs + phases.schemaMs + phases.seedMs + phases.billedMs;
  console.info(
    `engine-graph-live e2e phases (ms): adoption=${phases.adoptionMs.toFixed(1)} ` +
      `schema=${phases.schemaMs.toFixed(1)} seed=${phases.seedMs.toFixed(1)} ` +
      `billed=${phases.billedMs.toFixed(1)} total=${total.toFixed(1)}`,
  );
}

/**
 * Seed the corpus, then assess it through the committed seam with the real client.
 *
 * The catalog is the Stack's own resolution, which is the value production passes as
 * `prepared.catalog` (`routes/ingest/compile-chunks.ts:465`), and `run` is the same transaction
 * contract the route passes (`createTransactionRunner`). Nothing is written: the seam returns the
 * findings, and persisting them is a caller's job.
 *
 * @param slug - The Stack's own slug, so no two cases share a population.
 * @returns The corpus, the seam's answer, the decision count and the four phase times.
 */
async function measureLiveAssessment(slug: string): Promise<LiveMeasurement> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const adoptionMs = await adoptedDatabase(client);
    const schemaMs = await verifiedSchema(client);
    const stack = await kgAxisStack(client, slug);
    const { runtime, recorded } = recordingRuntime();
    const seedStartedAt = performance.now();
    const seed = await seedLiveStack(stack);
    const vocabulary = await loadStackCatalog(stack.db, stack.stackId);
    const seedMs = performance.now() - seedStartedAt;
    const billedStartedAt = performance.now();
    const assessment = await assessCommittedContradictions(seed.change, {
      run: createTransactionRunner(stack.db),
      runtime,
      classVocabulary: vocabulary.catalog,
    });
    const billedMs = performance.now() - billedStartedAt;
    const phases = { adoptionMs, schemaMs, seedMs, billedMs };
    reportPhases(phases);
    return {
      seed,
      assessment,
      decisions: recorded.calls(),
      clientFailure: recorded.failure(),
      phases,
    };
  });
}

/**
 * Seed the same corpus, then select the node candidates the node pass would receive.
 *
 * `selectNodeCandidates` is called with three arguments and NO options, exactly as `runNodePass`
 * calls it (`contradiction/evaluate.ts:629-633`), so the cap that answers is the default one.
 *
 * @param slug - The Stack's own slug.
 * @returns The touched count, the node selection and the edge selection over one change set.
 */
async function measureNodeSelection(slug: string): Promise<NodeSelectionMeasurement> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stack = await kgAxisStack(client, slug);
    const seed = await seedLiveStack(stack);
    const vocabulary = await loadStackCatalog(stack.db, stack.stackId);
    const edges = await relationshipEdgesOnTransaction(stack.db).edgesFor(seed.change);
    return {
      touched: seed.change.touchedEntityIds.length,
      nodes: selectNodeCandidates(seed.nodes, seed.change, vocabulary.catalog),
      edges: selectCandidatePairs(edges, seed.change),
    };
  });
}

/**
 * The failure an unassessed run raises: both the integration AND the classified class, never the key.
 *
 * @param outcome - What the seam reported instead of an assessment.
 * @param measured - The run, for the failure its client wrapper remembered.
 * @returns The error the case throws, so a broken wrapper cannot read as a clean pass.
 */
function refusedAssessment(
  outcome: ContradictionNotAssessed,
  measured: LiveMeasurement,
): Error {
  const cause =
    measured.clientFailure === undefined
      ? `no client call failed (class=other); detail=${outcome.detail ?? "none"}`
      : measured.clientFailure.message;
  return new Error(
    `the committed assessment did not run: ${INTEGRATION} — reason=${outcome.reason}; ${cause}`,
  );
}

/** How many verdicts the severity gate kept, which must equal the findings it produced. */
function keptVerdicts(assessment: ContradictionAssessment): number {
  return assessment.kind === "assessed"
    ? assessment.verdicts.filter((verdict) => verdict.becameFinding).length
    : 0;
}

/** The candidate key production derives for this corpus, from the ids it minted. */
function expectedCandidateKey(seed: LiveSeed): string {
  const objects = [...seed.objects].sort();
  return `${seed.stackId}|${seed.subject}|${PREDICATE}|${objects.join("|")}`;
}

/**
 * Assert what one billed run must have produced, on structure and counts only.
 *
 * ASSERTED FIRST, and the order is the point: `assessCommittedContradictions` swallows EVERY throw
 * into `{kind:"not-assessed", reason:"assessment-failed"}` (`:654-656`), so a broken wrapper would
 * otherwise leave the rest of this function reading as a clean pass over a run that never happened.
 *
 * @param measured - The run: its corpus, the seam's answer, and how many calls reached the client.
 */
function assertSeamOutcome(measured: LiveMeasurement): void {
  const { assessment } = measured;
  if (assessment.kind !== "assessed") throw refusedAssessment(assessment, measured);
  expect(assessment.kind).toBe("assessed");
  // Nothing was dropped and nothing was settled without a request, so every admitted pair was
  // BILLED. The seam does not expose a kept-node-candidate count, which is why the node zero is
  // earned by construction and asserted in the second case.
  expect(assessment.truncated).toBe(0);
  expect(assessment.suppressed).toBe(0);
  expect(assessment.verdicts.length).toBe(EXPECTED_BILLED_PAIRS);
  expect(measured.decisions).toBe(EXPECTED_BILLED_PAIRS);
  // A relationship between counts, never a value: one verdict per finding, and no more.
  expect(assessment.findings.length).toBe(keptVerdicts(assessment));
  assertVerdict(assessment.verdicts[0], measured.seed);
}

/**
 * Assert the one verdict's pass kind and candidate key: both are properties of the GRAPH.
 *
 * @param verdict - The billed evaluation to check, or `undefined` when none was recorded.
 * @param seed - The corpus, which supplies the key production derives.
 */
function assertVerdict(
  verdict: ContradictionVerdictInput | undefined,
  seed: LiveSeed,
): void {
  if (verdict === undefined) throw new Error("the assessment recorded no verdict to inspect");
  expect(verdict.kind).toBe("edge-pair");
  expect(verdict.candidateKey).toBe(expectedCandidateKey(seed));
  expect(verdict.becameFinding).toBe(verdict.findingId !== null);
}

describe("engine graph end-to-end — the committed seam against the real client", () => {
  it("assesses the seeded change set through the seam with the real client", async () => {
    assertSeamOutcome(await measureLiveAssessment("engine-graph-live-e2e"));
  });

  // The node zero, and why it is EARNED rather than vacuous: three touched entities of three
  // DISTINCT classes give `groupsByType` (`node-candidates.ts:279`) three singleton groups, so
  // `nodeNodeCandidates` (`:296`) pairs nothing, and no class is declared by the Stack's catalog,
  // so `nodeOntologyCandidates` (`:325`) builds nothing either. The edge side of
  // the same corpus is asserted NON-zero in the same case: the pairable shape exists, it simply has
  // no node pair to offer. The probe measured the other direction over this same code.
  it("selects no node candidate from three classes the Stack does not declare", async () => {
    const measured = await measureNodeSelection("engine-graph-live-e2e-nodes");
    // All three rows are touched: a change naming one of them would measure retrieval, not pairing.
    expect(measured.touched).toBe(LIVE_ROWS.length);
    expect(measured.nodes.totalCandidates).toBe(0);
    expect(measured.nodes.candidates).toEqual([]);
    // The cap that answered is the default one, never one this case chose (S3: the configured pair
    // ceiling bounds BOTH passes, so the number here is the runtime ceiling, which is the single
    // house default `DEFAULT_MAX_CANDIDATE_PAIRS` for an unset variable).
    expect(measured.nodes.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(measured.edges.totalCandidates).toBe(EXPECTED_BILLED_PAIRS);
  });
});
