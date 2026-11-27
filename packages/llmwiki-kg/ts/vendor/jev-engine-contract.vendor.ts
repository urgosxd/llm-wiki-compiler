/**
 * @file packages/llmwiki-kg/ts/vendor/jev-engine-contract.vendor.ts
 * @description The one suite in this repository that asks the REAL TypeSafe AI
 * System One vendor (`https://api.typesafe.ai`) a question, through the SAME path the
 * semantic contradiction engine takes.
 *
 * ## Why this file is named `*.vendor.ts` and lives outside `src/core`
 *
 * It must not join the default run. The default selectors are not configuration this file
 * hopes stays put: `vitest run` collects the `*.{test,spec}` file-name patterns and
 * `scripts/test-partition.ts` enumerates `*.test.ts` only, so an extension that is neither
 * is outside BOTH by construction — a config `exclude` entry would be a promise somebody
 * can delete in a refactor without noticing, while this name cannot be collected at all.
 * `pnpm test:vendor` runs `scripts/vendor-preflight.ts` and then
 * `vitest.vendor.config.ts`, whose `include` names this glob and nothing else. The switch it
 * needs is NOT supplied by the project environment: export `LLMWIKI_CONTRADICTION_ENGINE=1`
 * alongside `TYPESAFE_API_KEY`, which the operator supplies from their own environment,
 * in the shell that runs it. Where either value lives is deliberately not recorded in this
 * repository — this header names variables, never a location for a credential.
 *
 * ## Why this file exists beside nine suites that already cover the adapter
 *
 * Every other `*.test.ts` in this directory drives the adapter through the scripted
 * double in `doubles.ts`, which replays payloads written from the same `types.ts` the
 * adapter validates them with. That proves this code agrees with this repository's
 * copy of the contract, and it cannot notice the moment the contract itself moves at
 * `api.typesafe.ai`, because both sides of that comparison live here. This file is
 * the only one that closes the gap, so it is also the only test here that reaches the
 * network and can spend money.
 *
 * ## THE CALL BUDGET: one logical request, at most three HTTP requests, 120 s
 *
 * This file makes ONE logical JEV request per run — the engine's own, described below —
 * and never a second one. The adapter's retry policy is the only retry: `TRANSIENT_ATTEMPTS`
 * is `3` (`src/core/llm/retry.ts:45`) with a backoff base of 200 ms (`:48`), and it retries
 * only `429`, `5xx` and a missing status, so a refused credential or an off-schema body
 * costs exactly one attempt. The worst case is therefore **3 billed HTTP requests** per run,
 * which is what makes the per-test timeout arithmetic work: 3 attempts x the client's 30 s
 * per-request timeout plus two short backoff waits is ~91 s, and {@link VENDOR_TEST_TIMEOUT_MS}
 * is set to 120 s to leave room for that without letting a stuck socket outlive the run.
 *
 * The arithmetic is explicit so nobody has to derive it: the assertions below never call the
 * vendor a second time. The recording wrapper memoizes the ONE response, and the test that
 * proves the budget re-calls the wrapper to show the counter stays at 1.
 *
 * ## Why this suite runs in its OWN process
 *
 * `packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts` DELETES `TYPESAFE_API_KEY`
 * (`:54`) and `LLMWIKI_CONTRADICTION_ENGINE` (`:55`) as `delete process.env[...]` statements,
 * which is correct for the forty-five suites that import it for their `??=` defaults and
 * fatal here: the deletion happens in the worker before this module's body reads the key, so
 * the real call would go out with no credential and fail with an auth error that looks like a
 * bad key. `vitest.vendor.config.ts` therefore runs this file alone, and neither this file nor
 * anything in its import graph may import that module — `scripts/vendor-preflight.ts` fails
 * the command if a vendor suite file grows that import.
 *
 * ## The wiring is the ENGINE's, not a copy of it
 *
 * `contradictionRuntime` (`src/core/lint/contradiction-runtime.ts:57`) is the one module
 * that builds the engine's decision client and model for the lint rule, and this suite
 * CONSUMES what it returns instead of re-deriving the two lines inside it (`:67`
 * `client: createJevHttpClientFromEnv(env, fetchImpl)`, `:68` `model: parseJevConfig(env).model`).
 * It needs no database and opens no socket: it parses configuration and assembles a
 * transport, whose first `fetchImpl` call happens inside `decide` (`src/core/jev/client.ts:179`).
 * The cost of that fidelity is one more required variable — the runtime answers `undefined`
 * unless `LLMWIKI_CONTRADICTION_ENGINE` holds its enabling value `1` once trimmed
 * (`contradiction-runtime.ts:65`), so `scripts/vendor-preflight.ts` refuses to start without
 * it rather than letting this suite quietly skip.
 *
 * ## How it behaves without the required environment
 *
 * With no `TYPESAFE_API_KEY` or no enabling `LLMWIKI_CONTRADICTION_ENGINE` the whole suite
 * is SKIPPED, loudly and twice over: the `describe` title names the missing variable and
 * states the consequence, and a module-scope warning repeats it. A run that never asked the
 * vendor must read as UNVERIFIED, never as passed. `pnpm test:vendor` never reaches this
 * state — its preflight refuses with exit `2` naming each missing variable — so the skip is
 * only what a direct `vitest --config vitest.vendor.config.ts` can produce. CI has no such
 * key on purpose, so a CI report says SKIPPED — see `AGENTS.md`.
 *
 * ## What these assertions are, and are not
 *
 * They were SPEC-DERIVED, and they have since been OBSERVED against the live vendor. Those
 * observations are SHAPE CHECKS, not stability guarantees: each says these invariants held on
 * the answers it read and says nothing about the next. They therefore stay STRUCTURAL, and no
 * assertion may be tightened to a value seen in a run — a label, a band, a probability, a
 * count or a model id observed there must never become an expectation, because the model is
 * not deterministic and an expectation hardened from an answer fails for reasons nobody chose.
 * This suite is still opt-in, and still the only thing in this repository that would notice
 * the vendor's contract moving.
 *
 * How many times it has run is deliberately NOT recorded here. A count in a normative
 * sentence invalidates itself on the next run, so this header carries the RULE instead, and
 * the record of a keyed run lives outside it: in the append-only log of the feature that
 * built this suite (`odd/tasks/vendor-integration-suite.md`, `## Log`) and in the commit that
 * recorded it — `28356fce` is the record of one such run.
 *
 * The concrete `model` id is OBSERVED PER RUN, NOT ASSERTED — on every keyed run recorded so
 * far as much as on the next one. A keyed run logs the id the vendor answered with, the
 * `usage` object it carried, the sum of the probability values and the shape of the
 * assessment, because `jev-latest` is an alias that MOVES and the code persists whatever id
 * the response echoes. That is also the structural limit to keep in mind: the assertions here
 * are property-based, and a property-only check cannot detect the alias moving to a new
 * version — only a recorded id, compared across runs, can.
 *
 * There is no System One RESPONSE specification inside this checkout to derive them
 * from. `models.md`, `api/system-one.md` and `primitives-choice.md` are not present,
 * and `docs/configuration/kg-classification.mdx` documents the request body only. The
 * invariants below therefore come from the parent brief for this file, are unverified
 * against any in-repo spec text, and a live observation supplies no spec either —
 * which is precisely why a run without a key is reported as unverified rather than as a pass.
 *
 * ## The request is the ENGINE's, and the assertions are the CONSUMER's
 *
 * The call is not a hand-built probe payload, and the client is not one this file built:
 * the client and the model come from `contradictionRuntime` (above), and the call is
 * `assessSemanticConflict`, the entry point of the semantic contradiction engine, given a
 * synthetic claim pair. The request
 * therefore carries the three questions `buildSemanticConflictRequest` asks
 * (`src/core/semantic/questions.ts:249`) — classification, severity and sufficiency — and
 * the response is judged by what the consumer actually reads off it
 * (`src/core/semantic/assess.ts:351`): a `choice` answer under each choice question, a
 * `noul` answer under the sufficiency question, and an assessment whose fields a caller can
 * consume. Everything downstream of that (guards, policy, recommendation) is the engine's
 * business and deliberately not asserted except as a closed-vocabulary membership check.
 *
 * ## The synthetic pair, and why the guards do not decide it
 *
 * The two claims below name DIFFERENT `subjectId`s. That is the whole of the argument:
 * `evaluateSemanticGuards` (`src/core/semantic/guards.ts`) rules on shared context, a shared
 * validity window, two objects under one subject and predicate, and opposed or declared
 * compatible modality, and every one of those rules requires a shared subject or predicate.
 * With neither shared, no rule matches and the guard verdict is `open` with an EMPTY
 * `excluded` list, so `reconcile` returns the model's own classification unchanged. The
 * assertions then observe the VENDOR, not a structural rule this suite supplied.
 *
 * ## The credential never leaves this file
 *
 * The key is read as presence-or-absence only. Nothing here prints it, logs it, copies
 * it, measures a prefix of it or asserts on its format or length; the only read is
 * `hasApiKey`, and the classifier's own redaction (below) is what scrubs it out of a failure
 * message before that message is printed by the runner.
 *
 * ## Every failure names the integration and the class
 *
 * A failed call is rethrown through `classifyVendorFailure`, so the runner reports
 * "TypeSafe System One (JEV) call failed: class=auth|quota|network|malformed|other" instead
 * of an unlabelled stack. The classification itself is covered offline and in the default
 * tier by `src/core/jev/vendor-failure-classification.test.ts`, because this file is skipped
 * without a key and would otherwise be its only — and unrun — guard.
 *
 * The two offline credential-redaction arms that used to live here MOVED to
 * `src/core/jev/client-redaction-scrub.test.ts` (recorded as D8 in
 * `odd/tasks/vendor-integration-suite.md`), and were not copied. Excluding a file
 * wholesale from the default run silently drops everything in it, and those two arms
 * never needed a credential or a socket: they inject a `fetchImpl` and quote a key into
 * the synthetic text it hands back. Leaving them here would have hidden the only
 * regression they guard — a credential written into `kg_classification_log.reason` —
 * behind an opt-in command, while the file that already proves the same property offline
 * stays in the unit tier.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { classifyVendorFailure } from "../src/core/jev/classify-vendor-failure.js";
import { asRecord } from "../src/core/llm/json.js";
import { envSecrets } from "../src/core/jev/redact.js";
import { contradictionRuntime } from "../src/core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../src/core/lint/contradiction-runtime.js";
import type {
  JevAnswer,
  JevChoiceAnswer,
  JevDecisionClient,
  JevDecisionRequest,
  JevDecisionResponse,
  JevNoulAnswer,
} from "../src/core/jev/types.js";
import { assessSemanticConflict } from "../src/core/semantic/assess.js";
import type { SemanticConflictAssessmentInput } from "../src/core/semantic/assess.js";
import { SEVERITY_BANDS, SEMANTIC_CONFLICT_QUESTION_IDS } from "../src/core/semantic/questions.js";
import type { SemanticClaim, SemanticConflictAssessment } from "../src/core/semantic/types.js";
import type { SemanticRecommendation } from "../src/core/semantic/policy.js";

/** The credential. Only its absence or presence is ever read; see the file header. */
const apiKey = process.env["TYPESAFE_API_KEY"];
// Trimmed, not merely measured: the preflight and `createJevHttpClientFromEnv` both treat
// a blank value as absent, so `length > 0` let a whitespace-only key pass this gate and
// fail later inside the engine runtime instead of at collection.
const hasApiKey = typeof apiKey === "string" && apiKey.trim() !== "";

