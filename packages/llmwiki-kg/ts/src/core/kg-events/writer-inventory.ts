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

/** The approved proposal's marker set, reused by two of its three facts. */
const REVIEW_REUSE =
  "the approved proposal's arm: no source document, and the review markers this event carries.";

/**
 * The five writers of the two tables on this branch, in the order the scan sorts them.
 *
 * A sixth writer is a red test in `verdict-writers.test.ts` and here, which is the review moment
 * S20a asks for.
 */
export const WRITER_INVENTORY: readonly WriterInventoryRow[] = [
  {
    writer: "core/consolidation.ts",
    fact:
      "An approved backfeed proposal declares a node or an edge with no source document, or absorbs " +
      "a reviewed confirmation into a row that already exists, marking it verified.",
    kinds: [
      { kind: "NodeDeclared", source: "existing", why: REVIEW_REUSE },
      { kind: "EdgeDeclared", source: "existing", why: REVIEW_REUSE },
      { kind: "EdgeCorroborated", source: "existing", why: REVIEW_REUSE },
      {
        kind: "NodeApproved",
        source: "minted",
        why:
          "the node arm bumps by min(1.0, stored + 0.1) on EVERY approval, while R3 bumps by 0.05 " +
          "and only for a document that has not contributed: a different constant and a different " +
          "gate is a different fact, and S5 forbids two rules inside one kind.",
      },
    ],
  },
  {
    writer: "core/document-consolidation.ts",
    fact:
      "One document asserts a node, an edge and their ontology class, and is recorded as a source " +
      "of both — and, when a document leaves the Stack, that its attribution to both is closed.",
    kinds: [
      ...DOCUMENT_FACT,
      {
        kind: "DocumentDetached",
        source: "minted",
        why:
          "S21's ruling: a document leaving a Stack is a FACT, so an attribution must be closable " +
          "without being erased. DocumentAttached states the opposite fact and NodeRetired / " +
          "EdgeRetired close the SUBJECT's validity, not one document's attribution, so no existing " +
          "kind states it (S20d applied in both directions).",
      },
      {
        kind: "DocumentForgotten",
        source: "minted",
        why:
          "S23's ruling: stack_documents.forgotten_at is a COMPARED column of the boundary and no " +
          "kind rebuilt it. DocumentDetached states that one attribution closed while the document " +
          "may still be in the Stack (and it fires without a mark at all in the half-call), and a " +
          "forget that supported nothing closes no attribution — measured (L29, L30), not argued — " +
          "so a per-attribution kind cannot state the document's own fact.",
      },
    ],
  },
  {
    writer: "core/source-forget.ts",
    fact:
      "The source that alone supported these subjects is gone, so their validity closes while the " +
      "rows, their attribution and their history stay.",
    kinds: [
      {
        kind: "NodeRetired",
        source: "existing",
        why:
          "closing validity IS the fact; db/migration_kg_retirement.sql has no retired_reason " +
          "column because the cause is the retraction's own record, so a Forgotten kind would " +
          "restate this one.",
      },
      {
        kind: "EdgeRetired",
        source: "existing",
        why: "the same fact about one edge slot, with the row and its support kept.",
      },
    ],
  },
  {
    writer: "routes/ingest/persist-classification.ts",
    fact:
      "The catalog recorded its decision about a node and about an edge — state, canonical type, " +
      "support, compatibility, readout and versions — without touching the ontology verdict.",
    kinds: [
      {
        kind: "NodeClassificationRecorded",
        source: "minted",
        why:
          "classification_state is a different axis from ontology_verdict, and no kind carries any " +
          "of its columns; the edge's decision additionally carries compatibility, which is why the " +
          "two are separate kinds rather than one carrying a subject kind.",
      },
      {
        kind: "EdgeClassificationRecorded",
        source: "minted",
        why:
          "the edge's column set is the node's plus the endpoint-compatibility verdict, and the two " +
          "statements address different records.",
      },
    ],
  },
  {
    writer: "routes/synthesize/description.ts",
    fact:
      "A compiled description replaced the one the row held, with no source document, no confidence " +
      "and no length comparison.",
    kinds: [
      {
        kind: "NodeDescriptionSynthesized",
        source: "minted",
        why:
          "set description = $1 replaces the column whatever its length; R4's candidate competes by " +
          "length and NodeCorroborated carries a contributing document, so neither can state this.",
      },
    ],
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
