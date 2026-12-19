/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.ts
 * @description The edges, change sets, edge sources and vendor answers the engine's
 * suite shares, so one fixture change is made once and drift between copies is
 * impossible.
 *
 * The ingest suites also share the document prose they compile and the two extraction answers built
 * over it, so their fixture values cannot drift either.
 *
 * WHY THIS MODULE EXISTS. Five files need the same three things: a functional collision
 * (one subject, one predicate, two different objects), a change set that touches one of
 * its entities, and a scripted vendor answer to replay. Spelled out per file, a change
 * to any of them had to be made five times and every copy still passed against itself,
 * so a disagreement between them was invisible — the same reasoning that produced
 * `core/semantic/semantic-test-fixtures.ts`.
 *
 * Fixtures only. Nothing here is imported by a non-test module, nothing here asserts
 * anything, and nothing here reaches a vendor: every answer is wire-shaped data for
 * `ScriptedJevClient`.
 */

import { choiceAnswer, noulAnswer, scriptedJevClient, vendorResponse } from "../jev/doubles.js";
import type { JevScriptStep } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { SemanticClassification, SemanticConflictAssessment } from "../semantic/types.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import type { ContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import type { EngineRunResult } from "./evaluate.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import type { GraphNode } from "./node-candidates.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/** The stack every fixture writes into, so two fixtures never cross stacks by accident. */
export const FIXTURE_STACK = "stack-1";

/** The model id every fixture request carries; no test resolves it to anything. */
export const FIXTURE_MODEL = "jev-test";

/**
 * The prose of the document every contradiction ingest fixture compiles.
 *
 * It names two retention-ish policies in one sentence so the extraction answer below has two
 * `cita` objects to disagree about; nothing else in the suite reads it.
 */
export const FIXTURE_BODY =
  "El runbook cita la política de retención y también la política de borrado.";

/**
 * A credential-shaped value that is not a credential: nothing in the suite spends it, it only
 * satisfies the environment door that refuses to open on a missing key.
 */
export const FIXTURE_CREDENTIAL = "test-key-not-a-credential";

/** The subject the collision fixtures are about. */
const SUBJECT = "ent-ada";

/**
 * One edge from the compile's neighbourhood.
 *
 * @param id - The relationship row id.
 * @param type - The predicate.
 * @param toEntityId - The object entity's row id.
 * @param fromEntityId - The subject, defaulting to the collision fixture's subject.
 * @returns The edge.
 */
export function fixtureEdge(
  id: string,
  type: string,
  toEntityId: string,
  fromEntityId: string = SUBJECT,
): RelationshipEdge {
  return { id, stackId: FIXTURE_STACK, fromEntityId, toEntityId, type };
}

/**
 * One entity node of the fixture stack, as the compile change set hands it over.
 *
 * @param id - The entity row id.
 * @param name - The entity's stored name.
 * @param type - The entity's declared class, verbatim.
 * @returns The node, on the fixture stack.
 */
export function fixtureNode(id: string, name: string, type: string): GraphNode {
  return { id, stackId: FIXTURE_STACK, name, type };
}

/**
 * A compile change set over the given touched entities.
 *
 * @param touchedEntityIds - The entity row ids the compile touched or created.
 * @param writtenRelationships - The count the compile reported, defaulting to two.
 * @returns The change set.
 */
export function changeFor(
  touchedEntityIds: readonly string[],
  writtenRelationships = 2,
): GraphChange {
  return { stackId: FIXTURE_STACK, touchedEntityIds, writtenRelationships };
}

/**
 * The functional collision retrieval emits: same subject, same predicate, two DIFFERENT
 * objects — and nothing anywhere declaring the predicate's cardinality.
 *
 * @returns The two edges, in a fixed order.
 */
export function usagePair(): readonly RelationshipEdge[] {
  return [fixtureEdge("e1", "uses", "obj-redis"), fixtureEdge("e2", "uses", "obj-postgres")];
}

/**
 * `count` edges from one subject to distinct objects, i.e. C(count, 2) candidates.
 *
 * @param count - How many edges to emit.
 * @returns The edges, keyed so their object ids sort in the order they were made.
 */
export function fanOutEdges(count: number): readonly RelationshipEdge[] {
  return Array.from({ length: count }, (_, index) =>
    fixtureEdge(`e${String(index)}`, "uses", `obj-${String(index).padStart(3, "0")}`),
  );
}

