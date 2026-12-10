/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/column-policy.ts
 * @description The per-column POLICY of the flip, as DATA: one entry per live column of the four
 * graph tables, each naming who is allowed to produce it once the log is the source of truth.
 *
 * ## The rule this file exists to state
 *
 * **The log decides; the database may only generate what the log cannot distinguish** — a surrogate key,
 * or a value invariant under replay. Everything else is a fact and must be projected from a fact. A column
 * declared `default now()` is a value the DATABASE invents at write time; under projection it would become
 * the time of the last REBUILD, which does not change who writes it — it changes what it MEANS.
 *
 * ## Why six labels and not a free-text note per column
 *
 * A note is unenumerable: nothing can assert that every column HAS one, and a column added tomorrow
 * arrives with none. A closed label set is countable, and `column-policy.test.ts` derives the live
 * columns from `information_schema.columns` and asserts this declaration covers every one of them and
 * names nothing the schema lacks. The counts in this file's header are re-derived by that suite
 * (`policyCounts()`), never written by hand: this feature has produced three hand-written counts that
 * were wrong.
 *
 * ## The labels
 *
 * - `folded-state` — a fact: the value is in the projection because an event states it (or a merge rule
 *   folds two events). `identity_key`, `confidence` (R1/R3), `verified` (`NodeApproved`), the verdict trio
 *   (R5) and the validity marks are all here.
 * - `resolved-by-lookup` — the surrogate keys: `id` and the four foreign keys. **The log does not state
 *   them and must not** (B2): they are database-owned, so the projector resolves them FROM the projection
 *   it just wrote (identity → id, pair → id), which is a lookup and not a fact.
 * - `event-clock` — a timestamp, and NOT `now()`: the `occurredAt` of the fact that dates it. Every such
 *   entry names its dating fact, because "a clock" without a fact to date it is the defect this label
 *   exists to make visible. Their instrument is S7's, not the `EXCEPT`: a clock cannot be verified by
 *   fold-versus-live agreement, only by REPLAYING TWICE AND GETTING THE SAME VALUE
 *   (`clock-determinism.test.ts`).
 * - `writer-constant` — deterministic constants: `source_kind`/`pipeline` are the writer's own names, and
 *   `stack_id` is the caller's binding. Same value on every replay, so the projection may state them.
 * - `trigger-owned` — `proposed_type`, filled by `kg_entity_identity_key`/`kg_relationship_identity_key`
 *   from `type` when the writer states none. The trigger stays (S4 left it INSERT-only for exactly the
 *   callers that list their columns).
 * - `ceases-to-be-stored` — nothing states it today and nothing will: `superseded_at`/`by`/`reason` have no
 *   writer in the census, so under projection they keep their NULL default. The column is NOT dropped here
 *   (that is a contract others consume, item 3, and it comes with its consumers named).
 */
import type { KgEventType } from "./vocabulary.js";

/** The four tables the flip owns, in the order every report names them. */
export type PolicyTable =
  | "ontology_entities"
  | "ontology_relationships"
  | "entity_source_documents"
  | "relationship_source_documents";

/** The six labels, and the whole of the policy: nothing else may produce a column. */
export type ColumnLabel =
  | "folded-state"
  | "resolved-by-lookup"
  | "event-clock"
  | "writer-constant"
  | "trigger-owned"
  | "ceases-to-be-stored";

/** The rule that dates one clock column. Only `event-clock` entries carry one. */
export type ClockFact =
  | { readonly kind: "birth"; readonly event: Extract<KgEventType, "NodeDeclared" | "EdgeDeclared"> }
  | { readonly kind: "last-change" }
  | { readonly kind: "latest-mention"; readonly events: readonly KgEventType[] }
  | { readonly kind: "latest-classification"; readonly event: Extract<KgEventType, "NodeClassificationRecorded" | "EdgeClassificationRecorded"> }
  | { readonly kind: "attribution"; readonly events: readonly KgEventType[] };

/** One live column and its policy. `clock` is present exactly when the label is `event-clock`. */
export interface PolicyColumn {
  readonly column: string;
  readonly label: ColumnLabel;
  /** The fact that dates it; required for `event-clock`, absent for every other label. */
  readonly clock?: ClockFact;
}

