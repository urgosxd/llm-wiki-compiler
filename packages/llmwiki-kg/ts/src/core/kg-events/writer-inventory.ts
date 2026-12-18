/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.ts
 * @description S20a's mapping as DATA: every writer of `ontology_entities` /
 * `ontology_relationships` in this package, the fact it establishes, and the event kind that states
 * it — reusing a kind where the fact already fits (S20d) and minting one only where it does not.
 *
 * ## Why the mapping is a value and not a table in a document
 *
 * The document's `## Writer inventory` section is what a reviewer reads; this is what the compiler
 * and the tests can hold to. An inventory is a claim about the whole tree, and the failure mode of
 * that claim is silence: a sixth writer appears, or a kind is dropped from the mapping while its
 * producer still emits it, and the prose stays plausible. `writer-inventory.test.ts` compares this
 * value against the source scan, against the vocabulary's own union, and against the document's
 * table, so each of those failures is a red test rather than a stale sentence.
 *
 * ## Why every row carries the `why`, including the reuse rows
 *
 * S20d is a rule in TWO directions: minting a synonym is forbidden, and so is smuggling a second
 * rule into an existing kind (S5). A mapping that named only the kinds would be unfalsifiable in
 * exactly the interesting cases — `NodeApproved` exists because the bump constant and its gate
 * differ, and `EdgeApproved` does NOT exist because R1 and R2 are identical. The sentence is where
 * that distinction is checkable, so every entry states it.
 *
 * ## What this module deliberately does not do
 *
 * It does not emit and does not fold: T10 declares the vocabulary, T11 and T12 make the writers
 * speak it. Nothing here reads a database or the clock, so it is a constant a test can compare.
 */
import type { KgEventType } from "./vocabulary.js";

/** Whether a kind already existed in S3's vocabulary, or S20d minted it for this writer. */
export type KindSource = "existing" | "minted";

/** One kind in one row, and the sentence saying why that kind states the fact. */
export interface InventoryKind {
  readonly kind: KgEventType;
  readonly source: KindSource;
  readonly why: string;
}

/** One writer: the fact it establishes, and every kind that states it. */
export interface WriterInventoryRow {
  /** The file, relative to this package's `src/`, exactly as the scan spells it. */
  readonly writer: string;
  readonly fact: string;
  readonly kinds: readonly InventoryKind[];
}

/** The fact a document's assertion establishes, stated once for the seven kinds it uses. */
const DOCUMENT_FACT: readonly InventoryKind[] = [
  {
    kind: "NodeDeclared",
    source: "existing",
    why: "the INSERT: identity, name, type, description, confidence, provenance and class.",
  },
  {
    kind: "NodeCorroborated",
    source: "existing",
    why: "a second document's contribution: the incoming confidence and the description candidate.",
  },
  {
    kind: "NodeTypeClassified",
    source: "existing",
    why: "the ontology admitted this node's type on this assertion.",
  },
  {
    kind: "NodeTypeRejected",
    source: "existing",
    why: "the ontology refused this node's type on this assertion, with its reason.",
  },
  {
    kind: "EdgeDeclared",
    source: "existing",
    why: "the INSERT of an edge slot, with all five identity components and its predicate.",
  },
  {
    kind: "EdgeCorroborated",
    source: "existing",
    why: "a second assertion on a declared slot, carrying the class R5's precedence merges.",
  },
  {
    kind: "DocumentAttached",
    source: "existing",
    why: "this document is a source of the subject, which is what attribution is rebuilt from.",
  },
];

/**
 * The ONE writer of the four projection tables, which is what the flip leaves.
 *
 * Before (a)+(c) this list had five rows and every one of them ran SQL against
 * `ontology_entities` / `ontology_relationships`. The flip deleted those statements and made the
 * command paths EMIT, so the population `writer-scan.ts` measures is one file, and the five former
 * rows are {@link FORMER_WRITERS} — readers and emitters now.
 *
 * The kinds are the whole produced vocabulary, because one writer now states every column the log can
 * state: the fold decides the value and this mapping names the fact that carries it. `NodeRenamed`
 * stays in {@link UNPRODUCED_KINDS} because no writer renames a node — a measurement the flip does not
 * change, and repeating it here would claim a producer that does not exist.
 */
export const WRITER_INVENTORY: readonly WriterInventoryRow[] = [
  {
    writer: "core/kg-events/live-projection.ts",
    fact:
      "The projection: every record the Stack's log holds is stated as the row it is — all four " +
      "tables, every column `column-policy.ts` lets a writer produce, from the fold and nothing else.",
    kinds: [
      ...DOCUMENT_FACT,
      {
        kind: "NodeApproved",
        source: "minted",
        why:
          "the reviewed proposal's arm: min(1.0, stored + 0.1) on EVERY approval, where R3 bumps by " +
          "0.05 for a document that has not contributed — a different constant and gate, one kind.",
      },
      {
        kind: "NodeRetired",
        source: "existing",
        why: "validity closed: `retired_at` is written from this fact and cleared by any revival.",
      },
      {
        kind: "EdgeRetired",
        source: "existing",
        why: "the same closure about one edge slot; the row and its attribution stay.",
      },
      {
        kind: "EdgeSuperseded",
        source: "minted",
        why:
          "the edge was TRUE and is REPLACED (Q5, S11): `superseded_at` and `superseded_by` are " +
          "projected from this fact, and `superseded_reason` is never written because the why lives " +
          "in the log.",
      },
      {
        kind: "NodeDescriptionSynthesized",
        source: "minted",
        why:
          "a compiled description REPLACED the stored one: no source, no confidence, no length rule.",
      },
      {
        kind: "NodeClassificationRecorded",
        source: "minted",
        why: "the catalog's decision about a node — the nine family columns, on their own axis.",
      },
      {
        kind: "EdgeClassificationRecorded",
        source: "minted",
        why: "the same decision about an edge slot, plus the endpoint-compatibility verdict.",
      },
      {
        kind: "DocumentDetached",
        source: "minted",
        why: "one attribution CLOSED: `detached_at` is written from this fact and from no other.",
      },
      {
        kind: "DocumentForgotten",
        source: "minted",
        why:
          "the document row's own validity. The mark itself is `stack_documents`, which is not one of " +
          "the four projection tables; the fact is listed because the boundary compares it.",
      },
      {
        kind: "DocumentSuperseded",
        source: "minted",
        why:
          "the document row was REPLACED (S12, Q5's act one grain up). The mark itself is " +
          "`stack_documents`, which is not one of the four projection tables, so the command that " +
          "appends this fact writes `superseded_at` and `superseded_by` in the same transaction from " +
          "the event's instant; the fact is listed because the projection carries the decided record " +
          "so a replay reproduces it, and `superseded_reason` is never written because the why lives " +
          "in the log.",
      },
    ],
  },
];

