/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-findings.ts
 * @description The prose gate and the finding a judged prose pair may emit (S2, S3, Q4, Q5).
 *
 * ## Why the prose gate is SEPARATE from the KG gate (`keepsFinding`)
 *
 * The KG reporting gate (`core/contradiction/severity.ts:166-178`) decides over a
 * `SemanticConflictAssessment`: its `classification` is a `SemanticClassification`
 * (`core/semantic/types.ts:55`), whose contradictory members are the two arms of
 * `CONTRADICTORY_CLASSIFICATIONS` (`direct_contradiction`, `inverted_ordering`) and which also
 * admits a `partial_conflict` through its own path. The prose answer is a DIFFERENT three-way
 * vocabulary — `supported`, `contradicted`, `insufficient_evidence` — not a member of that union.
 * Reusing or widening `keepsFinding` would mean widening `SemanticClassification`,
 * `CONTRADICTORY_CLASSIFICATIONS` (read by the served contested mark) and the KG classification
 * question's criteria (`core/semantic/questions.ts:114-131`), so this unit does not touch any of
 * them: it adds its own gate over its own vocabulary, with the SAME reported floor
 * `DEFAULT_MIN_REPORTED_CONFIDENCE` (0.7, `core/contradiction/severity.ts:100`). Only
 * `classification === "contradicted"` at or above that floor is reported; `supported` and
 * `insufficient_evidence` NEVER become a finding, however confident the answer was.
 *
 * ## Why the threat is always MEDIUM, and never opens a block
 *
 * The finding's band is fixed to {@link PROSE_SEVERITY_BAND} (`moderate`), which reads as
 * `warning` in the one band table (`core/lint/semantic-judgement.ts`) — never `error` — and only
 * an `error` at or above the confidence threshold can reach `HIGH` in `judgedThreat`, so a prose
 * finding is always `MEDIUM` and never enters `kg_contradiction_blocks` (a block opens only when
 * `threat === "HIGH"`). The axes are derived through `judgedThreat` rather than written as two
 * literals, so the one band-to-severity table stays the only place that mapping lives; the prose
 * band is the same `moderate` arm `PARTIAL_CONFLICT_SEVERITY_BAND` names.
 *
 * ## Why the identity is built from the candidate tuple and never from the vendor answer
 *
 * `subject` is `proseFindingSubject(proseFindingIdentity(candidate))` and `message` is built from
 * the same identity fields (page slug, page line, cited file, line span). Both are inputs to
 * `deriveFindingId` (`core/lint/finding-id.ts`), so the id is the same `kgf:<16hex>` on every
 * assessment of the same claim line regardless of the confidence or the vendor's answer, and a
 * re-assessment upserts the same row instead of appending a second one. `occurrence` is 0 because
 * the tuple already names the page line; two pages stating the same paragraph get two ids.
 *
 * ## Why `explanation` is a deterministic sentence and not vendor prose
 *
 * JEV answers a typed `choice` label and a `confidence` and returns no free-text sentence at all
 * (`core/jev/types.ts` header), and the KG assessor builds its explanation from structural facts
 * rather than model prose (`core/semantic/assess.ts`). This module does the same: the sentence
 * names the vendor's classification, the confidence it carried and the fixed band, and it is the
 * one judgement field a re-assessment replaces because it is not part of the identity.
 *
 * ## Why `affectedRows` is empty and `prose` names the claim
 *
 * A prose finding is about a page paragraph and the cited source span, not about a KG row, so it
 * carries no affected row and its human-readable identity travels in the nested `prose` object
 * (page, line, claim, citation, fragment) beside `documentId` — the `stack_documents.id` the
 * caller resolved from the candidate's `citedSourceIdentity`, `null` when it did not resolve.
 *
 * Pure: no clock, no I/O, no environment, no client.
 */
import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";

import { deriveFindingId } from "../lint/finding-id.js";
import type { KgFinding } from "../lint/findings.js";
import type { ContradictionFindingInput, FindingProse } from "../lint/contradiction-store.js";
import { judgedThreat } from "../lint/semantic-judgement.js";
import type { JudgedThreat } from "../lint/semantic-judgement.js";
import type { SemanticSeverityBand } from "../semantic/questions.js";
import {
  proseFindingIdentity,
  proseFindingSubject,
} from "../semantic/prose-candidates.js";
import type { ProseFindingIdentity } from "../semantic/prose-candidates.js";
import { DEFAULT_MIN_REPORTED_CONFIDENCE } from "./severity.js";

/**
 * The severity band every prose finding states: `moderate` reads as `warning` and never `error`,
 * so a prose judgement can never reach `HIGH` or open a quarantine block.
 */
export const PROSE_SEVERITY_BAND: SemanticSeverityBand = "moderate";

/** The stored classification spelling of a contradicted claim: the vendor answer, in the store's vocabulary. */
export const PROSE_CONTRADICTED_CLASSIFICATION = "contradicted";

/** The three verdicts one prose judgement can reach, in the lowercase spelling the store keeps. */
export type ProseClassification = "supported" | "contradicted" | "insufficient_evidence";

/** What one prose judgement answered: the three-way classification and the vendor's confidence. */
export interface ProseJudgement {
  /** The verdict the prose question returned. */
  readonly classification: ProseClassification;
  /** The vendor's confidence value, verbatim. Not P(the answer is right). */
  readonly confidence: number;
}

