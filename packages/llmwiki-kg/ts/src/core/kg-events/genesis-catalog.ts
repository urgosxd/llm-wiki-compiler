/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/genesis-catalog.ts
 * @description The CATALOG family as genesis states it (S31): the columns a classification decision holds,
 * the payload that states them, and the one case genesis cannot cover.
 *
 * ## Why this is its own module
 *
 * The family is nine columns on a node and ten on an edge, they move together under two payload kinds that
 * already exist (`NodeClassificationRecorded` / `EdgeClassificationRecorded`, S20d's reuse test), and the
 * genesis module was past the house line cap without them. Splitting on the fact rather than on the size:
 * a reader checking "does a rebuild keep the catalog decision" reads this and nothing else.
 *
 * ## Why a NULL state states NO event
 *
 * `classification_state` is NULLABLE and its NULL means "no decision was ever recorded" (the migration's
 * own words), so a row nobody classified has no fact to state and the compared surface holds NULL on both
 * sides — they agree without an event. Every other column of the family is carried WITH the state, which is
 * why the family rides a payload instead of becoming nine fields on the declaration.
 *
 * A row that held family columns while stating no state would be the one cell genesis could not cover: no
 * shipped writer produces it, and {@link catalogUnstated} counts it rather than dropping it silently.
 */
import type { ClassificationState, CompatibilityState, SupportState } from "../../schema-open-classification.js";
import type {
  EdgeClaim,
  KgClassification,
  KgEdgeClassification,
  KgEventPayload,
} from "./vocabulary.js";

/** The catalog family as the two tables hold it: nine columns, NULL for a row nobody classified. */
export type CatalogColumns = {
  readonly state: ClassificationState | null;
  readonly canonicalType: string | null;
  readonly supportState: SupportState | null;
  readonly choice: string | null;
  readonly confidence: number | null;
  readonly topProbability: number | null;
  readonly model: string | null;
  readonly catalogVersion: string | null;
  readonly classifierVersion: string | null;
};

/**
 * The decision a row holds, as the payload carries it, or `null` when nobody classified it.
 *
 * @param row - The catalog columns one row holds.
 * @returns The classification, or `null` when the row states no decision.
 */
function catalogOf(row: CatalogColumns): KgClassification | null {
  if (row.state === null) return null;
  return {
    state: row.state,
    canonicalType: row.canonicalType,
    supportState: row.supportState,
    readout: {
      choice: row.choice,
      confidence: row.confidence,
      topProbability: row.topProbability,
      model: row.model,
    },
    catalogVersion: row.catalogVersion,
    classifierVersion: row.classifierVersion,
  };
}

/**
 * Whether a row holds catalog columns while stating no state — the case genesis cannot cover.
 *
 * @param row - The catalog columns one row holds.
 * @returns True when the family is partly present without a decision to belong to.
 */
export function catalogUnstated(row: CatalogColumns): boolean {
  if (row.state !== null) return false;
  return (
    row.canonicalType !== null ||
    row.supportState !== null ||
    row.choice !== null ||
    row.confidence !== null ||
    row.topProbability !== null ||
    row.model !== null ||
    row.catalogVersion !== null ||
    row.classifierVersion !== null
  );
}

/**
 * `NodeClassificationRecorded` for one existing node row, or `null` when it states no decision.
 *
 * @param identityKey - The node's domain identity.
 * @param row - The catalog columns the row holds.
 * @returns The fact, dated by the run's T0 like every other genesis event.
 */
export function nodeCatalog(identityKey: string, row: CatalogColumns): KgEventPayload | null {
  const classification = catalogOf(row);
  if (classification === null) return null;
  return { eventType: "NodeClassificationRecorded", identityKey, classification };
}

/**
 * `EdgeClassificationRecorded` for one existing edge row, or `null` when it states no decision.
 *
 * @param claim - The five components that identify the edge, in domain identity keys.
 * @param row - The catalog columns the row holds.
 * @param compatibility - The edge table's extra column, which the node's decision does not carry.
 * @returns The fact, dated by the run's T0.
 */
export function edgeCatalog(
  claim: EdgeClaim,
  row: CatalogColumns,
  compatibility: CompatibilityState | null,
): KgEventPayload | null {
  const classification = catalogOf(row);
  if (classification === null) return null;
  const edgeDecision: KgEdgeClassification = { ...classification, compatibility };
  return { eventType: "EdgeClassificationRecorded", ...claim, classification: edgeDecision };
}
