/**
 * @file packages/llmwiki-kg/ts/src/core/accepted-wins-sql.ts
 * @description R5's `do update set` fragment, as the one expression both tables could use, kept out of
 * `document-consolidation.ts` when S25's binding pushed that file past the house `max-lines` cap.
 *
 * A RULE expressed as SQL, and the reason it lives alone: a reader checking R5's direction — "the row is
 * accepted once EITHER side accepts it, never the other way round" — should find the three columns
 * derived from the same two verdicts in one place, not inside a 400-line pass. It deliberately carries no
 * `insert` and no `update` keyword, so it is not mistaken for a writer by `writer-scan.ts`: the statement
 * that owns it is `relationshipUpsertSql`, in the pass, and the five-writer population stays five.
 */
import { sql } from "drizzle-orm";

/**
 * The `do update set` fragment that makes an acceptance survive a collision.
 *
 * A fragment and not three cases inline, so the three columns stay visibly ONE decision:
 * they are all derived from the same two verdicts — the stored row's and `excluded`'s —
 * which is what stops the triple from disagreeing. `ontology_rejection_reason_requires_rejected`
 * refuses a rejected row with no reason and an accepted row with one, so three independent
 * cases that disagreed would turn a re-ingest into a failed transaction instead of a
 * merely wrong class.
 *
 * The rule, in one direction only: the row is accepted once EITHER side accepts it. A
 * stored acceptance is never downgraded to a refusal, and a stored refusal IS upgraded when
 * a later document is admitted — a refusal is not permanent. Two rejections on one identity
 * keep the STORED one, the first this Stack ever recorded, for the same reason the predicate
 * is kept: `do update` does not rewrite what the first writer established.
 */
export const ACCEPTED_WINS_SET = sql`
  ontology_verdict = case
    when (ontology_relationships.ontology_verdict = 'accepted' or excluded.ontology_verdict = 'accepted')
    then 'accepted'
    else 'rejected'
  end,
  ontology_rejection_reason = case
    when (ontology_relationships.ontology_verdict = 'accepted' or excluded.ontology_verdict = 'accepted')
    then null
    else ontology_relationships.ontology_rejection_reason
  end,
  ontology_offending_type = case
    when (ontology_relationships.ontology_verdict = 'accepted' or excluded.ontology_verdict = 'accepted')
    then null
    else ontology_relationships.ontology_offending_type
  end
`;
