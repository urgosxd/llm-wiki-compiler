/**
 * @file packages/llmwiki-kg/ts/src/core/lint/cycle-axis.ts
 * @description S5, A10's one record: cycles over relationship paths cannot be validated, so the
 * axis REFUSES with its reason. No DFS, no query, no engine — a traversal whose only possible
 * output here is one constant `info` per Stack is not an engine.
 *
 * ## Why the premise forbids the check, not merely the effort
 *
 * Judging a cycle is only meaningful for a relationship type the ontology declares ACYCLIC: a
 * cycle in a symmetric, directional or unspecified relation is not a defect at all. The
 * declaration carries no such field — `RelationshipConstraint` holds `type`, `domains` and
 * `ranges`, and nothing names a type acyclic, symmetric, transitive or inverse — and the one cycle
 * guard in the package (`assertNoCycle`) runs over the ontology's own SUBTYPE hierarchy, never
 * over graph data. So no set of types can be selected for a trail, which means no trail can be
 * judged, which means the check cannot fire. A `0` here would be a false zero: indistinguishable
 * from a serious search that found a clean graph.
 *
 * ## Why the reason names the declaration and not the data
 *
 * The absence is in what the index DECLARES, so the sentence says exactly that. A reason that
 * said "no cycles found" would describe a result this axis never computed, and one that blamed the
 * data would send an operator looking for rows to fix instead of a declaration to write. S5a's
 * `info` finding records the same silence where an agent can act on it; this record states why the
 * axis carries no figure.
 *
 * ## Why the function accepts a handle it never reads
 *
 * Uniformity: every axis is `(tx, stackId)`, so the aggregate composes this record like any other
 * without a special case. The parameters carry a leading underscore to make the deliberate non-use
 * explicit — reading them would mean answering a question the declaration already closed.
 *
 * Read-only and deterministic (S1): it issues no statement at all.
 */
import { refusedAxis } from "@repo/foundation/health-report";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";

/** A10's id in the report. One module per axis, so the id has exactly one home. */
export const GRAPH_CYCLES_AXIS = "A10-graph-cycles";

/**
 * Why cycle validation is unavailable, pinned verbatim: the declaration names no acyclic type, so
 * no type can be selected for a trail.
 */
export const NO_ACYCLIC_TYPE_REASON =
  "the ontology declares no acyclic relationship type, so cycle validation is unavailable";

/**
 * Measure A10 over one Stack: always a refusal, never a zero.
 *
 * There is no branch for "no cycles" and none for "cycles found", because neither would answer the
 * question asked: nothing selects which relationship types may be read as a trail. Count and
 * population are fixed at `0` by {@link refusedAxis}, so no caller can render this axis as a clean
 * result — the reason is the whole product.
 *
 * @param _tx - Deliberately unread: no query can answer a question the declaration cannot pose.
 * @param _stackId - Deliberately unread, for the same reason.
 * @returns The record in `no-verificado`, carrying the reason cycle validation is unavailable.
 */
export function measureGraphCycles(_tx: Database, _stackId: string): HealthAxisRecord {
  return refusedAxis({ axis: GRAPH_CYCLES_AXIS, reason: NO_ACYCLIC_TYPE_REASON });
}
