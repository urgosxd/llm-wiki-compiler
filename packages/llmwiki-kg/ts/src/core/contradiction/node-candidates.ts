/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/node-candidates.ts
 * @description The graph nodes of a compile change set, adapted into the engine's pairwise
 * vocabulary: one node becomes one claim, and two claims become the candidate a classifier can
 * be asked about (S1, S2, S3).
 *
 * ## Why nodes are ADAPTED and never given a path of their own (S2)
 *
 * A contradiction is always between two elements, so accepting nodes is not a second evaluation
 * path: it is a projection. {@link nodeClaimOf} states what a node asserts in the shape
 * `SemanticClaim` already has, and {@link selectNodeCandidates} pairs two such claims exactly as
 * `selectCandidatePairs` (`./candidates.ts`) pairs two edges. The engine therefore keeps ONE
 * request builder, ONE guard evaluation, ONE severity gate and ONE billing site
 * (`assessSemanticConflict`, `core/semantic/assess.ts:334`); a node-aware comparison would be a
 * second opinion about what a contradiction is, with its own cost.
 *
 * ## The two kinds, and what each side of the pair is
 *
 * - `node-node`: two entities the compile touched that share ONE declared type. They are compared
 *   because the same class is exactly what makes two entities comparable at all — pairing a
 *   `Policy` with a `Document` asks a model whether two unrelated declarations disagree, which is
 *   noise the operator pays for.
 * - `node-ontology`: one touched entity against the declared meaning of its own class. The class
 *   side is prose, and prose exists in exactly one place in this package: the type catalog's
 *   `EntityTypeDef.definition` (`core/catalog/types.ts`). `Ontology` (`core/ontology.ts:76`)
 *   carries `entityTypes: readonly string[]` and NO prose, so it can never be that side; it can
 *   still satisfy {@link NodeClassVocabulary}, where a declaration without a definition compares
 *   against its own name and nothing else. That is a weaker question and it says so.
 *
 * ## Polarity and modality are STRUCTURAL CONSTANTS, not inferences
 *
 * A stored entity row has `name`, `type` and its provenance columns and nothing else — no
 * polarity, no modality, no qualifier. "This entity is declared this class" is therefore a
 * POSITIVE ASSERTION with the only force the schema can carry, exactly as `./normalize.ts` argues
 * for an edge. Nothing here invents a negation or a modal force the graph cannot express.
 *
 * ## Context is the stack, and provenance is the row or the catalog
 *
 * `context.domainId` is the `stackId` the compile wrote into, because that is the one domain the
 * row is known to hold in: no environment, version or validity window is coined, since a guessed
 * one would turn a contradiction into a `temporal_change` or a `context_mismatch` and hide it.
 * `provenance.sourceId` is honest rather than decorative — the entity id when the claim is a
 * stored row, and the catalog version (or, without one, the class name) when the claim is a
 * declaration. No `evidenceSpan` is invented: there is no evidence store in this phase, and a
 * span nobody retrieved would be a fabricated citation.
 *
 * ## Scope and cost
 *
 * Only nodes of the change set's own stack AND touched by the compile take part, because the
 * engine's input contract is the diff and not the stack. This function is pure: no database, no
 * client, no I/O and no billing, which is why the only cost the node rules can have is the one
 * request per candidate a caller later chooses to make. The cap is the caller's when it gives one,
 * and `DEFAULT_MAX_CANDIDATE_PAIRS` otherwise — the engine always gives one, because
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` is a single ceiling for BOTH pair sources rather than an edge
 * allowance — applied exactly as the edge cap is
 * (`Math.max(0, ...)`, so a non-positive ceiling retrieves nothing rather than falling back).
 *
 * That default is the SAME constant the edge pass and the parsed configuration use, imported rather
 * than restated: a second literal for the same number would be a knob nothing governs, and it would
 * drift the moment one of the two moved.
 *
 * ## Determinism
 *
 * The same nodes in a different input order produce the same candidates in the same positions:
 * touched nodes are ordered by row id, a pair's key sorts its two ids, and the candidate list is
 * sorted by that key. A reset of the input order therefore cannot rename a finding, which is what
 * keeps a stored contradiction from re-reporting as a new one.
 */

import { normalizeType } from "../ontology.js";
import type { SemanticClaim } from "../semantic/types.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import type { GraphChange } from "./types.js";

/** The separator inside a candidate's key. */
const KEY_SEPARATOR = "|";

/** One entity row of the compile's change set, as the caller can project it. */
export interface GraphNode {
  /** The entity row id. */
  readonly id: string;
  /** The stack the compile wrote into. */
  readonly stackId: string;
  /** The entity's stored name, for the statement and for the finding a human reads. */
  readonly name: string;
  /** The entity's declared class, verbatim as stored. */
  readonly type: string;
}

/**
 * One declared class, as the ontology side of a node candidate.
 *
 * Satisfied structurally by `EntityTypeDef` (`core/catalog/types.ts:49`), which is where a class's
 * meaning actually lives, and by a bare type name from an `Ontology` declaration, which has none.
 */
export interface ClassDeclaration {
  /** The canonical spelling of the class. */
  readonly name: string;
  /** What the class means; absent when the declaration names the class and nothing more. */
  readonly definition?: string;
}

/**
 * The declared classes a node-ontology candidate can be compared against.
 *
 * Satisfied as-is by BOTH a validated `Ontology` (its `entityTypes` are type names) and a
 * `TypeCatalog` (its `entityTypes` carry definitions), so a caller never converts one into the
 * other to reach this module.
 */
export interface NodeClassVocabulary {
  /** The declared classes, as names or as full declarations. */
  readonly entityTypes: readonly (string | ClassDeclaration)[];
  /** The vocabulary's version, when it has one, so the class claim's provenance can name it. */
  readonly version?: string;
}

/** Which two things a node candidate compares. */
export type NodeCandidateKind = "node-node" | "node-ontology";

/** Two claims, at least one of them a graph node, ready to be judged (S2). */
export interface NodeCandidate {
  /** What the pair compares: node against node, or node against its declared class. */
  readonly kind: NodeCandidateKind;
  /** The entity's own claim; always the node for both kinds. */
  readonly left: SemanticClaim;
  /** The other node, or the class's declaration. */
  readonly right: SemanticClaim;
  /** Stable identity of the candidate, order-independent for `node-node`. */
  readonly key: string;
  /** The left entity's stored name, so a finding can name a human-readable subject. */
  readonly leftName: string;
  /** The right entity's stored name, or the declared class's canonical spelling. */
  readonly rightName: string;
}

/** What one node retrieval selected: the candidates the cap admitted, and how many existed. */
export interface NodeCandidateSelection {
  /** The candidates handed to the classifier, sorted by key. */
  readonly candidates: readonly NodeCandidate[];
  /** How many candidates the ordering produced BEFORE the cap. */
  readonly totalCandidates: number;
  /** The cap that was applied; never negative. */
  readonly maxPairs: number;
}

/**
 * Projects one change-set node into the claim shape the classifier reads (S1, S2).
 *
 * The entity's ONLY stored assertion is its declared class, so that is the claim: the subject is
 * the entity, the predicate is the class it was declared with, and `objectId` stays absent because
 * the class is a label and not an entity row — naming a row id that does not exist would be a
 * fabricated reference a later reader could not resolve.
 *
 * @param node - The entity row, projected for the engine.
 * @returns The claim, whose force is the constant `core/claim-force.ts` names (O4).
 */
export function nodeClaimOf(node: GraphNode): SemanticClaim {
  return {
    id: node.id,
    subjectId: node.id,
    predicate: node.type,
    statement: `"${node.name}" is declared as "${node.type}"`,
    // The constants STAY here, deliberately (O4, S5). A relationship row states a force because a
    // document asserts something about the world; an entity row states a CLASS, and a class
    // declaration has no force to express — "Pagos is a SERVICE" is not a denial, a permission or
    // an obligation, and there is no ontology in this repository that declares one with modality.
    // Giving a node a polarity would invent a distinction nothing in the graph makes, which is the
    // fabrication `core/claim-force.ts` refuses everywhere else.
    polarity: "positive",
    modality: "asserted",
    context: { domainId: node.stackId },
    provenance: { sourceId: node.id },
  };
}

/**
 * The provenance of a class claim: the catalog version when there is one, the class name otherwise.
 *
 * @param declaration - The declared class.
 * @param version - The vocabulary's version, when it has one.
 * @returns The provenance record, with no span invented.
 */
function classProvenance(
  declaration: ClassDeclaration,
  version: string | undefined,
): { readonly sourceId: string } {
  return { sourceId: version === undefined ? `class:${declaration.name}` : `catalog:${version}` };
}

/**
 * Projects one declared class into a claim a node can be compared against (S3).
 *
 * The statement carries the definition verbatim when the vocabulary has one, because that prose is
 * the whole reason the comparison is worth paying for. A declaration that only names the class
 * produces a statement that says exactly that and no more: an invented meaning would be a meaning
 * no Stack declared, and a model judging against it would be judging a fiction.
 *
 * @param declaration - The declared class.
 * @param stackId - The stack whose vocabulary it is; the claim's only known context.
 * @param version - The vocabulary's version, when it has one.
 * @returns The claim, whose force is the same constant as a node's (O4: a class has no force).
 */
export function ontologyClaimOf(
  declaration: ClassDeclaration,
  stackId: string,
  version?: string,
): SemanticClaim {
  const meaning =
    declaration.definition === undefined || declaration.definition === ""
      ? `"${declaration.name}" is a declared entity type`
      : `"${declaration.name}" is defined as: ${declaration.definition}`;
  return {
    id: `class:${declaration.name}`,
    subjectId: declaration.name,
    predicate: "is-defined-as",
    statement: meaning,
    polarity: "positive",
    modality: "asserted",
    context: { domainId: stackId },
    provenance: classProvenance(declaration, version),
  };
}

/**
 * Indexes a vocabulary by its normalised class name, so a stored spelling resolves to it.
 *
 * The same normalisation `Ontology` applies to a declaration (`normalizeType`,
 * `core/ontology.ts:239`), reused rather than re-implemented: a stored type and a declared type
 * must resolve identically or a Stack's own classes stop matching its own declaration.
 *
 * @param vocabulary - The declared classes, when the caller supplied any.
 * @returns Class name to declaration, empty when there is no vocabulary.
 */
function classIndex(
  vocabulary: NodeClassVocabulary | undefined,
): ReadonlyMap<string, ClassDeclaration> {
  const index = new Map<string, ClassDeclaration>();
  for (const entry of vocabulary?.entityTypes ?? []) {
    const declaration = typeof entry === "string" ? { name: entry } : entry;
    index.set(normalizeType(declaration.name), declaration);
  }
  return index;
}

/**
 * The change set's own nodes, in the one order every candidate list is built from.
 *
 * Touched and same-stack only: an entity the compile did not write is not part of the diff, and an
 * entity of another stack is part of another graph.
 *
 * @param nodes - The entity rows the caller projected.
 * @param change - The compile's change set.
 * @returns The nodes that take part, sorted by row id.
 */
function touchedNodes(nodes: readonly GraphNode[], change: GraphChange): readonly GraphNode[] {
  const touched = new Set(change.touchedEntityIds);
  return nodes
    .filter((node) => node.stackId === change.stackId && touched.has(node.id))
    .sort((left, right) => compareCodeUnits(left.id, right.id));
}

/**
 * Compares two strings by code unit, never by `localeCompare`.
 *
 * @param left - One string.
 * @param right - The other.
 * @returns A negative number, zero, or a positive number, as `sort` expects.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Groups the touched nodes by their declared class, keeping the row-id order inside each group.
 *
 * Grouping uses the STORED spelling: two spellings of a class are two declarations as far as the
 * stored rows say, and folding them here would pair entities the graph never declared comparable.
 *
 * @param nodes - The touched nodes, already ordered by id.
 * @returns One group per distinct declared class, in first-seen order.
 */
function groupsByType(nodes: readonly GraphNode[]): readonly (readonly GraphNode[])[] {
  const groups = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    const group = groups.get(node.type);
    if (group === undefined) groups.set(node.type, [node]);
    else group.push(node);
  }
  return [...groups.values()];
}

/**
 * The `node-node` candidates of a change set: one per unordered pair of same-class nodes.
 *
 * @param nodes - The touched nodes, already ordered by id.
 * @param change - The compile's change set, which supplies the stack in the key.
 * @returns The candidates, in group order.
 */
function nodeNodeCandidates(
  nodes: readonly GraphNode[],
  change: GraphChange,
): readonly NodeCandidate[] {
  return groupsByType(nodes).flatMap((group) =>
    group.flatMap((left, index) =>
      group.slice(index + 1).map((right) => ({
        kind: "node-node" as const,
        left: nodeClaimOf(left),
        right: nodeClaimOf(right),
        key: [change.stackId, "node-node", left.id, right.id].join(KEY_SEPARATOR),
        leftName: left.name,
        rightName: right.name,
      })),
    ),
  );
}

/**
 * The `node-ontology` candidates of a change set: one per touched node whose class is declared.
 *
 * A class the vocabulary does not declare produces NO candidate, which is the pre-spend skip: there
 * is nothing to compare the node against, so the question cannot be asked and is not paid for.
 *
 * @param nodes - The touched nodes, already ordered by id.
 * @param change - The compile's change set.
 * @param vocabulary - The declared classes, when the caller supplied any.
 * @returns The candidates, in node order.
 */
function nodeOntologyCandidates(
  nodes: readonly GraphNode[],
  change: GraphChange,
  vocabulary: NodeClassVocabulary | undefined,
): readonly NodeCandidate[] {
  const declared = classIndex(vocabulary);
  const candidates: NodeCandidate[] = [];
  for (const node of nodes) {
    const declaration = declared.get(normalizeType(node.type));
    if (declaration === undefined) continue;
    candidates.push({
      kind: "node-ontology",
      left: nodeClaimOf(node),
      right: ontologyClaimOf(declaration, change.stackId, vocabulary?.version),
      key: [change.stackId, "node-ontology", node.id, declaration.name].join(KEY_SEPARATOR),
      leftName: node.name,
      rightName: declaration.name,
    });
  }
  return candidates;
}

/**
 * The node candidates one compile's change set retrieves, with what the cap removed (S1, S2, S3).
 *
 * @param nodes - The entity rows of the change set, projected by the caller.
 * @param change - The compile's change set, which scopes retrieval to its stack and its diff.
 * @param vocabulary - The Stack's declared classes; without one, only `node-node` pairs exist.
 * @param options - `maxPairs` bounds the output after sorting; defaults to
 * {@link DEFAULT_MAX_CANDIDATE_PAIRS}, and a non-positive value retrieves nothing.
 * @returns The kept candidates in key order, the pre-cap total, and the cap.
 */
export function selectNodeCandidates(
  nodes: readonly GraphNode[],
  change: GraphChange,
  vocabulary?: NodeClassVocabulary,
  options: { readonly maxPairs?: number } = {},
): NodeCandidateSelection {
  const touched = touchedNodes(nodes, change);
  const ordered = [
    ...nodeNodeCandidates(touched, change),
    ...nodeOntologyCandidates(touched, change, vocabulary),
  ].sort((left, right) => compareCodeUnits(left.key, right.key));
  const maxPairs = Math.max(0, options.maxPairs ?? DEFAULT_MAX_CANDIDATE_PAIRS);
  return { candidates: ordered.slice(0, maxPairs), totalCandidates: ordered.length, maxPairs };
}
