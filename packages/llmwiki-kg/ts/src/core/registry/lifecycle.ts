/**
 * @file packages/llmwiki-kg/ts/src/core/registry/lifecycle.ts
 * @description The case state machine: which of the six states a case may move to, and the typed
 * refusal for every move it may not make.
 *
 * ## Why the table is the whole rule
 *
 * A state machine written as a series of `if`s in a store method is a rule nobody can read off: the
 * question "may a resolved case go back under review?" has to be answered by tracing the writes. The
 * table below answers it in one line per state, and the store consults it instead of deciding
 * anything itself, so the same table is what a test enumerates over the full cross product of states.
 *
 * ## The shape of the lifecycle, and why it is not a line
 *
 * `detected` is reached by OPENING a case and never by a transition, so nothing targets it. From
 * `detected` a human can take it under review, or decide it outright — a case that is obviously a
 * false positive should not have to be "reviewed" first. `under_review` is the only state that
 * requires a human, and from it a case can be decided. All three decided states can only go to
 * `reopened`, which is where new evidence puts a decision that no longer holds, and `reopened` goes
 * back under review. That is S3's chain, and every edge out of a decided state passes through a
 * state that says the decision was questioned.
 *
 * `reopened` is a state a case RETURNS to, never a new case: the id and the `cck:` key survive, which
 * is what makes "the same disagreement, decided again" one row instead of two (S2).
 *
 * ## Why the refusals are values
 *
 * The store returns them, it does not throw them: an illegal move is a caller's stale view of the
 * case, not a broken invariant, and the caller has to render it to a human. Each refusal names both
 * states, because "illegal transition" alone tells the person who asked nothing.
 *
 * The database enforces the same rules (a check constraint on the states, a non-blank check on the
 * reason) and these refusals exist BEFORE it: a constraint violation reported from Postgres names the
 * constraint, not the caller's mistake, which is exactly the wrong message for a blank reason.
 */
import { CASE_STATES } from "./types.js";
import type { CaseState, RegistryRefusal } from "./types.js";

/** Every state a case may move to from each state, and nothing else. */
export const ALLOWED_TRANSITIONS: Readonly<Record<CaseState, readonly CaseState[]>> = {
  detected: ["under_review", "resolved", "unresolved", "false_positive"],
  under_review: ["resolved", "unresolved", "false_positive"],
  resolved: ["reopened"],
  unresolved: ["reopened"],
  false_positive: ["reopened"],
  reopened: ["under_review"],
};

/**
 * Is `value` one of the six states?
 *
 * @param value - Whatever a caller or a row carries.
 * @returns `true` when it is a declared state.
 */
export function isCaseState(value: unknown): value is CaseState {
  return typeof value === "string" && (CASE_STATES as readonly string[]).includes(value);
}

/**
 * Why `from` may not move to `to`, or `undefined` when it may.
 *
 * @param from - The state the case is in.
 * @param to - The state the caller asked for.
 * @returns The refusal, naming both states and what `from` allows instead.
 */
export function transitionRefusal(from: CaseState, to: CaseState): RegistryRefusal | undefined {
  const allowed = ALLOWED_TRANSITIONS[from];
  if (allowed.includes(to)) return undefined;
  return {
    code: "illegal_transition",
    from,
    to,
    message: `a case cannot move from ${from} to ${to}; from ${from} it may only go to ${allowed.join(", ")}`,
  };
}

/**
 * Why `reason` cannot be recorded, or `undefined` when it can.
 *
 * A blank reason is refused here rather than by the database's `btrim(reason) <> ''` check, so the
 * caller reads their own mistake instead of a constraint violation.
 *
 * @param reason - The text the caller supplied.
 * @returns The refusal when the reason is empty or whitespace only.
 */
export function blankReasonRefusal(reason: string): RegistryRefusal | undefined {
  if (reason.trim() !== "") return undefined;
  return {
    code: "blank_reason",
    message: "a case state change has to say why it happened; the caller supplied a blank reason",
  };
}
