/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-corpus-harness.ts
 * @description The corpus S7 is measured over once every writer emits: one Stack written by all
 * FIVE writers of `ontology_entities` / `ontology_relationships`, with every step going through the
 * shipped statement rather than through the emitter.
 *
 * ## Why the population changed, and what it was before
 *
 * T6's corpus was the document-extraction path alone, because that was the only writer that emitted
 * a fact (B1's original census). S20b made the criterion's population every writer, so a diff that
 * is empty only over the extraction path is not S7 met — and the flip (T12's second slice) must not
 * be measured against a log that stays silent about four of the five. This module is that population
 * as data: a document ingest, an approval that INSERTS and one that CORROBORATES, a compiled
 * description, a catalog decision about a node and about an edge, and a forget that closes and
 * detaches.
 *
 * ## Why every step calls the writer and never `emitter.emit`
 *
 * The claim under measurement is that the LOG parallels the TABLES. A corpus that appended events by
 * hand would prove the emitter works and say nothing about whether a writer states what it writes. So
 * each step calls the statement's own entry point — `registerDocumentRow` →
 * `consolidateEntityRows` → `consolidateRelationshipRowsDetailed`, `consolidateBackfeedProposal`,
 * `writeSynthesizedDescription`, `applyEntityDecision` / `applyRelationDecision`, and
 * `forgetDocumentRows` — in one transaction each, exactly as production does.
 *
 * ## Why the corpus is deterministic, and why it is not a fuzz
 *
 * No clock, no random name, no order the writers did not choose: two runs produce the same log, which
 * is what makes an expected event COUNT a meaningful pin instead of a tolerance. Each document exists
 * to reach a rule the fold implements — R1, R2, R3's `+0.05`, R4, R5 both directions, R6's predicate
 * collision, S14's re-typed edge on a NEW stream, `NodeApproved`'s `+0.1`, the unconditional
 * description replacement, both catalog axes, and S21's closure — and four documents plus five
 * writers are enough to falsify the projector on every rule it implements and are not evidence about
 * any corpus it did not see.
 *
 * ## Why the reads live here
 *
 * A decision is addressed by ROW id and its event names an IDENTITY: `applyEntityDecision` takes an
 * id, `applyRelationDecision` takes both endpoint ids and the stored key, and neither is a fact the
 * log can rebuild (B2). So the corpus reads those ids and hands them to the writer, and the readers
 * below are the fixtures' own lookups — no production code gained a parameter to make this test
 * convenient.
 */
import { sql } from "drizzle-orm";

import type { BackfeedConsolidationResult } from "../consolidation.js";
import { consolidateBackfeedProposal } from "../consolidation.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import type {
  EntityClassificationDecision,
  RelationClassificationDecision,
} from "../classify/types.js";
import type { ClassificationWriteContext } from "../../routes/ingest/classification-log.js";
import {
  applyEntityDecision,
  applyRelationDecision,
} from "../../routes/ingest/persist-classification.js";
import { writeSynthesizedDescription } from "../../routes/synthesize/description.js";
import { projectStack } from "./live-projection.js";
import type { Database } from "../../db.js";
import type { EdgeClaim } from "./vocabulary.js";
import { measureAndDescribe } from "./shadow-diff.js";
import type { ShadowMeasurement } from "./shadow-diff.js";
import {
  documentSourceOf,
  edge,
  inTransaction,
  node,
} from "./shadow-emission-harness.js";
import type { DocumentWrite, ShadowDriver, WriteOutcome } from "./shadow-emission-harness.js";

/** The versions every classification decision in the corpus was made under. */
const CORPUS_CLASSIFICATION: ClassificationWriteContext = {
  stackId: "",
  catalogVersion: "catalog-v1",
  classifierVersion: "classifier-v1",
  jevModel: "model-v1",
};

/** The declaration both refused nodes share, so the corpus's two refusals differ in what matters. */
const REFUSED = {
  confidence: 0.5,
  ontologyVerdict: "rejected",
  ontologyRejectionReason: "UNKNOWN_ENTITY_TYPE",
} as const;

/** The first document: every arm of a first write, and the R6 slot opened by its own predicate. */
export const ORIGIN: DocumentWrite = {
  label: "origin",
  nodes: [
    node("Alpha"),
    node("Beta"),
    node("Gamma", { description: "gamma is stated first", confidence: 0.6 }),
    node("Acme", { ...REFUSED, type: "ALIEN", ontologyOffendingType: "ALIEN" }),
    node("Zed", { ...REFUSED, type: "BLOB", ontologyOffendingType: "BLOB" }),
  ],
  edges: [
    edge("Alpha", "Beta", "RELATES_TO", { predicate: "relates to" }),
    edge("Alpha", "Beta", "DEJA_SIN_EFECTO", { predicate: "deja sin efecto" }),
  ],
};

/** The second source: a bump, a longer description, an upgrade, a second refusal and R1/R2/R6. */
export const CORROBORATOR: DocumentWrite = {
  label: "corroborator",
  nodes: [
    node("Alpha", { confidence: 0.6, description: "Alpha pays the invoices for every tenant" }),
    node("Beta"),
    node("Gamma", { confidence: 0.9 }),
    node("Acme", { type: "COMPANY" }),
    node("Zed", {
      type: "THING",
      ontologyVerdict: "rejected",
      ontologyRejectionReason: "SUBJECT_TYPE_NOT_IN_DOMAIN",
      ontologyOffendingType: "THING",
    }),
  ],
  edges: [
    edge("Alpha", "Beta", "RELATES_TO", {
      predicate: "corroborates",
      description: "the second source says more about the relation",
      confidence: 0.9,
    }),
    edge("Alpha", "Beta", "DEJA_SIN_EFECTO", {
      predicate: "deja_sin_efecto",
      description: "the absorbed assertion own words",
      confidence: 0.9,
    }),
  ],
};

/** The same label, so the same document re-stating itself: no contribution, nothing new. */
export const REPLAYED: DocumentWrite = ORIGIN;

/** The same pair, a DIFFERENT type: a new stream, which is what re-typing is (S3, S14). */
const RETYPED: DocumentWrite = {
  label: "retyped",
  nodes: [node("Alpha"), node("Beta")],
  edges: [
    edge("Alpha", "Beta", "OPPOSES", {
      predicate: "opposes",
      description: "the retyped claim",
      confidence: 0.8,
    }),
  ],
};

/**
 * A source nothing else supports, so forgetting it CLOSES what it declared.
 *
 * A forget retires only the subjects the leaving source alone supported (`core/source-forget.ts`), so
 * a document sharing its nodes with `origin` would state no retirement — the corpus needs one source
 * whose whole contribution the closure can close, attribution included (S21a).
 */
export const DOOMED: DocumentWrite = {
  label: "doomed",
  nodes: [node("Solo One"), node("Solo Two")],
  edges: [edge("Solo One", "Solo Two", "RELATES_TO", { predicate: "relates to" })],
};

/** The documents, in write order: the extraction path first, then the source a forget closes. */
/*
 * The corpus is defined in its own module and exported no further: `DOCUMENTS` was re-exported
 * through the `kg-events` barrel once and nothing imported it, and the only repo-wide match for the
 * name outside this directory is the unrelated relation-type STRING `"DOCUMENTS"` in
 * `core/default_ontology.ts:164` — a false match, not a consumer. Adding a consumer is what would
 * justify exporting it.
 */
const DOCUMENTS: readonly DocumentWrite[] = [ORIGIN, CORROBORATOR, REPLAYED, RETYPED, DOOMED];

/** The entities an approved proposal declares, and the ones it confirms on the second approval. */
const REVIEW_ENTITIES = [
  {
    name: "Review Alpha",
    type: "service",
    description: "declared by a reviewer",
    confidence: 0.7,
    properties: {},
  },
  {
    name: "Review Beta",
    type: "service",
    description: null,
    confidence: 0.7,
    properties: {},
  },
] as const;

/** The edge the same proposal asserts, then corroborates with a higher confidence (R1, R2). */
const REVIEW_EDGE = {
  from_entity: "Review Alpha",
  to_entity: "Review Beta",
  type: "RELATES_TO",
  description: "the reviewer says so",
  confidence: 0.7,
} as const;

/** The second approval: a longer description (R4), a higher edge confidence and its own words (R2). */
const REVIEW_SECOND_ENTITIES = [
  {
    name: "Review Alpha",
    type: "service",
    description: "the reviewer described this service at length",
    confidence: 0.7,
    properties: {},
  },
] as const;

/** The approved proposal's second relationship: the same slot, a stronger assertion. */
const REVIEW_SECOND_EDGE = {
  from_entity: "Review Alpha",
  to_entity: "Review Beta",
  type: "RELATES_TO",
  description: "the reviewer restated the relation with more confidence",
  confidence: 0.9,
} as const;

/** The node whose description the compilation replaces, and the text it replaces it with. */
export const SYNTHESIZED_NODE = "Gamma";

/** The compiled text: SHORTER than what the row held, so the replacement is unconditional. */
export const SYNTHESIZED_TEXT = "Gamma, compiled.";

/** One `ontology_entities` row on the two columns a decision is addressed by. */
export type EntityRow = {
  readonly id: string;
  readonly identityKey: string;
};

/** One `ontology_relationships` row, on the columns the two decision arms address it by. */
export type EdgeRow = {
  readonly id: string;
  readonly identityKey: string;
  readonly fromId: string;
  readonly toId: string;
};

/**
 * The same row plus its claim, as one statement returns it.
 *
 * A type alias and not an intersection of two interfaces: `execute` binds its row type to
 * `Record<string, unknown>`, which an interface has no implicit index signature for.
 */
type EdgeRowWithClaim = {
  readonly id: string;
  readonly identityKey: string;
  readonly fromId: string;
  readonly toId: string;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
};

/** Where one classification lands: the row ids the two statements take, and the claim they state. */
export interface ClassificationTargets {
  readonly node: EntityRow;
  readonly edge: EdgeRow;
  readonly claim: EdgeClaim;
}

/** What one corpus collection reported, so a case can assert on what a writer returned. */
export interface CorpusOutcome {
  readonly stackId: string;
  readonly documents: readonly WriteOutcome[];
  readonly approvals: readonly BackfeedConsolidationResult[];
  readonly target: ClassificationTargets;
}

/**
 * The row one identity occupies.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack.
 * @param identityKey - The domain identity to resolve.
 * @returns The row, or `undefined` when this Stack holds no such identity.
 */
async function entityRow(
  tx: Database,
  stackId: string,
  identityKey: string,
): Promise<EntityRow | undefined> {
  const rows = await tx.execute<EntityRow>(sql`
    select id, identity_key as "identityKey" from ontology_entities
    where stack_id = ${stackId} and identity_key = ${identityKey}
  `);
  return rows[0];
}

/**
 * The row one edge slot occupies, addressed by its endpoints' identities and its label.
 *
 * @param tx - Transaction carrying the read.
 * @param stackId - The Stack.
 * @param fromKey - The source endpoint's identity key.
 * @param toKey - The target endpoint's identity key.
 * @param type - The edge's label.
 * @returns The row and its claim, or `undefined` when the slot holds no row.
 */
async function edgeRowOf(
  tx: Database,
  stackId: string,
  fromKey: string,
  toKey: string,
  type: string,
): Promise<{ readonly row: EdgeRow; readonly claim: EdgeClaim } | undefined> {
  const rows = await tx.execute<EdgeRowWithClaim>(sql`
    select edge.id, edge.identity_key as "identityKey", edge.from_entity_id as "fromId",
           edge.to_entity_id as "toId", source_entity.identity_key as "from",
           target_entity.identity_key as "to", edge.type, edge.polarity, edge.modality
    from ontology_relationships edge
    join ontology_entities source_entity on source_entity.id = edge.from_entity_id
    join ontology_entities target_entity on target_entity.id = edge.to_entity_id
    where edge.stack_id = ${stackId}
      and source_entity.identity_key = ${fromKey}
      and target_entity.identity_key = ${toKey}
      and edge.type = ${type}
  `);
  const found = rows[0];
  if (found === undefined) return undefined;
  const { id, identityKey, fromId, toId, from, to, polarity, modality } = found;
  return { row: { id, identityKey, fromId, toId }, claim: { from, to, type, polarity, modality } };
}

/** The two rows a classification addresses, read in the Stack's own transaction. */
async function classificationTargets(
  url: string,
  stackId: string,
): Promise<ClassificationTargets> {
  return inTransaction(url, async (tx) => {
    const nodeRow = await entityRow(tx, stackId, "beta");
    const edgeFound = await edgeRowOf(tx, stackId, "alpha", "beta", "RELATES_TO");
    if (nodeRow === undefined || edgeFound === undefined) {
      throw new Error("the corpus's classification targets were not written");
    }
    return { node: nodeRow, edge: edgeFound.row, claim: edgeFound.claim };
  });
}

/** The entity decision the corpus records: the catalog admits `Beta` as a `COMPANY`. */
function entityDecision(): EntityClassificationDecision {
  return {
    kind: "entity",
    ref: "candidate:beta",
    name: "Beta",
    classificationState: "classified",
    canonicalType: "COMPANY",
    supportState: "supported",
    reason: null,
    readout: {
      choice: "COMPANY",
      probabilities: { COMPANY: 0.91, concept: 0.09 },
      confidence: 0.82,
      topProbability: 0.91,
      model: "model-v1",
    },
    catalogVersion: CORPUS_CLASSIFICATION.catalogVersion,
  };
}

/** The relation decision the corpus records: the endpoints are compatible. */
function relationDecision(identityKey: string): RelationClassificationDecision {
  return {
    kind: "relationship",
    ref: "candidate:relates_to",
    fromName: "Alpha",
    toName: "Beta",
    predicate: "relates to",
    identityKey,
    compatibility: "compatible",
    classificationState: "classified",
    canonicalType: "RELATES_TO",
    supportState: "supported",
    reason: null,
    readout: {
      choice: "RELATES_TO",
      probabilities: { RELATES_TO: 0.77, requires: 0.23 },
      confidence: 0.66,
      topProbability: 0.77,
      model: "model-v1",
    },
    catalogVersion: CORPUS_CLASSIFICATION.catalogVersion,
  };
}

/**
 * Write every document of the corpus, in order.
 *
 * @param driver - The observer of this process's database.
 * @param stackId - The Stack the documents belong to.
 * @returns What each write reported.
 */
async function writeDocuments(
  driver: ShadowDriver,
  stackId: string,
): Promise<readonly WriteOutcome[]> {
  const outcomes: WriteOutcome[] = [];
  for (const write of DOCUMENTS) outcomes.push(await driver.writeDocument(stackId, write));
  return outcomes;
}

/**
 * Approve the corpus's proposal TWICE: the first inserts a node and an edge slot, the second
 * confirms both — the two arms `core/consolidation.ts` has, in the order a reviewer produces them.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the proposal belongs to.
 * @returns What each approval absorbed.
 */
export async function writeApprovals(
  url: string,
  stackId: string,
): Promise<readonly BackfeedConsolidationResult[]> {
  return inTransaction(url, async (tx) => {
    const first = await consolidateBackfeedProposal(
      tx,
      stackId,
      [...REVIEW_ENTITIES],
      [REVIEW_EDGE],
    );
    const second = await consolidateBackfeedProposal(
      tx,
      stackId,
      [...REVIEW_SECOND_ENTITIES],
      [REVIEW_SECOND_EDGE],
    );
    return [first, second];
  });
}

/**
 * Compile one node's description through the shipped statement.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the node belongs to.
 * @returns The identity the description was written to, and the text.
 */
export async function writeSynthesis(
  url: string,
  stackId: string,
): Promise<{ readonly identityKey: string; readonly description: string }> {
  const target = await inTransaction(url, (tx) => entityRow(tx, stackId, "gamma"));
  if (target === undefined) throw new Error("the corpus's synthesis target was not written");
  await inTransaction(url, (tx) =>
    writeSynthesizedDescription(tx, stackId, target.id, SYNTHESIZED_TEXT),
  );
  return { identityKey: target.identityKey, description: SYNTHESIZED_TEXT };
}

/**
 * Record the catalog's decision about one node and one edge slot.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the rows belong to.
 * @returns The two rows the decisions were addressed by.
 */
export async function writeClassifications(
  url: string,
  stackId: string,
): Promise<ClassificationTargets> {
  const targets = await classificationTargets(url, stackId);
  const context: ClassificationWriteContext = { ...CORPUS_CLASSIFICATION, stackId };
  await inTransaction(url, async (tx) => {
    await applyEntityDecision(tx, context, targets.node.id, entityDecision());
    const matched = await applyRelationDecision(
      tx,
      context,
      { fromId: targets.edge.fromId, toId: targets.edge.toId, identityKey: targets.edge.identityKey },
      relationDecision(targets.edge.identityKey),
    );
    if (!matched) throw new Error("the corpus's edge decision matched no row");
    // The production run makes ONE projection per transaction (`persistClassification`), so this
    // mirror does the same: the two decisions above are facts on this transaction and the rows they
    // describe are written once, at the end (S13).
    await projectStack(tx, context.stackId);
  });
  return targets;
}

/**
 * Forget the source only `DOOMED` supported: two retirements, one edge retirement and three closed
 * attributions, all stated (S21a).
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the source belongs to.
 * @returns The source path that was forgotten.
 */
async function forgetCorpusSource(url: string, stackId: string): Promise<string> {
  const source = documentSourceOf(stackId, DOOMED.label);
  await inTransaction(url, (tx) => forgetDocumentRows(tx, stackId, source));
  return source;
}

/**
 * The whole corpus, an optional mutation of it, and one printed measurement.
 *
 * Every acceptance case is that sequence: seed all five writers, forge one disagreement (or none),
 * measure both scopes, quote the report. Written once here because a suite that hand-rolled it could
 * measure a Stack it never seeded and still print a green.
 *
 * @param url - This process's suite database.
 * @param driver - The observer of that database.
 * @param mutate - Optional staging of the disagreement this case is about, on the same url.
 * @returns The Stack, so a case can read more of it, and the measurement.
 */
export async function measuredCorpus(
  url: string,
  driver: ShadowDriver,
  mutate?: (url: string, stackId: string) => Promise<void>,
): Promise<{ readonly stackId: string; readonly measured: ShadowMeasurement }> {
  const { stackId } = await writeAllWritersCorpus(url, driver);
  if (mutate !== undefined) await mutate(url, stackId);
  return { stackId, measured: await measureAndDescribe(url, stackId) };
}

/**
 * The corpus's DOCUMENTS only, so a case can drive one writer without the other four.
 *
 * @param driver - The observer of this process's database.
 * @returns The Stack the documents were written into.
 */
export async function seedCorpusDocuments(driver: ShadowDriver): Promise<string> {
  const stackId = await driver.newStack();
  await writeDocuments(driver, stackId);
  return stackId;
}

/**
 * The whole corpus: five writers on one Stack, in one deterministic order.
 *
 * @param url - This process's suite database.
 * @param driver - The observer of that database.
 * @returns The Stack and what every writer reported.
 */
export async function writeAllWritersCorpus(
  url: string,
  driver: ShadowDriver,
): Promise<CorpusOutcome> {
  const stackId = await driver.newStack();
  const documents = await writeDocuments(driver, stackId);
  const approvals = await writeApprovals(url, stackId);
  await writeSynthesis(url, stackId);
  const target = await writeClassifications(url, stackId);
  await forgetCorpusSource(url, stackId);
  return { stackId, documents, approvals, target };
}
