/**
 * @file test/fixtures/ingest-job-contradictions-payload.meta.ts
 * @description The provenance of the frozen contradictions payload beside it: what each member is,
 * who wrote it, and whether a panel may use it — per member, never one file-level verdict.
 *
 * ## Why this artifact exists at all
 *
 * The committed fixtures carried `contradictions.reported: []`, so a panel rendering against them
 * never saw the identity the producer now writes: the wire changed and no committed artifact showed
 * it. This pair closes that gap — a payload with TWO distinct contradicted findings on BOTH
 * `questions[]` and `reported[]`, and this file saying what a reader may do with each member.
 *
 * ## The three declarations, and the sentence they hang on
 *
 * `panelMustTreatAsNotReal` — the member's VALUE is sample content written by hand, so a panel must
 * never render it as a measurement of the user's graph, and must never offer it as a live handle.
 * `joinKeyUsableAcrossSurfaces` — whether the member may pair an entry on one surface with an entry
 * on the other.
 * `origin` — `pipeline` when the fixture reproduces a member the producer always writes, in shape and
 * in contract; `hand-frozen` when nobody produced the value and it is sample data.
 *
 * The pre-cutover sentence these labels rest on, in the words the record's own declaration uses
 * (`services/ingest/jobs/types.ts`, `JobContradictionFinding.findingId`): **absence means the record
 * was written before the cutover, and a reader must treat the member as UNKNOWN — never as "this
 * finding has no identity"**. So `findingId` is absent from NO entry here: this fixture is written
 * after the cutover, and every listed entry carries it.
 *
 * ## What is NOT here, on purpose
 *
 * No page population: `findingsByDimension` rows are a different population (a row is trimmed from a
 * `LintResult`, which declares no id member), so no page row is frozen with an id fabricated for it.
 * No `token`: a token exists only while a GRAVE block is open, and both judgements here are `MEDIUM`.
 */
import payload from "./ingest-job-contradictions-payload.json" with { type: "json" };

import type { JobContradictionState } from "../../packages/wiki/src/services/ingest/jobs/types.js";

/** The `evaluated` arm this payload belongs to: the only one that carries lists. */
export type EvaluatedContradictions = Extract<JobContradictionState, { status: "evaluated" }>;

/** One member's standing: who wrote it, and what a reader may do with it. */
export interface MemberProvenance {
  /** The member, qualified by the surface it sits on. */
  readonly member: string;
  /** `pipeline` when the producer always writes it, `hand-frozen` when the value is sample data. */
  readonly origin: "pipeline" | "hand-frozen";
  /** May a panel pair an entry of one surface with an entry of another by THIS member? */
  readonly joinKeyUsableAcrossSurfaces: boolean;
  /** Must a panel refuse to present this value as a measurement or a live handle? */
  readonly panelMustTreatAsNotReal: boolean;
  /** Why that standing follows, in one sentence. */
  readonly why: string;
}

/**
 * One row per member, per surface.
 *
 * `findingId` is the ONLY join key: pairing by `rule`, `subject` or `message` would be a heuristic,
 * and a heuristic merge hides one finding behind another — which is the whole defect this wire change
 * exists to remove.
 */
export const PROVENANCE: readonly MemberProvenance[] = [
  {
    member: "questions[].findingId / reported[].findingId",
    origin: "hand-frozen",
    joinKeyUsableAcrossSurfaces: true,
    panelMustTreatAsNotReal: true,
    why: "the value's FORMAT and role are the pipeline's, but it names no stored row, so it joins the two surfaces here and resolves nothing anywhere.",
  },
  {
    member: "questions[].rule / reported[].rule",
    origin: "pipeline",
    joinKeyUsableAcrossSurfaces: false,
    panelMustTreatAsNotReal: false,
    why: "it is the constant id the engine declares for a judged contradiction, so a panel may render it as the rule that raised the finding.",
  },
  {
    member: "questions[].threat / reported[].threat",
    origin: "pipeline",
    joinKeyUsableAcrossSurfaces: false,
    panelMustTreatAsNotReal: false,
    why: "`MEDIUM` is the tier the engine answers for a frequent judgement, and it is why this same finding reaches BOTH surfaces; the tier is a declared class, not a count.",
  },
  {
    member: "questions[].subject / reported[].subject",
    origin: "hand-frozen",
    joinKeyUsableAcrossSurfaces: false,
    panelMustTreatAsNotReal: true,
    why: "sample text: the producer's subject is the pair's candidate key, and matching on it across surfaces would be the forbidden heuristic.",
  },
  {
    member: "questions[].message / reported[].message",
    origin: "hand-frozen",
    joinKeyUsableAcrossSurfaces: false,
    panelMustTreatAsNotReal: true,
    why: "sample text: a produced message quotes both stored assertions verbatim, which no frozen artifact can.",
  },
];

/** The prefix every stamped finding id carries, so a hand-edited id is caught on load. */
const ID_PREFIX = "kgf:";

/** Sixteen hex characters is the whole tail an id carries (16 of the digest's 64). */
const ID_TAIL = /^[0-9a-f]{16}$/;

/**
 * Refuse a payload whose ids could not have been minted.
 *
 * Validation lives HERE, beside the data, so a hand edit that changed an id to something the producer
 * cannot produce fails at load rather than passing as a silent difference in what a panel receives.
 *
 * @param state - The parsed payload.
 * @returns The same payload, narrowed to its `evaluated` arm.
 */
export function assertFixtureIds(state: EvaluatedContradictions): EvaluatedContradictions {
  const ids = [...state.questions, ...state.reported].map((entry) => entry.findingId);
  for (const id of ids) {
    if (typeof id !== "string" || !id.startsWith(ID_PREFIX) || !ID_TAIL.test(id.slice(ID_PREFIX.length))) {
      throw new Error(`fixture findingId is not a minted id: ${String(id)}`);
    }
  }
  if (new Set(ids).size !== state.questions.length) {
    throw new Error(`fixture ids are not distinct across surfaces: ${ids.join(", ")}`);
  }
  return state;
}

/** The frozen payload, validated on load. Distinct per surface, equal per finding. */
export const CONTRADICTIONS_PAYLOAD: EvaluatedContradictions = assertFixtureIds(
  payload as EvaluatedContradictions,
);
