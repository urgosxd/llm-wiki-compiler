/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/merges.ts
 * @description The merge rules, as pure functions of the stored value and the incoming fact: R1
 * edge confidence, R2 edge description, R3 node confidence bump, R4 node description, R5 verdict
 * precedence, R6 the surviving predicate.
 *
 * ## Why these are here and not in the emitter
 *
 * Every one of these rules lives inside SQL today — `greatest(confidence)` in an `on conflict do
 * update set`, `staysAdmitted` as a `case` expression, `min(1.0, stored + 0.05)` in TypeScript
 * beside an upsert that decides whether it runs at all. Under event sourcing the write path stops
 * deciding: a command reads the projection, chooses which event to emit, and the RULE becomes a pure
 * function of `(state, event)` (S5). If any of it stayed in the emitter, two emitters could merge one
 * fact two ways and a rebuild would have no way to tell a decision from a fact.
 *
 * ## Why `greatest` and `min` are not "just arithmetic"
 *
 * - **R1** an edge's confidence is `greatest(stored, incoming)`, so a weaker assertion can never
 *   downgrade a stronger one.
 * - **R2** the description is replaced only when the incoming confidence is STRICTLY higher — `>`,
 *   not `>=` — so an equal-confidence restatement keeps the words already stored.
 * - **R3** a node's confidence is `min(1.0, stored + 0.05)` per NEW contribution, and the incoming
 *   number is never the new value: a corroboration is agreement, not a measurement.
 * - **R4** a node's description is replaced only when STRICTLY longer, and a stored NULL reads as
 *   the empty string (the update always writes a string back).
 * - **R5** a row is accepted once EITHER side accepts it. A stored acceptance is never downgraded, a
 *   stored refusal IS upgraded, and two refusals keep the FIRST one's reason — `excluded` never
 *   rewrites what the first writer established.
 * - **R6** the first predicate survives a collision, because `do update` does not list it.
 * - **R7** a fact that STATES a subject again re-opens a CLOSED validity, and moves nothing else.
 *
 * ## Why the same precedence serves both tables
 *
 * R5 is ONE rule seen on two tables: `ACCEPTED_WINS_SET` for edges and `staysAdmitted` for nodes are
 * the same two-verdict test, and a change to it must move both or neither. {@link staysAdmitted} is
 * therefore the only place the direction lives; the two tables differ only in whether an admission
 * also replaces a refused TYPE, which is `entityUpdateSql`'s `type = case ...` and has no counterpart
 * on the edge upsert.
 */
import type { OntologyVerdict } from "../../schema.js";
import { ACCEPTED_CLASS } from "./vocabulary.js";
import type { KgClass } from "./vocabulary.js";

/** The bump one new contribution adds to a node's confidence (R3). */
const NODE_CONFIDENCE_BUMP = 0.05;

/**
 * The bump an approved proposal adds to an existing node's confidence.
 *
 * A SECOND constant, not a second use of R3's: `core/consolidation.ts` computes
 * `min(1.0, existing + 0.1)` and runs it on EVERY approval, with no contribution to gate it on. A
 * rule with a different number and a different gate is a different fact, which is why it is stated
 * by `NodeApproved` rather than by `NodeCorroborated` (S5, S20d).
 */
const APPROVAL_CONFIDENCE_BUMP = 0.1;

/**
 * R1 — the edge confidence after one more assertion: never lower than either side.
 *
 * @param stored - The confidence the row holds.
 * @param incoming - The confidence this assertion states.
 * @returns `greatest(stored, incoming)`.
 */
export function edgeConfidence(stored: number, incoming: number): number {
  return Math.max(stored, incoming);
}

/**
 * R2 — the edge description after one more assertion.
 *
 * @param stored - The description the row holds.
 * @param incoming - The description this assertion proposes.
 * @param storedConfidence - The confidence the row held BEFORE this merge.
 * @param incomingConfidence - The confidence this assertion states.
 * @returns The incoming description only when the incoming confidence is strictly higher.
 */
export function edgeDescription(
  stored: string | null,
  incoming: string | null,
  storedConfidence: number,
  incomingConfidence: number,
): string | null {
  return incomingConfidence > storedConfidence ? incoming : stored;
}

/**
 * R3 — the node confidence after one NEW contribution.
 *
 * @param stored - The confidence the row holds.
 * @returns `min(1.0, stored + 0.05)`.
 */
export function bumpedNodeConfidence(stored: number): number {
  return Math.min(1, stored + NODE_CONFIDENCE_BUMP);
}

/**
 * R4 — the node description after one NEW contribution.
 *
 * @param stored - The description the row holds, possibly NULL.
 * @param candidate - The description this contribution proposes, possibly NULL.
 * @returns The candidate when non-empty and strictly longer, otherwise the stored description with
 *   NULL read as the empty string — which is what the update writes back either way.
 */
export function nodeDescription(stored: string | null, candidate: string | null): string {
  const base = stored ?? "";
  const incoming = candidate ?? "";
  return incoming !== "" && incoming.length > base.length ? incoming : base;
}

/**
 * The node confidence after one approved proposal.
 *
 * Measured against `core/consolidation.ts`'s `updateEntity`: `Math.min(1.0, Number(confidence) +
 * 0.1)`, ungated — the same double arithmetic, so the fold reproduces the number the writer handed
 * Postgres rather than a rounded one.
 *
 * @param stored - The confidence the row holds.
 * @returns `min(1.0, stored + 0.1)`.
 */
