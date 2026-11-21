/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts
 * @description The ONE aggregate entry point of the KG lint: every detector over one Stack, every
 * measurement fed the findings of its own rule, and the nine axis records composed in one fixed
 * order.
 *
 * ## Why the composition lives here and not in each caller
 *
 * A list assembled by the caller is a list a caller can shorten: the report would then serve a
 * different set of records depending on which module asked, and a record that quietly stopped
 * being produced would look exactly like a graph with nothing wrong in it. So the order is
 * declared once, in one statement, and every consumer — the health report today, the MCP tool
 * next — runs exactly this function.
 *
 * ## Why the detectors run before any measurement
 *
 * S7's one-detector rule: a measurement takes the findings a detector produced and counts them, so
 * no axis re-decides what its rule already decided. Running every detector first states that
 * dependency in the code rather than in a comment — the findings exist before the first record
 * that counts them does.
 *
 * ## Why the axis order is this order
 *
 * The nine records are appended to the report after the seven attribution, staleness, endpoint and
 * class-composition records it already serves, and among themselves they run from the counts that
 * need no declaration (A5, A6, A7) through the ones that judge a declaration (A8, A9), past the
 * refusal the declaration's silence forces (A10), to A11's measurement of composition. A consumer
 * that reads a record by its place keeps finding it; only new records appear, and only at the end.
 *
 * ## Why the findings are concatenated in the same order
 *
 * A rule id is what a consumer filters on, so the list's order is not a contract — but a stable
 * order is: concatenating in the axis order makes two runs over unchanged data byte-identical,
 * which is what makes a diff between two lints mean something.
 *
 * ## Why the ids are stamped here, after the concatenation and before the return
 *
 * The id a finding carries (S24) is derived from the finding's own content plus its occurrence
 * among content-identical findings, and the occurrence is assigned by scanning the composed list
 * in the order it is served. No detector can see that order, so no detector can assign it: the
 * rules answer content and this entry point answers identity, in one statement, once. Stamping
 * here also means a rule cannot mint an id of its own and quietly become a second definition of
 * what makes two findings the same.
 *
 * Read-only and deterministic (S1): every detector and every measurement issues `select`s and this
 * module issues none of its own.
 */
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { measureGraphCycles } from "./cycle-axis.js";
import { measureDuplicateEntities } from "./duplicate-entity-axis.js";
import { stampFindingIds } from "./finding-id.js";
import type { KgIdentifiedFinding } from "./findings.js";
import { detectMissingRelations } from "./missing-relation.js";
import { measureMissingRelations } from "./missing-relation-axis.js";
import { detectOrphanEntities } from "./orphan-entity.js";
import { measureOrphanEntities } from "./orphan-entity-axis.js";
import { detectRelationshipConsistency } from "./relationship-consistency.js";
import { measureRelationshipConsistency } from "./relationship-consistency-axis.js";
import { detectTypeConsistency } from "./type-consistency.js";
import { measureTypeConsistency } from "./type-consistency-axis.js";
import { measureTypeComposition } from "./type-composition-axis.js";

/** One Stack's lint: the findings every rule produced, and one record per axis, in fixed order. */
export interface KgLintResult {
  /** Every finding, concatenated in the axis order below, each carrying its own id (S24). */
  readonly findings: readonly KgIdentifiedFinding[];
  /** The nine records, in the report's fixed order. */
  readonly axes: readonly HealthAxisRecord[];
}

/**
 * Lint one Stack: run every detector once, then measure each rule's findings.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings and the nine axis records, both in the report's fixed order.
 * @throws {OntologyError} When the stored declaration is present but malformed: a lint that
 *   skipped an unreadable declaration would report a clean graph it never compared.
 */
export async function lintKgStack(tx: Database, stackId: string): Promise<KgLintResult> {
  const orphanFindings = await detectOrphanEntities(tx, stackId);
  const missingFindings = await detectMissingRelations(tx, stackId);
  const typeFindings = await detectTypeConsistency(tx, stackId);
  const pairFindings = await detectRelationshipConsistency(tx, stackId);

  const orphans = await measureOrphanEntities(tx, stackId, orphanFindings);
  const missing = await measureMissingRelations(tx, stackId, missingFindings);
  const duplicates = measureDuplicateEntities(tx, stackId);
  const [undeclared, unused] = await measureTypeConsistency(tx, stackId, typeFindings);
  const pairs = await measureRelationshipConsistency(tx, stackId, pairFindings);
  const cycles = measureGraphCycles(tx, stackId);
  const [entityComposition, relationshipComposition] = await measureTypeComposition(tx, stackId);
  return {
    findings: stampFindingIds(stackId, [
      ...orphanFindings,
      ...missingFindings,
      ...typeFindings,
      ...pairFindings,
    ]),
    axes: [
      orphans,
      missing,
      duplicates,
      undeclared,
      unused,
      pairs,
      cycles,
      entityComposition,
      relationshipComposition,
    ],
  };
}