/** One triplet the scripted extraction tool call carries. */
export interface FixtureTriplet {
  readonly subject: { readonly type: string; readonly name: string };
  readonly relation: { readonly type: string };
  readonly object: { readonly type: string; readonly name: string };
}

/** The `KGSchema` tool payload a scripted extraction answers with. */
export interface FixtureExtraction {
  readonly triplets: readonly FixtureTriplet[];
  readonly entities: readonly unknown[];
}

/** One `cita` edge: the runbook cites the retention policy. */
const CITA_RETENTION: FixtureTriplet = {
  subject: { type: "document", name: "runbook" },
  relation: { type: "cita" },
  object: { type: "policy", name: "política de retención" },
};

/** The other `cita` edge: the same runbook cites the deletion policy. */
const CITA_DELETION: FixtureTriplet = {
  subject: { type: "document", name: "runbook" },
  relation: { type: "cita" },
  object: { type: "policy", name: "política de borrado" },
};

/**
 * The same assertion, written over a class the Stack's catalog does not declare.
 *
 * `servicio` is absent from the default catalog (`Document`, `Policy`, `Role`, `Process`, `System`),
 * which is what keeps this edge out of the node pass entirely: no `node-ontology` pair can form
 * against a class nobody declared, and no call is billed for it.
 */
const CITA_RETENTION_UNDECLARED: FixtureTriplet = {
  subject: { type: "servicio", name: "runbook" },
  relation: { type: "cita" },
  object: { type: "norma", name: "política de retención" },
};

/**
 * The second edge of {@link citaPairNoNodeCandidates}, with its own undeclared class.
 *
 * A DIFFERENT undeclared class from the first edge's object, so neither node produces a
 * `node-ontology` candidate either: this fixture's diff is exactly one edge candidate and nothing
 * else.
 */
const CITA_DELETION_UNDECLARED: FixtureTriplet = {
  subject: { type: "servicio", name: "runbook" },
  relation: { type: "cita" },
  object: { type: "aviso", name: "política de borrado" },
};

/**
 * The extraction answer that CAN contradict: two `cita` edges leave the same subject, so
 * retrieval has exactly one candidate pair to ask the vendor about.
 *
 * @returns The answer, with both edges in a fixed order.
 */
export function citaPair(): FixtureExtraction {
  return { triplets: [CITA_RETENTION, CITA_DELETION], entities: [] };
}

/**
 * One edge and no colliding pair, over classes the catalog does not declare.
 *
 * The classes matter: the compile projects the change set's entity ROWS into the engine, so a
 * touched entity of a DECLARED class WITH a real definition is a billed `node-ontology` candidate,
 * and a case whose claim is "one edge, no collision, nothing bought" needs a diff whose nodes have
 * no declared class. That is the whole difference between this answer and one over
 * `document`/`policy`: one billed request.
 *
 * @returns The answer carrying the single `cita` edge over undeclared classes.
 */
export function citaSingleNoNodeCandidates(): FixtureExtraction {
  return { triplets: [CITA_RETENTION_UNDECLARED], entities: [] };
}

/**
 * {@link citaPair}'s collision again, over three classes the catalog does not declare.
 *
 * The two edges still assert the same thing about two different objects, so the EDGE pass retrieves
 * exactly the pair it retrieves from `citaPair`: what disappears is the node pass. `servicio`,
 * `norma` and `aviso` are undeclared, so no `node-ontology` pair forms, and the `node-node` family
 * was removed (`odd/tasks/node-pass-cull.md` S1). A suite that is about the edge half of the
 * assessment uses this one and keeps billing exactly one request.
 *
 * @returns The answer, with both edges in a fixed order.
 */
export function citaPairNoNodeCandidates(): FixtureExtraction {
  return { triplets: [CITA_RETENTION_UNDECLARED, CITA_DELETION_UNDECLARED], entities: [] };
}

/** A relationship source over a fixed edge list that counts how often it was read. */
export interface CountingEdgeSource extends RelationshipEdgeSource {
  /** How many times `edgesFor` was called, so a run that never read can be proven. */
  readonly calls: number;
}

/**
 * A counting edge source over a fixed edge list.
 *
 * The read count is the point: "the engine did no work" is only observable if the port
 * says whether it was opened, which a plain object literal cannot report.
 *
 * @param rows - The edges to return on every read.
 * @returns The source, with its read counter at zero.
 */
