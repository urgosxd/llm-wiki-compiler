/**
 * Versioned answer-body diagnostics and internal resolution snapshot contracts.
 * Identities reuse the viewer's existing PageId; a report describes link targets,
 * not factual support or permission to publish a generated answer.
 */
import type { PageId } from "../viewer/types.js";

/** Retained default page metadata in production collector order. */
export interface RetainedCitationTarget {
  /**
   * The target's identity.
   *
   * WIDER THAN {@link PageId} ON PURPOSE, and it must stay that way — but for a narrower
   * reason than "we publish there", because NOTHING PUBLISHES TO `queries/` ANY MORE. S6 is
   * settled rather than OPEN: `query --save` is refused (`SAVED_ANSWER_REFUSAL`,
   * `commands/query-save.ts`) and the `queries/<slug>` identity minting was deleted from
   * `answer-publication.ts`. The literal survives HERE purely as a TOLERANT READER: a
   * manifest or review candidate persisted before the removal must still parse and still
   * name its own target. It is a stored identity, not a page category, so it lives in this
   * type rather than widening the shared {@link PageId} back to a value the collectors can
   * no longer produce.
   */
  id: PageId | `queries/${string}`;
  pageDirectory: "concepts" | "queries";
  slug: string;
  aliases?: readonly string[];
}

/** Exact normalized eventual target of an admitted default/query proposal. */
export interface PendingCitationTarget { target: string; candidateId: string }

/** Fresh resolution data; collecting it never acquires a mutation lock. */
export interface AnswerCitationIndex {
  retained: readonly RetainedCitationTarget[];
  pending: readonly PendingCitationTarget[];
}

/** One unique normalized target recognized in the answer body. */
export type AnswerCitation =
  | { target: string; status: "resolved"; pageId: PageId }
  | { target: string; status: "pending"; candidateIds: string[] }
  | { target: string; status: "broken" };

/** Diagnostics in first-occurrence order; an empty list is not verified support. */
export interface AnswerCitationReport { version: 1; citations: AnswerCitation[] }