/** The engine's reachability switch, which the runtime requires before it returns anything. */
const ENGINE_SWITCH_VAR = "LLMWIKI_CONTRADICTION_ENGINE";

/** The only value that switch treats as on; every other value leaves the engine off. */
const ENGINE_ENABLED_VALUE = "1";

/** True when the switch holds its enabling value `1` once trimmed, which is the runtime's own test. */
const engineEnabled = process.env[ENGINE_SWITCH_VAR]?.trim() === ENGINE_ENABLED_VALUE;

/** The required names this environment is missing, named so no report can be vague about it. */
const MISSING_VARS = [
  ...(hasApiKey ? [] : ["TYPESAFE_API_KEY"]),
  ...(engineEnabled ? [] : [ENGINE_SWITCH_VAR]),
];

/** The sentence that must appear in every report of a run that skipped. */
const SKIP_REASON = `SKIPPED: ${MISSING_VARS.join(" and ")} absent — the vendor contract is UNVERIFIED in this run`;

if (MISSING_VARS.length > 0) {
  // Loud on purpose. A skip that only shows up as a grey dot in a verbose report is
  // read as a pass by everyone who only counts failures.
  console.warn(`[jev-engine-contract] ${SKIP_REASON}`);
}

/**
 * The suite title, which must not claim a skip it did not make.
 *
 * Both arms are explicit: the skipping arm states the variable and the consequence,
 * and the running arm says credentials are present, that the invariants are STRUCTURAL and
 * that the values are observed and never asserted, which is what the file header says. It
 * carries no COUNT of live observations and no date, because a title promising a NUMBER of
 * runs, or a pinned day, is falsified by the next run — the header carries the rule, the log
 * the record.
 * The title also carries no observed value — a model id, label, band, probability or token
 * count — because an expectation of that kind is exactly what this suite refuses to hold.
 */
