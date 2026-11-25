/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/types.ts
 * @description Slice 1's record and its tuning constants: one proposed page link, and the numbers
 * that make its score a function of stored structure only.
 *
 * ## What a candidate is, and what it is not
 *
 * A candidate says "the text `<anchorText>` sits in source chunk `<chunkRef>` and could carry a link
 * to the page `<pageSlug>`". It is a SUGGESTION: this module computes and returns it, and nothing
 * here or downstream writes it (S1). The precedent is `KgFinding`: a computed record that only an
 * acceptance ever persists.
 *
 * ## Why every number below is a named constant
 *
 * The score is a weighted blend of two counts that come straight out of `kg_evidence`: how many
 * chunks of the Stack mention the pair (occurrence), and how many distinct documents do (breadth).
 * Both are unbounded, so each is divided by a saturation constant and clamped at 1 before the blend;
 * the weights sum to their own total, so the blend lands in `[0, 1]` by construction. Writing `0.6`
 * or `/ 4` inline instead would be a magic number, and the campaign rejects those by rule.
 *
 * ## Possible fields
 *
 * The five fields below are the REQUIRED ones. The assignment names them and forbids none of the
 * others; a later slice may add to the record only if its own spec asks for it.
 */

/**
 * One proposed page link: a mention of an entity in a source chunk, and the page it could link to.
 *
 * Every value is read from stored rows — an `entity_pages` row, an `ontology_entities` row and the
 * `kg_evidence` row of the mention — so the same Stack produces the same candidates on every call.
 */
export interface LinkCandidate {
  /** The page address segment of the TARGET entity: `entity_pages.entity_name`, verbatim. */
  readonly pageSlug: string;
  /** `ontology_entities.id` of the TARGET entity, the id every edge is keyed by. */
  readonly entityId: string;
  /** The mention text found in the SOURCE chunk: the `kg_evidence.evidence_text` of the target. */
  readonly anchorText: string;
  /** `<document_id>:<chunk_index>` of the SOURCE chunk the mention was read from. */
  readonly chunkRef: string;
  /** Deterministic structural score in `[0, 1]`; see {@link LINK_CANDIDATE_OCCURRENCE_WEIGHT}. */
  readonly score: number;
}

/** How the generator is called. Every field is optional, and the defaults are total. */
export interface DetectLinkCandidatesOptions {
  /** Maximum number of candidates returned, after ordering. Must be a positive integer. */
  readonly limit?: number;
}

/** How many candidates a call returns when the caller names no `limit`. */
export const LINK_CANDIDATE_DEFAULT_LIMIT = 50;

/** Weight of the occurrence half of the score: how many chunks mention the pair. */
export const LINK_CANDIDATE_OCCURRENCE_WEIGHT = 3;

/** Weight of the breadth half of the score: how many distinct documents mention the pair. */
export const LINK_CANDIDATE_BREADTH_WEIGHT = 2;

/** Chunk count at which the occurrence half reaches 1, and stops growing. */
export const LINK_CANDIDATE_OCCURRENCE_SATURATION = 4;

/** Document count at which the breadth half reaches 1, and stops growing. */
export const LINK_CANDIDATE_BREADTH_SATURATION = 2;

/** The highest score any candidate can reach, used by callers as the scale's top. */
export const LINK_CANDIDATE_MAX_SCORE = 1;
