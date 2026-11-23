/**
 * @file packages/llmwiki-kg/ts/src/core/registry/types.ts
 * @description The vocabulary of the contradiction registry: the six case states, the row a case
 * becomes when it is read back, and the typed outcomes every write returns.
 *
 * ## Why the states are one closed list in one place
 *
 * `db/schema.sql` refuses any `state` outside these six with a check constraint, so a union declared
 * anywhere else is a second copy of the database's own knowledge and would drift from it silently —
 * the store would compile while every write raised. The list below is the SAME list, in the same
 * order, and {@link CaseState} is derived from it rather than written twice.
 *
 * ## Why a refusal is a value and not an exception
 *
 * An illegal transition is a caller's mistake in normal use — a stale read, a double click, a
 * decision taken twice — not a broken invariant of the store. It comes back as a value that names
 * both states, so the caller renders it to a human instead of catching a string, and so a test can
 * assert on the refusal without catching an exception. The database has the same rules, but reaching
 * it means the reason the caller gave was already lost: the constraint violation says `btrim`
 * failed, not "you left the reason blank", which is why the layer refuses first.
 *
 * ## Why the pair ids on a case are the CANONICAL ones
 *
 * An assessment's two ids follow the caller's order (`core/semantic/types.ts`). A CASE does not: its
 * `claim_a_id`/`claim_b_id` are the pair after `orderClaimPair`, so the row is byte-identical
 * whichever direction the caller used and the unique key on `(stack_id, contradiction_key)` cannot
 * be defeated by handing the same disagreement over the other way round.
 */
import type { SemanticClassification } from "../semantic/types.js";

/**
 * The six states a case can be in, in the order `db/schema.sql` declares them.
 *
 * The values are the literals the database stores, verbatim.
 */
export const CASE_STATES = [
  "detected",
  "under_review",
  "resolved",
  "unresolved",
  "false_positive",
  "reopened",
] as const;

/** One of the six states a case can be in. */
export type CaseState = (typeof CASE_STATES)[number];

/**
 * The tenant a write runs for: a Stack, identified by its id.
 *
 * Structurally typed to the single field {@link bindTenant} reads, so a `StackRow`, a resolved
 * `stacks` row or a bare `{ id }` all satisfy it without a cast, and nothing here can reach the
 * Stack's other columns and start rewriting them.
 */
export interface RegistryStack {
  /** The Stack's UUID. */
  readonly id: string;
}

/** One stored case, as a reader sees it. */
export interface ContradictionCase {
  /** The case's own id: stable across every state change. */
  readonly id: string;
  /** The Stack the disagreement belongs to. */
  readonly stackId: string;
  /** The `cck:` key minted from the canonically ordered pair. */
  readonly contradictionKey: string;
  /** Where the case is in its lifecycle. */
  readonly state: CaseState;
  /** The classification the case was opened with. */
  readonly classification: SemanticClassification;
  /** The confidence the case was opened with; carried for the reader, never a gate. */
  readonly confidence: number;
  /** One claim of the pair, in canonical order. */
  readonly claimAId: string;
  /** The other claim of the pair, in canonical order. */
  readonly claimBId: string;
  /** When the case was first opened. */
  readonly detectedAt: string;
  /** When the case last changed state; the store sets it explicitly, there is no trigger. */
  readonly updatedAt: string;
}

/** One append-only record of a case changing state, or of the case being opened. */
export interface CaseTransition {
  /** The transition's own id. */
  readonly id: string;
  /** The case this record belongs to. */
  readonly caseId: string;
  /** The state the case left; `null` for the opening record. */
  readonly fromState: CaseState | null;
  /** The state the case entered. */
  readonly toState: CaseState;
  /** Why the change happened, as the caller stated it. Never blank. */
  readonly reason: string;
  /** When the change was recorded. */
  readonly recordedAt: string;
}

/**
 * What opening a case needs from the caller.
 *
 * The pair is the caller's (S7): the registry accepts pairs and builds no retriever. The
 * classification and confidence are the assessment fields the case table stores, and the reason is
 * the text the opening transition records.
 */
export interface OpenCaseInput {
  /** One claim of the pair, in whatever order the caller has it. */
  readonly claimAId: string;
  /** The other claim of the pair. */
  readonly claimBId: string;
  /** How the two claims relate, as the classifier concluded. */
  readonly classification: SemanticClassification;
  /** How confident the classifier was; not correctness. */
  readonly confidence: number;
  /** Why this case is being opened. Must not be blank. */
  readonly reason: string;
}

/** What moving a case needs from the caller. */
export interface TransitionCaseInput {
  /** The case to move. */
  readonly caseId: string;
  /** The state the caller wants the case in. */
  readonly to: CaseState;
  /** Why the case is moving. Must not be blank. */
  readonly reason: string;
}