export function fixedEdgeSource(rows: readonly RelationshipEdge[]): CountingEdgeSource {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    edgesFor(): Promise<readonly RelationshipEdge[]> {
      calls += 1;
      return Promise.resolve(rows);
    },
  };
}

/**
 * A vendor-shaped response carrying the given classification at the given confidence.
 *
 * @param classification - The choice label the classification question answers.
 * @param confidence - The vendor confidence value to carry verbatim.
 * @param severity - The severity band the Score question answers; `moderate` by default.
 * @returns The scripted response.
 */
export function classified(
  classification: SemanticClassification,
  confidence: number,
  severity: "low" | "moderate" | "severe" = "moderate",
): JevDecisionResponse {
  return vendorResponse({
    classification: choiceAnswer(classification, { [classification]: 0.8 }, confidence),
    severity: choiceAnswer(severity, { [severity]: 0.8 }, 0.8),
    sufficiency: noulAnswer(0.9),
  });
}

/**
 * An ENABLED engine runtime whose client is the scripted double, so the call count is observable.
 *
 * The double is returned beside the runtime because "one request per candidate" is only a fact if
 * the caller can count the requests; a runtime alone hides them.
 *
 * @param steps - The payloads and errors the double replays, oldest first.
 * @returns The runtime and the double it holds.
 */
export function enabledRuntime(steps: readonly JevScriptStep[]): {
  readonly runtime: {
    readonly client: ReturnType<typeof scriptedJevClient>;
    readonly model: string;
    readonly config: ContradictionEngineConfig;
  };
  readonly client: ReturnType<typeof scriptedJevClient>;
} {
  const client = scriptedJevClient(steps);
  const config = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });
  return { runtime: { client, model: FIXTURE_MODEL, config }, client };
}

/**
 * Runs an enabled engine over the shared usage pair, with the configuration the test parsed.
 *
 * One helper for every suite that asks "what did this configuration cost on the usage pair?", so a
 * change to the fixture pair is made once and the duplication gate sees one site instead of two
 * copies that agree only until one of them moves.
 *
 * @param config - The parsed engine configuration the run uses.
 * @param answers - The scripted responses to replay, oldest first.
 * @returns What the run reported, and the client whose request count proves the spend.
 */
export async function runUsagePair(
  config: ContradictionEngineConfig,
  answers: readonly JevScriptStep[],
): Promise<{ readonly result: EngineRunResult; readonly client: ReturnType<typeof scriptedJevClient> }> {
  const client = scriptedJevClient(answers);
  const result = await runContradictionEngine(
    { change: changeFor(["ent-ada"]), source: fixedEdgeSource(usagePair()) },
    { config, client, model: FIXTURE_MODEL },
  );
  return { result, client };
}

/**
 * The vendor's `direct_contradiction` answer, with a `severe` band.
 *
 * The engine's most common fixture: a pair whose two objects cannot both hold, answered
 * as the most severe contradiction the design names.
 *
 * @param confidence - The vendor confidence value to carry verbatim.
 * @returns The scripted response.
 */
export function contradictionAnswer(confidence = 0.9): JevDecisionResponse {
  return classified("direct_contradiction", confidence, "severe");
}

/**
 * The classifier's own assessment of one compared pair, as the finding builders receive one.
 *
 * {@link contradictionAnswer} is wire-shaped and only becomes this by travelling through the
 * engine. A suite that pins what a RULE does with a judgement needs the judgement itself, so it
 * can state the assessment here and read the finding the rule composes from it — no engine, no
 * client and no store in the middle.
 *
 * @param confidence - How confident the classifier is; the severity gate's blocking arm reads it.
 * @param classification - How the two claims relate; a direct contradiction by default.
 * @returns The assessment a finding builder consumes.
 */
export function contradictionAssessment(
  confidence = 0.9,
  classification: SemanticClassification = "direct_contradiction",
): SemanticConflictAssessment {
  return {
    claimAId: "claim-a",
    claimBId: "claim-b",
    classification,
    confidence,
    sufficiency: 0.9,
    severityBand: "severe",
    evidenceIds: [],
    explanation: "the two assertions cannot both hold",
    recommendation: "human_review",
  };
}
