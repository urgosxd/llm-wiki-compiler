/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts
 * @description The grounds a decision between two sides may rest on, spelled in precedence order,
 * and the one pure rule that reads them (S3, S7).
 *
 * ## The rule this module exists to state
 *
 * When two sides of a contradiction cannot both stand, a decision between them must be grounded in
 * one of three things the owner named, verbatim: `recency / an explicit "this supersedes that" /
 * a human decision`. No fourth ground exists, and the ordering is fixed (L2 Q2, S3): a human
 * decision beats an explicit supersession mark, which beats recency.
 *
 * ## What is NEVER a ground: that the engine said so (S7)
 *
 * The engine asks; it does not answer (S7). A finding's severity, its confidence or the verdict of
 * any detector is a QUESTION about a pair, never an answer to it — so "the engine said so" is not a
 * member of {@link SOURCE_AUTHORITY_GROUNDS} and cannot be made one: there is no value to spell it
 * with, and anything offered in its place is refused by {@link admittedGroundOf}. This module
 * therefore never reads a `KgGraphState`, a finding, a severity or a verdict: it holds no import
 * of the projection and takes both grounds from the CALLER, as `claimForceOf` takes force from the
 * caller (`core/claim-force.ts`). Grounds are input, not something derived from stored state —
 * `KgResolutionState` (`core/kg-events/state.ts`) carries the decision, the reason, the time and
 * the actor, and no ground at all.
 *
 * ## A default would fabricate a ground nobody stated
 *
 * The trap this module guards is REEMPLAZAR without a decision: replacing a side on nothing but a
 * guess deletes a truth because of a false positive (S7). A missing ground is therefore REFUSED,
 * never completed into `recency` or anything else — defaulting here would record a justification
 * the caller never made. Absence, an unadmitted string and a near-miss all raise the one named
 * error, whose message names the three admitted grounds so a reader can fix the input without
 * reading this file.
 *
 * ## A tie is a gap, not a coin toss
 *
 * When both sides carry the same ground, no admitted ground decides between them. The policy says
 * so explicitly ({@link SourceAuthorityDecision} with `outcome: "undecided"`): it does not pick
 * the first side, does not pick the newer one, and above all does not fall back to the engine's
 * verdict — which is the one ground that is never a ground. What happens to a tied pair is a
 * product decision this module leaves open on purpose.
 */

/**
 * The three admitted grounds, spelled STRONGEST FIRST (S3, L2 Q2).
 *
 * A tuple and not an array, so {@link SourceAuthorityGround} derives from it: the ordering has one
 * definition — this line — and the precedence comparison reads index positions in it, so a ground
 * can never be ranked twice in two places.
 */
export const SOURCE_AUTHORITY_GROUNDS = [
  "human-decision",
  "explicit-supersedes",
  "recency",
] as const;

/** One admitted ground: a human decision, an explicit supersession mark, or recency. */
export type SourceAuthorityGround = (typeof SOURCE_AUTHORITY_GROUNDS)[number];

/**
 * A ground a caller supplied that this policy will not read (S3, S7).
 *
 * Named rather than a bare `Error` so a caller can tell a refused ground from a refused write, and
 * so the message can be the finding a reader acts on: which value, and which three grounds were
 * admitted instead.
 */
export class UnadmittedGroundError extends Error {
  /**
   * @param message - Why the ground was refused.
   */
  constructor(message: string) {
    super(message);
    this.name = "UnadmittedGroundError";
  }
}

/**
 * Whether a value is one of the three admitted grounds.
 *
 * Module-private: the admitted surface is {@link admittedGroundOf} and
 * {@link decideBySourceAuthority}, which both refuse rather than answer a boolean, and an export
 * with no consumer is dead code to `fallow:kg`.
 *
 * @param value - Anything a caller, a payload or a hand-written note supplied.
 * @returns `true` only for one of {@link SOURCE_AUTHORITY_GROUNDS}, matched exactly.
 */
function isSourceAuthorityGround(value: unknown): value is SourceAuthorityGround {
  return (
    typeof value === "string" && (SOURCE_AUTHORITY_GROUNDS as readonly string[]).includes(value)
  );
}