/** The columns one table declares, in schema order. */
export interface PolicyTableColumns {
  readonly table: PolicyTable;
  readonly columns: readonly PolicyColumn[];
}

/** The five columns `ontology_entities` states through a fold, on its own axis. */
const ENTITY_CLASS = [
  "ontology_verdict",
  "ontology_rejection_reason",
  "ontology_offending_type",
] as const;

/** The catalog family both tables carry, written by the two `*ClassificationRecorded` events. */
const CLASSIFICATION = [
  "classification_state",
  "canonical_type",
  "support_state",
  "jev_choice",
  "jev_confidence",
  "jev_top_probability",
  "jev_model",
  "catalog_version",
  "classifier_version",
] as const;

/** A column with no clock, which is every label but `event-clock`. */
function plain(column: string, label: ColumnLabel): PolicyColumn {
  return { column, label };
}

/** One clock column, with the fact that dates it. */
function clock(column: string, fact: ClockFact): PolicyColumn {
  return { column, label: "event-clock", clock: fact };
}

/** The birth fact of a node or an edge row. */
const NODE_BIRTH: ClockFact = { kind: "birth", event: "NodeDeclared" };
const EDGE_BIRTH: ClockFact = { kind: "birth", event: "EdgeDeclared" };

/** The facts that are a mention of, or a contribution to, an entity. */
const NODE_MENTIONS: ClockFact = {
  kind: "latest-mention",
  events: ["NodeDeclared", "NodeCorroborated", "NodeApproved", "DocumentAttached"],
};

/** The facts that state a (subject, document) pair, which is what `contributed_at` dates. */
const ATTRIBUTION_FACTS: ClockFact = {
  kind: "attribution",
  events: ["DocumentAttached", "NodeDeclared", "NodeCorroborated"],
};

/**
 * `ontology_entities`, all 32 live columns.
 *
 * `last_seen_at` is the AKS staleness signal (read by `core/health/staleness.ts` and served as
 * `last_seen_at` through `dto.ts`), and its dating fact is the latest mention or contribution fact. What
 * it CANNOT do under the flip is advance on a mention that produces no fact: a re-ingest that agrees
 * everywhere writes nothing, so there is nothing to date it with. That is recorded in the Log as a
 * finding rather than regenerated with `now()`.
 */
const ENTITIES: readonly PolicyColumn[] = [
  plain("id", "resolved-by-lookup"),
  plain("stack_id", "writer-constant"),
  plain("name", "folded-state"),
  plain("type", "folded-state"),
  plain("description", "folded-state"),
  plain("confidence", "folded-state"),
  plain("properties", "folded-state"),
  plain("verified", "folded-state"),
  plain("source_kind", "writer-constant"),
  plain("pipeline", "writer-constant"),
  plain("extracted_by_model", "folded-state"),
  plain("identity_key", "folded-state"),
  plain("proposed_type", "trigger-owned"),
  plain("retired_at", "folded-state"),
  ...ENTITY_CLASS.map((column) => plain(column, "folded-state")),
  ...CLASSIFICATION.map((column) => plain(column, "folded-state")),
  clock("created_at", NODE_BIRTH),
  clock("extracted_at", NODE_BIRTH),
  clock("updated_at", { kind: "last-change" }),
  clock("last_seen_at", NODE_MENTIONS),
  clock("jev_classified_at", { kind: "latest-classification", event: "NodeClassificationRecorded" }),
  clock("classification_updated_at", {
    kind: "latest-classification",
    event: "NodeClassificationRecorded",
  }),
];