const SUITE_TITLE =
  MISSING_VARS.length === 0
    ? "real TypeSafe System One vendor contract through the semantic engine (credentials present — invariants structural, values observed, never asserted)"
    : `real TypeSafe System One vendor contract through the semantic engine (${SKIP_REASON})`;

/**
 * The budget for anything that waits on a socket, and the call budget's own arithmetic.
 *
 * `TRANSIENT_ATTEMPTS` is 3 and the client's per-request timeout is 30 s, so the worst case
 * one logical call can cost is ~91 s including the two backoff waits. 120 s leaves that room
 * and still refuses to wait on a socket nobody is accounting for. Stated on the hook AND on
 * every test, because a suite whose tests inherit a global default tells a reader nothing.
 */
const VENDOR_TEST_TIMEOUT_MS = 120_000;

/** Id of the `choice` question the classification is read from. */
const CLASSIFICATION_QUESTION_ID = SEMANTIC_CONFLICT_QUESTION_IDS.classification;

/** Id of the `choice` question the severity band is read from. */
const SEVERITY_QUESTION_ID = SEMANTIC_CONFLICT_QUESTION_IDS.severity;

/** Id of the `noul` question the sufficiency probability is read from. */
const SUFFICIENCY_QUESTION_ID = SEMANTIC_CONFLICT_QUESTION_IDS.sufficiency;

