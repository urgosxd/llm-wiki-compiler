/**
 * Query publication owns exactly one outcome: the refusal of `query --save`.
 *
 * There is no staging destination and no saved destination. A validated answer used to
 * publish into `wiki/queries/`, and S6 — the last ruling of `odd/tasks/wiki-concepts-only.md`
 * — removed that category from the wiki: an answer is *derived*, a concept is *compiled
 * source knowledge*, so the save is REFUSED rather than redirected into `concepts`.
 *
 * The refusal takes no mutation lock and runs no citation validation, on purpose. A lock
 * orders writers and there is no write; a citation check decides whether a document may be
 * written and no document will be. Either would be the debris a refusal must not leave, and
 * a lock taken to refuse would also serialize a read the answer still needs.
 */
import type { QueryResult } from "../utils/types.js";
import { SAVED_ANSWER_REFUSAL } from "./query-save.js";

/** The refusal code every consumer can branch on, declared in `QueryResult`. */
export const SAVED_ANSWER_REFUSAL_CODE = "answers-not-persisted";

type PublicationResult = Pick<QueryResult, "publicationRefusal">;

/** What the query pipeline asks for when a caller requested `--save`. */
interface QueryPublicationOptions {
  root: string;
  question: string;
  answer: string;
  save: boolean;
  document?: string;
  /**
   * Environment naming the Stack the query belongs to.
   *
   * No longer read: this path validates nothing and writes nothing, so there is no
   * Stack-scoped index to regenerate and no row to address. It stays in the shape because
   * the query pipeline passes one resolved environment to every step of one answer, and a
   * caller that had to special-case this step is the drift this file exists to prevent.
   */
  env?: NodeJS.ProcessEnv;
}

/**
 * Refuse the requested save, keeping the generated answer.
 *
 * The answer is already produced by the time this runs, and a refusal preserves it: the
 * caller receives the answer with a refusal instead of a page. Nothing is locked, nothing
 * is validated, nothing is written, and `saved` is never set. A query that did NOT ask to
 * save is left untouched, so a plain query carries no refusal at all.
 *
 * @returns The refusal for a requested save, or no publication fields for any other query.
 */
export function maybeSaveQueryPage(options: QueryPublicationOptions): PublicationResult {
  if (!options.save) return {};
  return { publicationRefusal: { code: SAVED_ANSWER_REFUSAL_CODE, targets: [], message: SAVED_ANSWER_REFUSAL } };
}
