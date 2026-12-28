/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/prose-assess.ts
 * @description The prose judgement pass: judge ONE claim paragraph against the EXACT source span
 * its citation named, once per unique pair, and hand back the findings the prose gate kept (S2, S3,
 * Q3, Q4, Q5).
 *
 * ## One pair, one call — the budget is measured, not inferred
 *
 * A pair is `{ claimText, spanText }` as the wiki reader minted it (`@repo/foundation/
 * prose-candidates-port`). `proseCandidatePairs` collapses occurrences by `claimHash`, so two pages
 * stating one claim bill ONE `decide()` call, and the in-pass cache keyed by
 * `proseCandidateCacheKey` (`claimHash` + `contentHash` + model) makes a second pass over the same
 * cache key bill NOTHING. `maxPairs` bounds what one pass hands the client and defaults to
 * `DEFAULT_MAX_CANDIDATE_PAIRS` (200), the same ceiling the KG passes read from
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` (`core/contradiction/engine-config.ts` re-exports it) — this
 * module never reads `process.env` and never builds a client. The trigger passes the client, the
 * model id and `config.maxPairs` that `contradictionRuntime(env)` resolved
 * (`core/lint/contradiction-runtime.ts`), so the prose pass runs under the engine's own switch and
 * credential guard and pays nothing when they are unconfigured.
 *
 * ## The prompt is English and the comparison is in the source's language (Q5)
 *
 * The claim and the cited span are usually Spanish; the instructions and criteria are English with
 * an explicit instruction to compare in the source's own language and never require a translation.
 * The question is one `choice` over {@link PROSE_JUDGEMENT_LABELS} — `SUPPORTED`, `CONTRADICTED`,
 * `INSUFFICIENT_EVIDENCE` — and the answer's `confidence` is carried verbatim; the wire labels map
 * onto the lowercase stored vocabulary, and `contradicted` is stored verbatim. One `choice`
 * question, no severity question and no sufficiency question: the prose finding's band is fixed
 * (`PROSE_SEVERITY_BAND`) and a third label already states insufficient evidence, so asking more
 * would spend a second judgement to overrule the first.
 *
 * ## The gate is the prose gate
 *
 * Only a `contradicted` answer at or above `DEFAULT_MIN_REPORTED_CONFIDENCE` (0.7) becomes a
 * finding (`keepsProseFinding`, `core/contradiction/prose-findings.ts`). `supported` and
 * `insufficient_evidence` are withheld whatever their confidence. The KG gate and vocabulary are
 * untouched (see the prose-findings header for why they are separate).
 *
 * ## What is injected and what is not
 *
 * The client, the model id, the cap, the optional cache and the source-identity documentId map are
 * all parameters; nothing here reads the environment, opens a connection or calls a vendor on its
 * own. A missing answer, a non-choice answer or a label outside the three raises
 * `ProseAssessmentError` — a malformed response is a fault, never a verdict, the same rule the KG
 * assessor applies (`core/semantic/assess.ts`). A provider throw propagates to the caller.
 */
import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";

import { UNTRUSTED_DATA_NOTICE } from "../evidence/prompt-data.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "../contradiction/candidates.js";
import { buildProseFinding, keepsProseFinding } from "../contradiction/prose-findings.js";
import type { ProseClassification, ProseJudgement } from "../contradiction/prose-findings.js";
import type {
  JevChoiceAnswer,
  JevDecisionClient,
  JevDecisionRequest,
  JevDecisionResponse,
} from "../jev/types.js";
import type { ContradictionFindingInput } from "../lint/contradiction-store.js";
import {
  proseCandidateCacheKey,
  proseCandidatePairs,
  proseFindingIdentity,
  proseFindingSubject,
} from "./prose-candidates.js";
import type { ProseCandidatePair } from "./prose-candidates.js";

/** Question id of the one choice question a prose request carries. */
export const PROSE_JUDGEMENT_QUESTION_ID = "proseCitationVerdict";

/** The three labels the prose question offers, in the wire spelling of the option keys. */
export const PROSE_JUDGEMENT_LABELS = [
  "SUPPORTED",
  "CONTRADICTED",
  "INSUFFICIENT_EVIDENCE",
] as const;

/** One wire label of the prose judgement. */
type ProseJudgementLabel = (typeof PROSE_JUDGEMENT_LABELS)[number];

/** The in-pass verdict cache: `proseCandidateCacheKey` to the judgement it answered. */
export type ProseJudgementCache = Map<string, ProseJudgement>;

/** The lowercase stored vocabulary each wire label maps onto. */
const CLASSIFICATION_OF_LABEL: Readonly<Record<ProseJudgementLabel, ProseClassification>> =
  Object.freeze({
    SUPPORTED: "supported",
    CONTRADICTED: "contradicted",
    INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  });

const PROSE_JUDGEMENT_INSTRUCTIONS =
  "Does the cited source span support, contradict, or give insufficient evidence for the claim " +
  "paragraph in the state? The claim and the span may be written in a language other than " +
  "English: compare them in the source's own language, without translating or requiring English. " +
  "Decide from what the cited lines actually say, not from how similar the wording sounds, and " +
  "pick exactly one of SUPPORTED, CONTRADICTED or INSUFFICIENT_EVIDENCE.";

const PROSE_JUDGEMENT_CRITERIA: Readonly<Record<ProseJudgementLabel, string>> = Object.freeze({
  SUPPORTED:
    "The cited span states the same fact the claim states, or directly entails it: acting on the claim against these lines is correct.",
  CONTRADICTED:
    "The cited span states something incompatible with the claim: both cannot be true, so acting on the claim contradicts the cited lines.",
  INSUFFICIENT_EVIDENCE:
    "The cited span neither supports nor contradicts the claim: it is about something else, or carries too little detail to decide.",
});

/** What one prose pass needs: the Stack, the candidates, the client, the model and its bounds. */
export interface ProseAssessmentInput {
  /** The Stack the candidates belong to; part of every finding id. */
  readonly stackId: string;
  /** The candidates the wiki reader returned; deduped here by `claimHash`. */
  readonly candidates: readonly ProseCandidate[];
  /** The decision client the trigger obtained from the engine runtime. */
  readonly client: JevDecisionClient;
  /** The model id every request carries. */
  readonly model: string;
  /** The per-pass pair ceiling; defaults to `DEFAULT_MAX_CANDIDATE_PAIRS`. */
  readonly maxPairs?: number | undefined;
  /** The confidence floor; defaults to `DEFAULT_MIN_REPORTED_CONFIDENCE`. */
  readonly minConfidence?: number | undefined;
  /** `citedSourceIdentity` to `stack_documents.id`; an absent identity answers `documentId: null`. */
  readonly documentIdBySourceIdentity?: ReadonlyMap<string, string> | undefined;
  /** The verdict cache; a fresh map is used per pass when none is injected. */
  readonly cache?: ProseJudgementCache | undefined;
}

/** What one prose pass produced: the findings the gate kept and how many pairs it judged. */
export interface ProseAssessmentOutcome {
  /** One finding per page occurrence of every kept pair, in candidate order. */
  readonly findings: readonly ContradictionFindingInput[];
  /** How many pairs this pass actually sent to the client (cache hits and capped pairs excluded). */
  readonly judgedPairs: number;
}

/**
 * Raised when a vendor response cannot be read as a prose judgement.
 *
 * A malformed response is a fault, not a verdict: there is no classification to report, so nothing
 * is emitted and no finding is invented.
 */
export class ProseAssessmentError extends Error {
  /**
   * @param message - Which part of the response could not be used.
   */
  constructor(message: string) {
    super(message);
    this.name = "ProseAssessmentError";
  }
}

/**
 * Whether a choice label is one of the three the prose question offers.
 *
 * @param label - The label the answer carried.
 * @returns `true` when the label is a declared prose label.
 */
function isProseJudgementLabel(label: string): label is ProseJudgementLabel {
  return Object.hasOwn(CLASSIFICATION_OF_LABEL, label);
}

/**
 * Render the state the prose question reads: the claim paragraph and the exact cited span.
 *
 * Untrusted document text travels as data inside the JSON, with the shared notice beside it, the
 * same framing `core/semantic/questions.ts` uses for claim statements.
 *
 * @param candidate - The pair's representative occurrence.
 * @returns The state as JSON text.
 */
function proseState(candidate: ProseCandidate): string {
  return JSON.stringify({
    untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
    claim: {
      page: candidate.pageSlug,
      line: candidate.pageLine,
      text: candidate.claimText,
    },
    citedSpan: {
      file: candidate.citedFile,
      lineStart: candidate.lineStart,
      lineEnd: candidate.lineEnd,
      text: candidate.spanText,
    },
  });
}

/**
 * Build the one request that judges one claim paragraph against its cited span.
 *
 * @param candidate - The pair's representative occurrence.
 * @param model - The model id the caller's runtime resolved.
 * @returns One System One request with the single prose choice question.
 */
function buildProseJudgementRequest(
  candidate: ProseCandidate,
  model: string,
): JevDecisionRequest {
  return {
    model,
    state: proseState(candidate),
    questions: {
      [PROSE_JUDGEMENT_QUESTION_ID]: {
        type: "choice",
        instructions: PROSE_JUDGEMENT_INSTRUCTIONS,
        criteria: PROSE_JUDGEMENT_CRITERIA,
      },
    },
  };
}

/**
 * Read the prose `choice` answer, refusing a missing or non-choice one.
 *
 * @param response - The vendor-shaped response.
 * @returns The choice answer.
 * @throws {ProseAssessmentError} when the answer is absent or of another primitive.
 */
function choiceAnswerOf(response: JevDecisionResponse): JevChoiceAnswer {
  const answer = response.answers[PROSE_JUDGEMENT_QUESTION_ID];
  if (answer === undefined) {
    throw new ProseAssessmentError("the vendor response carried no answer to the prose question");
  }
  if (answer.type !== "choice") {
    throw new ProseAssessmentError(
      `the prose answer was a ${answer.type} answer, not a choice`,
    );
  }
  return answer;
}

/**
 * Turn one vendor response into a prose judgement, validating the label.
 *
 * @param response - The vendor-shaped response.
 * @returns The judgement, with the confidence carried verbatim.
 * @throws {ProseAssessmentError} when the label is not one of the three declared options.
 */
function readProseJudgement(response: JevDecisionResponse): ProseJudgement {
  const answer = choiceAnswerOf(response);
  if (!isProseJudgementLabel(answer.choice)) {
    throw new ProseAssessmentError(
      `the prose answer ${answer.choice} is not one of ${PROSE_JUDGEMENT_LABELS.join(", ")}`,
    );
  }
  return {
    classification: CLASSIFICATION_OF_LABEL[answer.choice],
    confidence: answer.confidence,
  };
}

/** Everything one prose pair's judgement call needs. */
interface ProsePairDeps {
  /** The decision client: the HTTP adapter in production, the scripted double in tests. */
  readonly client: JevDecisionClient;
  /** The model id the request carries. */
  readonly model: string;
}

/**
 * Judge one claim paragraph against its exact cited span with ONE request.
 *
 * @param candidate - The pair's representative occurrence.
 * @param deps - The injected client and model id.
 * @returns The judgement; throws a provider error or {@link ProseAssessmentError} when unusable.
 */
async function assessProsePair(
  candidate: ProseCandidate,
  deps: ProsePairDeps,
): Promise<ProseJudgement> {
  const response = await deps.client.decide(buildProseJudgementRequest(candidate, deps.model));
  return readProseJudgement(response);
}

/**
 * The occurrences of a pair that name distinct findings, first occurrence order.
 *
 * Two identical paragraphs citing the same span at the same page line collapse to one occurrence,
 * so one pass never writes the same finding row twice.
 *
 * @param pair - The deduped pair and its page occurrences.
 * @returns One occurrence per distinct finding identity subject.
 */
function distinctOccurrences(pair: ProseCandidatePair): readonly ProseCandidate[] {
  const seen = new Set<string>();
  const occurrences: ProseCandidate[] = [];
  for (const candidate of pair.occurrences) {
    const subject = proseFindingSubject(proseFindingIdentity(candidate));
    if (seen.has(subject)) continue;
    seen.add(subject);
    occurrences.push(candidate);
  }
  return occurrences;
}

/**
 * Build one finding per page occurrence of a kept pair.
 *
 * @param input - The pass input, for the Stack id and the documentId map.
 * @param pair - The deduped pair whose verdict was kept.
 * @param judgement - The kept judgement.
 * @returns The findings for the pair, in occurrence order.
 */
function findingsForPair(
  input: ProseAssessmentInput,
  pair: ProseCandidatePair,
  judgement: ProseJudgement,
): readonly ContradictionFindingInput[] {
  const documents = input.documentIdBySourceIdentity;
  return distinctOccurrences(pair).map((candidate) =>
    buildProseFinding({
      stackId: input.stackId,
      candidate,
      judgement,
      documentId: documents?.get(candidate.citedSourceIdentity) ?? null,
    }),
  );
}

/**
 * Judge the deduped prose candidates of one pass and return the findings the prose gate kept.
 *
 * The pairs are deduped by `claimHash`, bounded by `maxPairs` (per pass, first-occurrence order)
 * and judged once per uncached cache key; a cached key emits its findings on the cached verdict
 * without a call. Nothing is persisted here — the caller hands the findings to the store.
 *
 * @param input - The candidates, the injected client and model, the cap, the cache and the map.
 * @returns The kept findings and the count of pairs actually sent to the client.
 */
export async function assessProseCandidates(
  input: ProseAssessmentInput,
): Promise<ProseAssessmentOutcome> {
  const pairs = proseCandidatePairs(input.candidates);
  const cap = Math.max(0, input.maxPairs ?? DEFAULT_MAX_CANDIDATE_PAIRS);
  const cache = input.cache ?? new Map<string, ProseJudgement>();
  const findings: ContradictionFindingInput[] = [];
  let judgedPairs = 0;
  for (const pair of pairs.slice(0, cap)) {
    const key = proseCandidateCacheKey(pair.candidate, input.model);
    let judgement = cache.get(key);
    if (judgement === undefined) {
      judgement = await assessProsePair(pair.candidate, { client: input.client, model: input.model });
      judgedPairs += 1;
      cache.set(key, judgement);
    }
    if (keepsProseFinding(judgement, input.minConfidence)) {
      findings.push(...findingsForPair(input, pair, judgement));
    }
  }
  return { findings, judgedPairs };
}