/**
 * The five recommendations, as a lookup the compiler keeps complete.
 *
 * Written as a `Record<SemanticRecommendation, true>` rather than a list for the reason the
 * engine's own tables are: adding an arm to the union stops this file compiling until the
 * arm is declared here too, so this cannot drift into a stale copy of the vocabulary.
 */
const RECOMMENDATION_ARMS: Readonly<Record<SemanticRecommendation, true>> = Object.freeze({
  no_action: true,
  preserve_both: true,
  investigate: true,
  propose_supersession: true,
  human_review: true,
});

/** One synthetic claim of the pair. Both name different subjects; see the file header. */
const CLAIM_A: SemanticClaim = {
  id: "vendor-contract-claim-a",
  subjectId: "vendor-contract-subject-a",
  predicate: "vendor_contract_predicate",
  objectId: "vendor-contract-object-a",
  statement: "The first synthetic claim relates its own subject to its own object.",
  polarity: "positive",
  modality: "asserted",
  context: { domainId: "vendor-contract-domain" },
  provenance: { sourceId: "vendor-contract-synthetic-source" },
};

/** The other synthetic claim of the pair, under a different subject. */
const CLAIM_B: SemanticClaim = {
  id: "vendor-contract-claim-b",
  subjectId: "vendor-contract-subject-b",
  predicate: "vendor_contract_predicate",
  objectId: "vendor-contract-object-b",
  statement: "The second synthetic claim relates a different subject to a different object.",
  polarity: "positive",
  modality: "asserted",
  context: { domainId: "vendor-contract-domain" },
  provenance: { sourceId: "vendor-contract-synthetic-source" },
};