/**
 * One stored acceptance: the evidence set a decision covered, and the fingerprint of that set.
 *
 * The row is SINGLE per case (`unique_acceptance_per_case`): accepting a case again REPLACES it
 * rather than stacking a second decision on the same disagreement. `evidenceIds` is the canonical
 * set — deduped and sorted — so two callers who listed the same evidence differently wrote the same
 * row.
 */
export interface CaseAcceptance {
  /** The acceptance's own id; it survives a replacement, which updates the row in place. */
  readonly id: string;
  /** The case this decision was taken about. */
  readonly caseId: string;
  /** The evidence identities the decision covered, deduped and ascending by code unit. */
  readonly evidenceIds: readonly string[];
  /** The `ev1:` fingerprint of exactly {@link CaseAcceptance.evidenceIds}. */
  readonly evidenceFingerprint: string;
  /** When the decision was taken; a replacement moves it. */
  readonly acceptedAt: string;
}

/** What accepting a case needs from the caller. */
export interface AcceptCaseInput {
  /** The case being decided. */
  readonly caseId: string;
  /** The evidence identities the decision covers. Order and repeats are irrelevant. */
  readonly evidenceIds: readonly string[];
  /** Why the case is resolved. Must not be blank; it is the recorded reason. */
  readonly reason: string;
}

/**
 * How far a stored acceptance still covers the evidence its case stands on.
 *
 * `absent` is its own outcome and not a flavour of `stale`: most cases have never been accepted, and
 * a caller that folded the two together would report "the decision went out of date" about a
 * decision nobody ever took. Only a `live` acceptance silences a finding; `stale` and `absent` both
 * re-report.
 */
export type AcceptanceStatus = "live" | "stale" | "absent";

/** What the current evidence does to the decision already taken about a case. */
export type AcceptanceVerdict =
  | {
      /** No acceptance was ever recorded for this case. */
      readonly status: "absent";
      /** A finding with no acceptance behind it is never silenced. */
      readonly mustReport: true;
    }
  | {
      /** The recorded fingerprint is the current one: the decision covers exactly this evidence. */
      readonly status: "live";
      /** The stored acceptance, as the database has it. */
      readonly acceptance: CaseAcceptance;
      /** The decision holds, so the finding stays silent. */
      readonly mustReport: false;
    }
  | {
      /** The evidence set has changed since the decision: it no longer covers the case. */
      readonly status: "stale";
      /** The stored acceptance, whose fingerprint no longer matches. */
      readonly acceptance: CaseAcceptance;
      /** The fingerprint the current evidence derives, for the reader of a report. */
      readonly currentFingerprint: string;
      /** The decision no longer holds, so the finding re-reports. */
      readonly mustReport: true;
    };

/** What accepting a case produced. */
export type AcceptCaseOutcome =
  | {
      readonly ok: true;
      /** The case after the decision, in `resolved`. */
      readonly case: ContradictionCase;
      /** The acceptance recorded, canonical set and fingerprint included. */
      readonly acceptance: CaseAcceptance;
    }
  | { readonly ok: false; readonly refusal: RegistryRefusal };

/** What refreshing a case produced. */
export type RefreshCaseOutcome =
  | {
      readonly ok: true;
      /** The case after the call: `reopened` when this call recorded the change, else unchanged. */
      readonly case: ContradictionCase;
      /** What the current evidence does to the decision already taken. */
      readonly verdict: AcceptanceVerdict;
      /** The record this call appended to the history, or `undefined` when it appended none. */
      readonly transition: CaseTransition | undefined;
      /** `true` when this call moved a decided case to `reopened`. */
      readonly refreshed: boolean;
    }
  | { readonly ok: false; readonly refusal: RegistryRefusal };

/** Why a write was refused. */
export type RegistryRefusal =
  | {
      /** The caller supplied no reason, or only whitespace. */
      readonly code: "blank_reason";
      /** What the caller did wrong, in one line. */
      readonly message: string;
    }
  | {
      /** The case cannot move between those two states. */
      readonly code: "illegal_transition";
      /** The state the case is in now. */
      readonly from: CaseState;
      /** The state the caller asked for. */
      readonly to: CaseState;
      /** What the caller asked for and what the case allows, in one line. */
      readonly message: string;
    }
  | {
      /** No case with that id exists in this Stack. */
      readonly code: "case_not_found";
      /** The id the caller named. */
      readonly caseId: string;
      /** What went wrong, in one line. */
      readonly message: string;
    };

/** What opening a case produced. */
export type OpenCaseOutcome =
  | {
      readonly ok: true;
      /** The case, as stored. Unchanged when it already existed. */
      readonly case: ContradictionCase;
      /** `true` when this call is what created the case. */
      readonly opened: boolean;
    }
  | { readonly ok: false; readonly refusal: RegistryRefusal };

/** What moving a case produced. */
export type TransitionCaseOutcome =
  | {
      readonly ok: true;
      /** The case after the change. */
      readonly case: ContradictionCase;
      /** The record this call appended. */
      readonly transition: CaseTransition;
    }
  | { readonly ok: false; readonly refusal: RegistryRefusal };