/** What building one prose finding needs: the Stack, the occurrence, the verdict and its provenance. */
export interface ProseFindingInput {
  /** The Stack the finding belongs to; part of the derived id. */
  readonly stackId: string;
  /** The page occurrence the finding names. */
  readonly candidate: ProseCandidate;
  /** The judgement that kept this pair. */
  readonly judgement: ProseJudgement;
  /** The `stack_documents.id` the cited source resolved to, or `null` when it did not resolve. */
  readonly documentId?: string | null | undefined;
}

/**
 * The prose reporting gate: only a CONTRADICTED answer at or above the reported confidence floor.
 *
 * Separate from the KG `keepsFinding` gate on purpose — see the file header. `SUPPORTED` and
 * `INSUFFICIENT_EVIDENCE` are withheld by construction, whatever their confidence.
 *
 * @param judgement - One prose judgement for one claim x span pair.
 * @param minConfidence - The confidence floor; defaults to `DEFAULT_MIN_REPORTED_CONFIDENCE` (0.7).
 * @returns `true` only when the pair becomes a finding.
 */
export function keepsProseFinding(
  judgement: ProseJudgement,
  minConfidence: number = DEFAULT_MIN_REPORTED_CONFIDENCE,
): boolean {
  return judgement.classification === "contradicted" && judgement.confidence >= minConfidence;
}

/**
 * Compose one kept prose judgement into the store input type's shape.
 *
 * @param input - The Stack, the candidate occurrence, the judgement and its resolved documentId.
 * @returns The finding the store persists; the caller stores it through `persistContradictionFindings`.
 */
export function buildProseFinding(input: ProseFindingInput): ContradictionFindingInput {
  const identity = proseFindingIdentity(input.candidate);
  const subject = proseFindingSubject(identity);
  const message = proseFindingMessage(input.candidate);
  const axes = judgedThreat({
    severityBand: PROSE_SEVERITY_BAND,
    confidence: input.judgement.confidence,
  });
  const content = findingContentOf(identity, subject, message, axes);
  const documentId = input.documentId ?? null;
  return {
    id: deriveFindingId(input.stackId, content, 0),
    rule: identity.rule,
    severity: axes.severity,
    threat: axes.threat,
    tier: "provider-judgement",
    class: identity.class,
    subject,
    message,
    confidence: input.judgement.confidence,
    classification: PROSE_CONTRADICTED_CLASSIFICATION,
    severityBand: PROSE_SEVERITY_BAND,
    explanation: proseFindingExplanation(input.candidate, input.judgement),
    affectedRows: [],
    documentId,
    prose: proseDetailOf(input.candidate, documentId),
  };
}

/**
 * The finding content `deriveFindingId` hashes: rule, class, subject and message only.
 *
 * @param identity - The prose identity tuple carrying rule and class.
 * @param subject - The canonical subject string.
 * @param message - The deterministic sentence.
 * @param axes - The severity and threat derived from the judgement.
 * @returns The minimal finding the id derivation reads.
 */
function findingContentOf(
  identity: ProseFindingIdentity,
  subject: string,
  message: string,
  axes: JudgedThreat,
): KgFinding {
  return {
    rule: identity.rule,
    severity: axes.severity,
    tier: "provider-judgement",
    class: identity.class,
    subject,
    message,
    engine: "semantic",
    assumption: "open-world",
  };
}

/**
 * The page label and cited-line wording the two sentences share, from the identity fields only.
 *
 * @param candidate - The occurrence the finding names.
 * @returns The `page:line` label and the cited file's line-range wording.
 */
function locationParts(candidate: ProseCandidate): { readonly page: string; readonly lines: string } {
  const identity = proseFindingIdentity(candidate);
  return {
    page: `${identity.pageSlug}:${String(identity.pageLine)}`,
    lines: `${identity.citedFile} lines ${String(identity.lineStart)}-${String(identity.lineEnd)}`,
  };
}

/**
 * The deterministic sentence a prose finding carries, from the identity fields only.
 *
 * No confidence and no vendor wording enter it, because the message is part of the finding's id.
 *
 * @param candidate - The occurrence the finding names.
 * @returns The one-sentence message.
 */
function proseFindingMessage(candidate: ProseCandidate): string {
  const { page, lines } = locationParts(candidate);
  return `The claim at ${page} contradicts the cited ${lines}.`;
}

/**
 * The deterministic sentence explaining the judgement, from the vendor's answer.
 *
 * @param candidate - The occurrence the finding names.
 * @param judgement - The contradicted judgement.
 * @returns The explanation the store records (replaced on a re-assessment).
 */
function proseFindingExplanation(candidate: ProseCandidate, judgement: ProseJudgement): string {
  const { page, lines } = locationParts(candidate);
  return (
    `${judgement.classification}: the cited ${lines} contradict the claim on ${page} ` +
    `(confidence ${String(judgement.confidence)}; severity band ${PROSE_SEVERITY_BAND})`
  );
}

/**
 * The nested `prose` object a prose finding serves: the claim, its citation and the exact span.
 *
 * @param candidate - The occurrence the finding names.
 * @param documentId - The resolved `stack_documents.id`, or `null`.
 * @returns The prose detail.
 */
function proseDetailOf(candidate: ProseCandidate, documentId: string | null): FindingProse {
  return {
    documentId,
    page: candidate.pageSlug,
    line: candidate.pageLine,
    claim: candidate.claimText,
    citation: candidate.citation,
    fragment: candidate.spanText,
  };
}