/** The synthetic input: a claim pair and one evidence id the caller already validated. */
const ASSESSMENT_INPUT: SemanticConflictAssessmentInput = {
  claimA: CLAIM_A,
  claimB: CLAIM_B,
  evidenceIds: ["vendor-contract-evidence-1"],
};

/**
 * How far `sum(probabilities)` may sit from 1.
 *
 * A distribution normalized in the vendor's own arithmetic reaches us as shortest
 * round-trip JSON decimals, and summing a handful of doubles accumulates on the order
 * of one unit in the last place per term: ~1e-16 to 1e-15 for the classification
 * question's seven options. This tolerance is set nine orders above that rounding floor
 * on purpose. It still rejects a distribution that was never normalized — logits,
 * percentages, or a dropped option — which is the failure worth catching, while not
 * pretending a JSON body can carry an exact decimal `1`. A bare `toBeCloseTo` default
 * would pin a precision nobody here reasoned about, so the number is named and used
 * explicitly.
 */
const PROBABILITY_SUM_TOLERANCE = 1e-6;

/** The response one answered request produced, shared by the invariant tests below. */
let response: JevDecisionResponse;

/** The assessment the engine derived from that same response. */
let assessment: SemanticConflictAssessment;

/** The wrapper that made the one call, kept so a test can prove the count. */
let recorder: OneShotRecorder;

/**
 * A client that delegates to the real one at most once and remembers what it did.
 *
 * Two facts are needed afterwards and neither is observable from outside a call: which
 * logical calls reached the network, and which request produced the response under
 * assertion. The memo is also the mechanism that keeps the budget at one: a second
 * `decide()` — which this file makes on purpose, to prove the memo — returns the stored
 * response instead of spending another billed request.
 */
interface OneShotRecorder {
  /** The client to hand to the engine's dependencies. */
  readonly client: JevDecisionClient;
  /** Logical calls that reached the real client. HTTP attempts inside them are the adapter's. */
  readonly realCalls: () => number;
  /** The response the one real call produced, or `undefined` when none was made. */
  readonly recordedResponse: () => JevDecisionResponse | undefined;
  /** The request that produced it, which is the engine's own. */
  readonly recordedRequest: () => JevDecisionRequest | undefined;
}

/**
 * Wraps a client so the first call delegates and every later call answers from the memo.
 *
 * @param real - The real adapter, built from the environment by the caller.
 * @returns The wrapper, its counter, and the recorded request and response.
 */
function createOneShotRecorder(real: JevDecisionClient): OneShotRecorder {
  let realCalls = 0;
  let recorded: JevDecisionResponse | undefined;
  let asked: JevDecisionRequest | undefined;
  const client: JevDecisionClient = {
    decide: async (request: JevDecisionRequest): Promise<JevDecisionResponse> => {
      if (recorded !== undefined) return recorded;
      realCalls += 1;
      asked = request;
      recorded = await real.decide(request);
      return recorded;
    },
  };
  return {
    client,
    realCalls: () => realCalls,
    recordedResponse: () => recorded,
    recordedRequest: () => asked,
  };
}

/**
 * The engine's real runtime, or a named failure when the environment cannot configure one.
 *
 * `contradictionRuntime` answers `undefined` for a blank credential or a switch that is not
 * its enabling value `1` once trimmed (`src/core/lint/contradiction-runtime.ts:65`), and it is
 * the single place production wiring for the engine's client and model exists. Consuming it is the
 * whole point: a change to how the lint rule wires the client reaches this suite, which a
 * copy of those two lines beside it would silently miss.
 *
 * @param env - The environment to read.
 * @returns The real runtime: its client, its model and the parsed engine configuration.
 * @throws {Error} Naming the variable the environment is missing; no request is made.
 */
