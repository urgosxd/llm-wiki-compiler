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
   * WIDER THAN {@link PageId} ON PURPOSE, and it must stay that way: the wiki declares
   * one page category, but a validated answer is still published to `queries/<slug>`
   * (`answer-publication.ts`), because where saved answers belong is an OPEN product
   * decision (`odd/tasks/wiki-concepts-only.md`, S6). So the citation index has to be
   * able to name that target. This is the persisted answer-publication identity, not a
   * page category, and the literal lives HERE rather than widening the shared type
   * back to a value the collectors can no longer produce.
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