export function approvedNodeConfidence(stored: number): number {
  return Math.min(1, stored + APPROVAL_CONFIDENCE_BUMP);
}

/**
 * The validity a restating fact writes: open, which is `retired_at = null` one layer down.
 *
 * A constant rather than a bare `false` inside {@link restatedValidity} so the rule reads as a
 * decision about validity instead of as a negation.
 */
const RESTATEMENT_OPENS = false;

/**
 * R7 — the validity a record holds after a fact that STATES IT AGAIN.
 *
 * The revival rule, and the only place it lives. `document-consolidation.ts`'s corroboration
 * update, its edge upsert, `core/consolidation.ts`'s approval update and its edge upsert all
 * carry `retired_at = null`, because a retired row is KEPT (`db/migration_kg_retirement.sql`) and
 * the identity constraint keeps answering for it: a re-ingest of a forgotten source and a brand-new
 * source declaring the same identity both reach that row. Under the flip the projection is the only
 * writer, so the fold's answer IS the row's; while both sides exist they must not hold two
 * opinions, which is exactly L28's item 1 — `NodeApproved` re-opened nothing while `updateEntity`
 * cleared the mark, and `retired_at` was not a compared column until S22 made it one.
 *
 * What it deliberately does NOT say. A restatement re-opens validity and nothing adjacent: a revived
 * node keeps its confidence, its description and its class, the attribution closure is re-opened by
 * the fact that states the DOCUMENT (`DocumentAttached`), and a revival is not a corroboration of a
 * number (S24a). One field, one direction, one place.
 *
 * @param stored - The validity the record holds: `true` when it is retired.
 * @returns The validity the record holds after the restating fact.
 */
export function restatedValidity(stored: boolean): boolean {
  return stored ? RESTATEMENT_OPENS : stored;
}

/**
 * R3, as the WRITE PATH applies it: the confidence after one recorded contribution.
 *
 * The arithmetic is {@link bumpedNodeConfidence}'s, so the two sides of the migration cannot drift by
 * a constant; what the write path has to state explicitly is the GATE. The fold reads the gate off
 * `contributors`, a set that never loses a member — so a document that leaves and returns the same
 * text is a member it already holds, and R3 does not run. The statement that records the
 * contribution cannot read that set; it reports which of the three cases it was
 * (`graph-support.ts`'s `ContributionOutcome`), and only `new` is a second agreement (S24a).
 *
 * @param stored - The confidence the row holds.
 * @param isNewContribution - Whether this document had never stated the subject before.
 * @returns The confidence the row keeps or gains.
 */
export function contributionConfidence(stored: number, isNewContribution: boolean): number {
  return isNewContribution ? bumpedNodeConfidence(stored) : stored;
}

/**
 * R4, as the WRITE PATH applies it: the description a recorded contribution writes.
 *
 * {@link nodeDescription} is the rule, and a revival brings the same words that were already
 * compared, so it writes the stored text back — including the `''` a stored NULL becomes, because
 * the update writes the column either way (measured on the oracle).
 *
 * @param stored - The description the row holds, possibly NULL.
 * @param candidate - The description this contribution proposed, possibly NULL.
 * @param competes - Whether this contribution may replace the stored text at all.
 * @returns The text the row keeps or gains.
 */
export function contributionDescription(
  stored: string | null,
  candidate: string | null,
  competes: boolean,
): string {
  return competes ? nodeDescription(stored, candidate) : stored ?? "";
}

/**
 * R5's precedence, in one place for both tables.
 *
 * @param stored - The verdict the row holds.
 * @param incoming - The verdict this assertion carries.
 * @returns True when the row is accepted after the merge.
 */
function staysAdmitted(stored: OntologyVerdict, incoming: OntologyVerdict): boolean {
  return stored === "accepted" || incoming === "accepted";
}

/**
 * R5 — the class a row holds after one more verdict.
 *
 * @param stored - The class the row holds.
 * @param incoming - The class this assertion carries.
 * @returns The merged class: all three columns derived from the same two verdicts, so the triple can
 *   never disagree (the CHECK would otherwise turn a re-ingest into a failed transaction).
 */
export function mergedClass(stored: KgClass, incoming: KgClass): KgClass {
  // The two refusals arm keeps the STORED triple: `excluded` never rewrites what the first writer
  // established, which is why a second refusal cannot replace the first reason.
  return staysAdmitted(stored.verdict, incoming.verdict) ? ACCEPTED_CLASS : stored;
}

/**
 * The node `type` a verdict merge leaves: replaced only when a REFUSAL is upgraded.
 *
 * An admission never rewrites the label an earlier admission established, which is why a stored
 * acceptance keeps its type when a later document refuses the identity.
 *
 * @param storedVerdict - The verdict the row holds.
 * @param incomingVerdict - The verdict this assertion carries.
 * @param storedType - The `type` the row holds.
 * @param incomingType - The `type` this assertion states.
 * @returns The type the row keeps.
 */
export function mergedNodeType(
  storedVerdict: OntologyVerdict,
  incomingVerdict: OntologyVerdict,
  storedType: string,
  incomingType: string,
): string {
  return storedVerdict === "rejected" && incomingVerdict === "accepted" ? incomingType : storedType;
}