function engineRuntime(env: NodeJS.ProcessEnv): ContradictionRuntime {
  const runtime = contradictionRuntime(env);
  if (runtime === undefined) {
    throw new Error(
      `the contradiction engine runtime is unavailable: ${MISSING_VARS.join(", ")} must be set ` +
        `(${ENGINE_SWITCH_VAR}=${ENGINE_ENABLED_VALUE}) — no request was made`,
    );
  }
  return runtime;
}

/**
 * Assesses the synthetic pair through the engine, with any failure classified first.
 *
 * The model id and the client are both the runtime's (`src/core/lint/contradiction-runtime.ts`
 * `:67-68`), passed in rather than rebuilt here, so this file never owns a second copy of
 * the engine's wiring.
 *
 * @param wrapped - The recording wrapper around the real client.
 * @param model - The model id the runtime read from the same configuration.
 * @returns The assessment the engine produced.
 * @throws {Error} Namely, a message naming the integration and the failure class.
 */
async function assessThroughVendor(
  wrapped: OneShotRecorder,
  model: string,
): Promise<SemanticConflictAssessment> {
  try {
    return await assessSemanticConflict(ASSESSMENT_INPUT, { client: wrapped.client, model });
  } catch (error) {
    // Rethrown through the classifier so the runner names WHICH integration failed and WHAT
    // class of problem it was, with the credential scrubbed out of the cause text.
    throw new Error(classifyVendorFailure(error, envSecrets(process.env)).message);
  }
}

/**
 * The answer to one question, or a named failure when the vendor skipped it.
 *
 * @param questionId - The question id the engine asked.
 * @returns The answer the response carried for it.
 */
function answerFor(questionId: string): JevAnswer {
  const answer = response.answers[questionId];
  if (answer === undefined) {
    throw new Error(`the vendor returned no answer for question ${questionId}`);
  }
  return answer;
}

/**
 * The `choice` answer to one question, or a named failure when the other variant came back.
 *
 * @param questionId - The `choice` question id the engine asked.
 * @returns The `choice` answer.
 */
function choiceAnswerFor(questionId: string): JevChoiceAnswer {
  const answer = answerFor(questionId);
  if (answer.type !== "choice") throw new Error(`${questionId} came back as ${answer.type}`);
  return answer;
}

/**
 * The `noul` answer to one question, or a named failure when the other variant came back.
 *
 * @param questionId - The `noul` question id the engine asked.
 * @returns The `noul` answer.
 */
function noulAnswerFor(questionId: string): JevNoulAnswer {
  const answer = answerFor(questionId);
  if (answer.type !== "noul") throw new Error(`${questionId} came back as ${answer.type}`);
  return answer;
}

/**
 * Registers the two invariants that read the live `choice` answers.
 *
 * A registered function rather than an inline arrow because the house lint counts the
 * whole body of a callback, nested tests included, against a 40-line limit.
 *
 * @returns Nothing; the tests are registered as a side effect.
 */