/**
 * The ground a caller stated, refusing anything this policy cannot read (S3, S7).
 *
 * There is no "unspecified" branch: absence is refused exactly like an unadmitted value, because
 * completing it would mean justifying a decision with a ground nobody stated. The refusal reads the
 * value WITHOUT trusting its type — a padded string, a number, a boolean or an object handed in
 * from untyped caller input is refused here, never allowed to raise a bare `TypeError` and never
 * rounded to a ground nobody stated.
 *
 * @param ground - The stated ground, as the caller supplied it.
 * @returns The same ground, admitted.
 * @throws {UnadmittedGroundError} When the ground is absent or outside the vocabulary.
 */
export function admittedGroundOf(ground: string | null | undefined): SourceAuthorityGround {
  const absent =
    ground === undefined ||
    ground === null ||
    (typeof ground === "string" && ground.trim() === "");
  if (absent) {
    throw new UnadmittedGroundError(
      `a decision needs a stated ground: none was given, and choosing one would fabricate the ` +
        `reason nobody stated — admitted grounds are ${SOURCE_AUTHORITY_GROUNDS.join(", ")}`,
    );
  }
  if (typeof ground !== "string" || !isSourceAuthorityGround(ground)) {
    throw new UnadmittedGroundError(
      `${JSON.stringify(ground)} is not an admitted ground: the admitted grounds are ` +
        `${SOURCE_AUTHORITY_GROUNDS.join(", ")} (strongest first), and what the engine said is ` +
        "never one of them",
    );
  }
  return ground;
}

/**
 * Which side of a decision the caller supplied, and the ground it admits for that side.
 *
 * `side` is opaque to this module: it is echoed back as the winner and never interpreted, so the
 * caller names its own sides (a claim id, a document id, a row id) in its own vocabulary.
 */
export interface SidedGround {
  /** Whatever the caller calls this side; never interpreted, never reordered. */
  readonly side: string;
  /** The ground the caller admits for this side, in the admitted vocabulary. */
  readonly ground: string;
}

/**
 * What the precedence decides, or that it decides nothing (S3).
 *
 * `decided` names the winning side and the ONE ground that decided it — never a mixture, and never
 * the engine's verdict. `undecided` is the tie: both sides hold the strongest ground in play, so no
 * admitted ground separates them.
 */
export type SourceAuthorityDecision =
  | {
      readonly outcome: "decided";
      /** The `side` value the caller supplied for the side the stronger ground decides. */
      readonly side: string;
      /** The admitted ground that decided it. */
      readonly ground: SourceAuthorityGround;
    }
  | {
      readonly outcome: "undecided";
      /** Both sides hold the same strongest ground; the pair is left to a caller's decision. */
      readonly reason: "tied-grounds";
    };

/**
 * The rank of an admitted ground, read from its position in {@link SOURCE_AUTHORITY_GROUNDS}.
 *
 * @param ground - An admitted ground.
 * @returns Its index, where a lower number is the stronger ground.
 */
function rankOf(ground: SourceAuthorityGround): number {
  return SOURCE_AUTHORITY_GROUNDS.indexOf(ground);
}

/**
 * Decide between two sides, each carrying the ground its caller admits for it (S3, S7).
 *
 * The stronger ground wins. Both grounds are read through {@link admittedGroundOf}, so an absent
 * or unadmitted ground on either side is refused before any comparison happens — the engine's
 * verdict cannot enter as a ground because it is not in the vocabulary, and nothing here reads one.
 *
 * @param left - One side and its stated ground.
 * @param right - The other side and its stated ground.
 * @returns The winning side and its ground, or the explicit undecided outcome for a tie.
 * @throws {UnadmittedGroundError} When either side's ground is absent or unadmitted.
 */
export function decideBySourceAuthority(
  left: SidedGround,
  right: SidedGround,
): SourceAuthorityDecision {
  const leftGround = admittedGroundOf(left.ground);
  const rightGround = admittedGroundOf(right.ground);
  const leftRank = rankOf(leftGround);
  const rightRank = rankOf(rightGround);
  if (leftRank === rightRank) return { outcome: "undecided", reason: "tied-grounds" };
  return leftRank < rightRank
    ? { outcome: "decided", side: left.side, ground: leftGround }
    : { outcome: "decided", side: right.side, ground: rightGround };
}
