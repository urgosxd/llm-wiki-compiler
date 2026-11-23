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

/**
 * Every state a case may move to from each state, and nothing else.
 *
 * Module-private on purpose: the matrix is reached through {@link transitionRefusal} and
 * {@link pathToState}, which are the two questions a caller actually asks, and an exported table
 * would invite a caller to walk it and re-derive the rules the refusals already state.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<CaseState, readonly CaseState[]>> = {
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
 * The states a case must pass through to get from `from` to `to`, in order, `to` last.
 *
 * Empty when the case is already there. This is what lets a decision be RE-taken without editing
 * the matrix: accepting a case that was reopened cannot jump straight to `resolved`, because the
 * matrix says a decided case returns to review before it is decided again — so the route is walked
 * and every step is recorded with its own reason, instead of a rule being softened to make one
 * caller's write shorter.
 *
 * The search is breadth-first over {@link ALLOWED_TRANSITIONS}, so the route is a shortest one and
 * the walk cannot invent an edge the matrix does not have.
 *
 * @param from - The state the case is in.
 * @param to - The state wanted.
 * @returns The states to enter, in order; empty when `from` is already `to`.
 * @throws When the matrix makes `to` unreachable from `from`, which no pair of the six is.
 */
export function pathToState(from: CaseState, to: CaseState): readonly CaseState[] {
  if (from === to) return [];
  const visited: CaseState[] = [from];
  const queue: CaseState[][] = [[from]];
  while (queue.length > 0) {
    const route = queue.shift();
    if (route === undefined) break;
    const head = route[route.length - 1];
    if (head === undefined) continue;
    for (const next of ALLOWED_TRANSITIONS[head]) {
      if (next === to) return [...route.slice(1), next];
      if (visited.includes(next)) continue;
      visited.push(next);
      queue.push([...route, next]);
    }
  }
  throw new Error(`the lifecycle matrix has no route from ${from} to ${to}`);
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