function registerChoiceInvariants(): void {
  it(
    "names the option its own distribution gives the highest probability",
    () => {
      const answer = choiceAnswerFor(CLASSIFICATION_QUESTION_ID);
      const probabilities = Object.values(answer.probabilities);
      expect(probabilities.length).toBeGreaterThan(1);
      // Compared as VALUES, never as an index: a tie between two options is a correct
      // answer, and an index comparison would flake on one while asserting nothing more.
      // This is the dependency that matters most — `interpret.ts` labels
      // `probabilities[choice]` as `jev_top_probability` and gates on it.
      const maximum = Math.max(...probabilities);
      expect(answer.probabilities[answer.choice]).toBe(maximum);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );

  it(
    "sends probabilities that sum to 1 within the stated tolerance",
    () => {
      const answer = choiceAnswerFor(CLASSIFICATION_QUESTION_ID);
      const total = Object.values(answer.probabilities).reduce((sum, probability) => sum + probability, 0);
      expect(Math.abs(total - 1)).toBeLessThanOrEqual(PROBABILITY_SUM_TOLERANCE);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );
}

/**
 * Registers the invariants that read the response envelope around the answers.
 *
 * @returns Nothing; the tests are registered as a side effect.
 */
function registerEnvelopeInvariants(): void {
  it(
    "reports integer token counts inside a present `usage` object",
    () => {
      // `types.ts` declares `usage?: unknown`: the shape is vendor-owned, this adapter
      // discards it, and `payload.ts` surfaces it verbatim when one arrives. The spec
      // marks both counts required, which is exactly what a discarded field cannot
      // report — so presence is asserted first, then the counts, after one narrowing.
      const usage = asRecord(response.usage);
      expect(usage).toBeDefined();
      expect(Number.isInteger(usage?.["input_tokens"])).toBe(true);
      expect(Number.isInteger(usage?.["output_tokens"])).toBe(true);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );

  it(
    "echoes a non-empty model id that is not the alias the request sent",
    () => {
      // No documented versioned-id SHAPE exists in this checkout — `models.md`,
      // `api/system-one.md` and `primitives-choice.md` are absent, and
      // `docs/configuration/kg-classification.mdx` documents the request body only — so
      // no regex is invented here. What the aliasing itself requires is asserted: the
      // alias moves under us, so an echoed alias would make a stored decision
      // unattributable after the fact.
      const asked = recorder.recordedRequest();
      expect(typeof response.model).toBe("string");
      expect(response.model.length).toBeGreaterThan(0);
      expect(typeof asked?.model).toBe("string");
      expect(response.model).not.toBe(asked?.model);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );

  it(
    "answers `noul` with a probability inside [0, 1]",
    () => {
      const answer = noulAnswerFor(SUFFICIENCY_QUESTION_ID);
      expect(typeof answer.noul).toBe("number");
      expect(answer.noul).toBeGreaterThanOrEqual(0);
      expect(answer.noul).toBeLessThanOrEqual(1);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );
}

/**
 * Registers the invariants over the answers the ENGINE asked for, as shapes only.
 *
 * @returns Nothing; the tests are registered as a side effect.
 */
function registerRequestInvariants(): void {
  it(
    "answers both choice questions with a distribution and a label, and the noul with a probability",
    () => {
      // Structure only: no label, score, token count or generated text is pinned. A
      // `probabilities` record that is empty, holds a non-finite number, or comes back as
      // the other primitive is a contract divergence, and that is the whole claim.
      expect(typeof response.answers).toBe("object");
      for (const questionId of [CLASSIFICATION_QUESTION_ID, SEVERITY_QUESTION_ID]) {
        const answer = choiceAnswerFor(questionId);
        expect(typeof answer.choice).toBe("string");
        const probabilities = Object.values(answer.probabilities);
        expect(probabilities.length).toBeGreaterThan(0);
        for (const probability of probabilities) expect(Number.isFinite(probability)).toBe(true);
      }
      const sufficiency = noulAnswerFor(SUFFICIENCY_QUESTION_ID);
      expect(Number.isFinite(sufficiency.noul)).toBe(true);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );

  it(
    "made exactly one real call, and answers a second from the memo",
    async () => {
      expect(recorder.realCalls()).toBe(1);
      const recordedRequest = recorder.recordedRequest();
      if (recordedRequest === undefined) throw new Error("the engine's request was not recorded");
      // The request is the engine's, so it carries the three questions the engine asks —
      // which is the observable difference between this suite and a hand-built probe.
      expect(recordedRequest.state.length).toBeGreaterThan(0);
      expect(Object.keys(recordedRequest.questions)).toHaveLength(3);
      // A memo hit must not reach the network: the counter is the whole proof, since a
      // refused credential or a retried attempt would be invisible in the response alone.
      const again = await recorder.client.decide(recordedRequest);
      expect(again).toBe(response);
      expect(recorder.realCalls()).toBe(1);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );
}

/**
 * Registers the invariants over the ASSESSMENT the engine returned.
 *
 * @returns Nothing; the tests are registered as a side effect.
 */
function registerAssessmentInvariants(): void {
  it(
    "returns an assessment every consumer field of which is present and in range",
    () => {
      expect(assessment.claimAId).toBe(CLAIM_A.id);
      expect(assessment.claimBId).toBe(CLAIM_B.id);
      // Membership is not re-validated here: the engine refuses a label outside the seven
      // arms before it returns, so a returned classification IS one of them.
      expect(typeof assessment.classification).toBe("string");
      expect(assessment.classification.length).toBeGreaterThan(0);
      expect(Number.isFinite(assessment.confidence)).toBe(true);
      expect(assessment.confidence).toBeGreaterThanOrEqual(0);
      expect(assessment.confidence).toBeLessThanOrEqual(1);
      expect(Array.isArray(assessment.evidenceIds)).toBe(true);
      expect(Object.hasOwn(RECOMMENDATION_ARMS, assessment.recommendation)).toBe(true);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );

  it(
    "carries the sufficiency answer and the severity band it paid for",
    () => {
      expect(assessment.sufficiency).toBeDefined();
      expect(assessment.sufficiency).toBeGreaterThanOrEqual(0);
      expect(assessment.sufficiency).toBeLessThanOrEqual(1);
      expect(SEVERITY_BANDS).toContain(assessment.severityBand);
    },
    VENDOR_TEST_TIMEOUT_MS,
  );
}

/**
 * Registers the live half: one request first, then the invariants it feeds.
 *
 * The `beforeAll` lives inside this nested suite and nowhere above it, so a `-t`
 * selection of one invariant group still owes the single request those groups share, and
 * a run that names no test at all makes no request rather than a skipped one. The request
 * is made BY THE ENGINE, through the recording wrapper, and the response the other groups
 * read is the one that call recorded.
 *
 * @returns Nothing; the hook and the invariant groups are registered as a side effect.
 */
function registerLiveResponseSuite(): void {
  beforeAll(async () => {
    // The runtime production builds, from the environment production reads;
    // `vitest.vendor.config.ts` is why no module has deleted the key by now.
    const runtime = engineRuntime(process.env);
    recorder = createOneShotRecorder(runtime.client);
    // ONE logical call, made by the engine and not by this file. The scripted double is
    // deliberately not used: it is the thing this file exists to check against.
    assessment = await assessThroughVendor(recorder, runtime.model);
    const recorded = recorder.recordedResponse();
    if (recorded === undefined) throw new Error("the assessment recorded no vendor response");
    response = recorded;
    // The record a keyed run leaves behind, and the only place the concrete vendor id
    // becomes visible: observed here, asserted nowhere. Read defensively so a malformed
    // answer costs its own invariant test rather than this report.
    const observed = response.answers[CLASSIFICATION_QUESTION_ID];
    const probabilitySum =
      observed?.type === "choice"
        ? Object.values(observed.probabilities).reduce((sum, probability) => sum + probability, 0)
        : Number.NaN;
    console.log(
      `[jev-engine-contract] model=${response.model} usage=${JSON.stringify(response.usage)} probabilitySum=${probabilitySum} ` +
        `classification=${assessment.classification} band=${String(assessment.severityBand)} ` +
        `recommendation=${assessment.recommendation} sufficiency=${String(assessment.sufficiency)}`,
    );
  }, VENDOR_TEST_TIMEOUT_MS);

  describe("the choice answers of that one live response", registerChoiceInvariants);
  describe("the envelope of that same live response", registerEnvelopeInvariants);
  describe("the answers the engine asked for", registerRequestInvariants);
  describe("the assessment the engine returned", registerAssessmentInvariants);
}

// The key-gated half, and the whole of this file: the credential-redaction arms that
// shared this gate moved to `src/core/jev/client-redaction-scrub.test.ts` (D8), so nothing
// offline is excluded here — and the `beforeAll` below stays where it is, because a run
// that asks nothing of the vendor must not leave a request owed.
describe.skipIf(MISSING_VARS.length > 0)(SUITE_TITLE, registerLiveResponseSuite);
