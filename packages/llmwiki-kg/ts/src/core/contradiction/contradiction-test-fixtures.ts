/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/contradiction-test-fixtures.ts
 * @description The edges, change sets, edge sources and vendor answers the engine's
 * suite shares, so one fixture change is made once and drift between copies is
 * impossible.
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

import { choiceAnswer, noulAnswer, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import type { SemanticClassification } from "../semantic/types.js";
import type { RelationshipEdgeSource } from "./neighbourhood.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/** The stack every fixture writes into, so two fixtures never cross stacks by accident. */
export const FIXTURE_STACK = "stack-1";

/** The model id every fixture request carries; no test resolves it to anything. */
export const FIXTURE_MODEL = "jev-test";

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