/** `ontology_relationships`, all 36 live columns. An edge row has no `updated_at`/`last_seen_at`. */
const RELATIONSHIPS: readonly PolicyColumn[] = [
  plain("id", "resolved-by-lookup"),
  plain("stack_id", "writer-constant"),
  plain("from_entity_id", "resolved-by-lookup"),
  plain("to_entity_id", "resolved-by-lookup"),
  plain("type", "folded-state"),
  plain("polarity", "folded-state"),
  plain("modality", "folded-state"),
  plain("predicate", "folded-state"),
  plain("identity_key", "folded-state"),
  plain("description", "folded-state"),
  plain("confidence", "folded-state"),
  plain("verified", "folded-state"),
  plain("source_kind", "writer-constant"),
  plain("pipeline", "writer-constant"),
  plain("extracted_by_model", "folded-state"),
  plain("retired_at", "folded-state"),
  plain("compatibility", "folded-state"),
  ...ENTITY_CLASS.map((column) => plain(column, "folded-state")),
  ...CLASSIFICATION.map((column) => plain(column, "folded-state")),
  clock("created_at", EDGE_BIRTH),
  clock("extracted_at", EDGE_BIRTH),
  clock("jev_classified_at", { kind: "latest-classification", event: "EdgeClassificationRecorded" }),
  clock("classification_updated_at", {
    kind: "latest-classification",
    event: "EdgeClassificationRecorded",
  }),
  plain("superseded_at", "ceases-to-be-stored"),
  plain("superseded_by", "ceases-to-be-stored"),
  plain("superseded_reason", "ceases-to-be-stored"),
];

/** One attribution table's five columns; the pair's other half is the subject's FK. */
function attributionColumns(subjectKey: string): readonly PolicyColumn[] {
  return [
    plain(subjectKey, "resolved-by-lookup"),
    plain("document_id", "resolved-by-lookup"),
    plain("stack_id", "writer-constant"),
    plain("detached_at", "folded-state"),
    clock("contributed_at", ATTRIBUTION_FACTS),
  ];
}

/** The declaration: every live column of the four tables, and nothing else. */
export const COLUMN_POLICY: readonly PolicyTableColumns[] = [
  { table: "ontology_entities", columns: ENTITIES },
  { table: "ontology_relationships", columns: RELATIONSHIPS },
  { table: "entity_source_documents", columns: attributionColumns("entity_id") },
  { table: "relationship_source_documents", columns: attributionColumns("relationship_id") },
];

/** The tables, in declaration order. */
export const POLICY_TABLES: readonly PolicyTable[] = COLUMN_POLICY.map((entry) => entry.table);

/** One table's declared columns. */
export function columnsOf(table: PolicyTable): readonly PolicyColumn[] {
  const entry = COLUMN_POLICY.find((candidate) => candidate.table === table);
  if (entry === undefined) throw new Error(`no column policy is declared for "${table}"`);
  return entry.columns;
}

/** Every declared column of every table, as `table.column`, for a report that names one. */
export function qualifiedColumns(): readonly string[] {
  return COLUMN_POLICY.flatMap((entry) =>
    entry.columns.map((column) => `${entry.table}.${column.column}`),
  );
}

/** The clock columns one table declares, with the fact that dates each. */
export interface ClockColumn {
  readonly table: PolicyTable;
  readonly column: string;
  readonly clock: ClockFact;
}

/**
 * The clocks, derived from the declaration rather than listed again.
 *
 * This is what the determinism instrument iterates: a clock added to a table tomorrow enters the
 * instrument by being declared here, and cannot arrive policyless.
 */
export const CLOCK_COLUMNS: readonly ClockColumn[] = COLUMN_POLICY.flatMap((entry) =>
  entry.columns.flatMap((column) =>
    column.clock === undefined
      ? []
      : [{ table: entry.table, column: column.column, clock: column.clock }],
  ),
);

/** One label and how many columns carry it. */
export interface LabelCount {
  readonly label: ColumnLabel;
  readonly columns: number;
}

/**
 * How many columns carry each label, DERIVED from the declaration.
 *
 * The number in a report is read from here; a count written by hand is a claim nobody re-derived, which
 * is the failure this feature has already produced three times.
 *
 * @returns One entry per label that has at least one column, in declaration order.
 */
export function policyCounts(): readonly LabelCount[] {
  const labels: readonly ColumnLabel[] = [
    "folded-state",
    "resolved-by-lookup",
    "event-clock",
    "writer-constant",
    "trigger-owned",
    "ceases-to-be-stored",
  ];
  return labels.flatMap((label) => {
    const columns = COLUMN_POLICY.flatMap((entry) =>
      entry.columns.filter((column) => column.label === label),
    ).length;
    return columns === 0 ? [] : [{ label, columns }];
  });
}