/** One former writer, and what it does now that it no longer writes these two tables. */
export interface FormerWriter {
  /** The file, exactly as the scan used to spell it. */
  readonly writer: string;
  /** What it does now: the fact it STATES, or the decision it READS. */
  readonly role: string;
}

/**
 * The five rows this mapping used to carry, and their new role — the census of the migration.
 *
 * A migration that silently dropped five names would leave a reader unable to tell whether they were
 * deleted, folded into one writer, or forgotten. Each row says which, and `writer-inventory.test.ts`
 * asserts that every one of them is still a production file and no longer a writer: the rows became
 * readers and emitters, and they did not disappear.
 */
export const FORMER_WRITERS: readonly FormerWriter[] = [
  {
    writer: "core/consolidation.ts",
    role:
      "emitter — an approved proposal states `NodeDeclared` / `NodeApproved` / `EdgeDeclared` / " +
      "`EdgeCorroborated`, and decides from the fold what the row it states already holds.",
  },
  {
    writer: "core/document-consolidation.ts",
    role:
      "emitter and reader — the document's assertion states its declaration, corroboration, verdict " +
      "and attachment, and every decision (exists, contribution, class) is read from the projection.",
  },
  {
    writer: "core/source-forget.ts",
    role:
      "emitter and reader — which subjects a source alone supported is a SELECT over the attribution; " +
      "the closure they state is `NodeRetired` / `EdgeRetired`.",
  },
  {
    writer: "routes/ingest/persist-classification.ts",
    role:
      "emitter — the catalog's decision states `NodeClassificationRecorded` / " +
      "`EdgeClassificationRecorded`, addressed through the projection instead of an `update`.",
  },
  {
    writer: "routes/synthesize/description.ts",
    role: "emitter — the replacement states `NodeDescriptionSynthesized`, named by the declaration.",
  },
];

/**
 * Every kind the inventory states, once, in the order the rows first name it.
 *
 * First-occurrence wins because a kind reused by two writers (`NodeDeclared`, `EdgeDeclared`,
 * `EdgeCorroborated`) is ONE kind with one provenance, and a list that repeated it would make the
 * completeness check below depend on how the rows were ordered.
 */
export const INVENTORIED_KINDS: readonly InventoryKind[] = WRITER_INVENTORY.reduce<InventoryKind[]>(
  (collected, row) => {
    for (const entry of row.kinds) {
      if (!collected.some((known) => known.kind === entry.kind)) collected.push(entry);
    }
    return collected;
  },
  [],
);

/** The kinds S20d minted, which is what a reader of the diff needs to find in one place. */
export const MINTED_KINDS: readonly KgEventType[] = INVENTORIED_KINDS.filter(
  (entry) => entry.source === "minted",
).map((entry) => entry.kind);

/** One kind a producer appends although it writes none of the four projection tables. */
export interface ProducedKind extends InventoryKind {
  /** The file, relative to this package's `src/`, whose code appends that kind. */
  readonly producer: string;
}

/**
 * The kinds the vocabulary declares that ARE produced, by a file that is not IN
 * {@link WRITER_INVENTORY}.
 *
 * The inventory measures writers of `ontology_entities` / `ontology_relationships`, so a producer
 * that states a fact about ANOTHER table cannot be a row of it: adding one would break the
 * equality between the inventory and the source scan. Its producer is named here instead, so
 * "produced" is as measured a statement as "unproduced" and no kind leaves the accounting.
 */
export const PRODUCED_OUTSIDE_WRITERS: readonly ProducedKind[] = [
  {
    kind: "ResolutionRecorded",
    source: "minted",
    producer: "core/lint/contradiction-quarantine-store.ts",
    why:
      "the block answer appends it (T5, Q4: one act, one record) and derives the block row from the " +
      "folded resolution; it writes no row of the four projection tables, so it is not an inventory " +
      "writer.",
  },
];

/**
 * The kinds the vocabulary declares that NO writer in this package produces, pinned so that "no
 * producer" is a measured statement rather than an omission.
 */
export const UNPRODUCED_KINDS: readonly InventoryKind[] = [
  {
    kind: "NodeRenamed",
    source: "existing",
    why:
      "no writer in this package renames a node: the scan's five write statements never set `name` " +
      "on an existing row, and S4 fixes identity at declaration. The kind stays declared because " +
      "S3 names it, and this row is what stops its absence from the mapping reading as a gap.",
  },
];
