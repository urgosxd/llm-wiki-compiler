/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/models.ts
 * @description The `IngestionResult` response model and the request validators.
 *
 * Split out of `routes/ingest.ts` as its own unit because the FastAPI wire shapes
 * — including the field order that becomes the JSON key order — are a contract
 * the endpoint logic only consumes.
 */

import { z } from "zod";

import { pydanticBoolean, pydanticUuid } from "../../errors.js";
import { CONTRADICTION_ENGINE_UNCONFIGURED, type ContradictionNotAssessedReason } from "../../core/lint/semantic-contradiction.js";


/**
 * `IngestionResult` — the response body, in Pydantic's declaration order.
 *
 * Declared here rather than in `dto.ts` because `dto.ts` is outside this slice's
 * edit surface. Field order is the response's JSON key order, and it matches the
 * oracle byte for byte.
 *
 * ## Where the degradation counters are, and why they are not here
 *
 * `mangledChunks` and `schemaViolations` are deliberately absent from this wire
 * shape: the ten keys above are the oracle contract, so the extraction run's
 * quality cannot travel on the response. It is recorded in the document's `audit`
 * blob instead — under the `extraction` section, optional and absent on a healthy
 * ingest — and read back through `GET /stacks/:stackId/documents/:doc_id`. A
 * caller that wants to know whether a small `entities_extracted` was a thin
 * document or an impaired run must read that, not this.
 */
export const IngestionResult = z.object({
  document_id: pydanticUuid(),
  chunks_created: z.number().int(),
  entities_extracted: z.number().int(),
  entities_in_stack: z.number().int(),
  relationships_extracted: z.number().int(),
  relationships_written: z.number().int(),
  relationships_in_stack: z.number().int(),
  truncated: z.boolean(),
  descriptions_synthesized: z.boolean(),
  /**
   * Whether the entity counters of THIS body are still waiting to be computed. Always `true` here.
   *
   * Phase one stores a document's chunks and extracts nothing: no model call, no
   * `ontology_entities` row, no `ontology_relationships` row. So `entities_extracted: 0` and
   * `relationships_extracted: 0` on this body are a **phase-one placeholder** — they say NOT
   * COMPUTED, never "none found" — and the real counts arrive only in `CompileResult` from
   * `POST /stacks/{stack_id}/documents/{doc_id}/compile`, which carries the SAME field name as
   * `false` because that run really did compute them. A client that ignores this field reads the
   * body exactly as before; one that reads it can tell the two zeroes apart.
   */
  extraction_pending: z.boolean(),
});

/** The response payload, derived from {@link IngestionResult} so they cannot drift. */
export type IngestionResultDto = z.infer<typeof IngestionResult>;

/**
 * `CompileCore` — the fields a compile reported before the semantic assessment existed,
 * plus the flag that marks its counters as computed.
 *
 * Kept as its own schema because it is what the seam's last stage PRODUCES: the contradiction
 * assessment runs outside every transaction and the count it stored is known only after that
 * transaction commits, so `commitWith` cannot fill those fields. It answers this shape, and
 * {@link CompileResult} appends the assessment's four fields to it.
 */
export const CompileCore = z.object({
  document_id: pydanticUuid(),
  chunks_read: z.number().int(),
  entities_extracted: z.number().int(),
  entities_in_stack: z.number().int(),
  relationships_extracted: z.number().int(),
  relationships_written: z.number().int(),
  relationships_in_stack: z.number().int(),
  descriptions_synthesized: z.boolean(),
  /**
   * Whether the entity counters of THIS body are still waiting to be computed. Always `false` here.
   *
   * This body IS the run that extracted, so a `0` in `entities_extracted` or
   * `relationships_extracted` is a **computed zero** — the extraction read this document's stored
   * chunks and genuinely found nothing — and never the phase-one placeholder `IngestionResult`
   * answers with `true` in the same position. Same field name, opposite truthful value, so a
   * client holding either body cannot confuse the two states.
   */
  extraction_pending: z.boolean(),
});

/** The compile's core payload, derived from {@link CompileCore} so they cannot drift. */
export type CompileCoreDto = z.infer<typeof CompileCore>;

/**
 * The closed set of reasons a compile reports when the assessment produced no result.
 *
 * Declared here rather than left as a bare `string` because the set IS closed: the seam
 * (`core/lint/semantic-contradiction.ts`, {@link ContradictionNotAssessedReason}) can report these
 * three and no fourth value. A free string would let "there is a reason I do not know" reach a
 * client looking exactly like a fourth outcome, and would turn a typo in the seam into a wire value
 * nobody agreed to.
 *
 * The three are answered differently by a caller, which is why they are distinguished at all: an
 * unconfigured engine is a deployment fact nobody has to fix, a failed assessment is a fault to look
 * at, and an exhausted pair ceiling is a configuration to raise.
 *
 * ## Why `budget-exhausted` has no environment door
 *
 * The third reason is reachable only through an INJECTED runtime (a programmatic ceiling), never
 * through the environment door. It needs `maxPairs: 0`, and `readPositiveInt`
 * (`core/contradiction/engine-config.ts`) coerces every non-positive
 * `LLMWIKI_CONTRADICTION_MAX_PAIRS` to `DEFAULT_MAX_CANDIDATE_PAIRS` (200), so an
 * environment-configured deployment cannot express it. The member is real, typed and testable by
 * injection — a caller that supplies a runtime with an explicit `maxPairs: 0` receives it — and the
 * door is deliberately NOT widened: a zero ceiling would duplicate what
 * `LLMWIKI_CONTRADICTION_ENGINE=0` already means ("do not assess"), so admitting one is a separate
 * product decision about the environment door rather than a reading of this closed set.
 *
 * ## Why it cannot drift from the seam
 *
 * Two compile-time checks, in both directions. The `satisfies` below refuses a value the seam cannot
 * emit, and `contradictionReport` (`compile.ts`) assigns `outcome.reason` — typed as the full union —
 * into {@link CompileResult}'s narrower field, so a fourth reason added to the union FAILS TO
 * TYPECHECK until it is named here. Neither check can be satisfied by editing a test.
 */
const CONTRADICTION_REASONS = [
  CONTRADICTION_ENGINE_UNCONFIGURED,
  "assessment-failed",
  "budget-exhausted",
] as const satisfies readonly ContradictionNotAssessedReason[];

/**
 * The closed set of states `contradiction_assessment` reports.
 *
 * Two values, and the three OUTCOMES are told apart by the pair with
 * {@link CompileResult.shape.contradiction_findings}: `assessed` with zero findings is a graph judged
 * and CLEAR, `assessed` with one or more is a graph that contradicts itself, and `not-assessed` is a
 * run that produced no judgement at all. A third state is deliberately NOT on the wire — it would be
 * a new contract value for information the two fields already carry.
 */
const CONTRADICTION_ASSESSMENTS = ["assessed", "not-assessed"] as const;

/**
 * `CompileResult` — the response body of `POST .../compile`, in declaration order.
 *
 * The nine keys of {@link CompileCore} come first and keep their order, so a client that reads
 * them is unaffected; the assessment's fields are APPENDED by `extend`, in the order it declares
 * them.
 *
 * ## What the appended fields say, and why they are unconditional
 *
 * A compile now reports what the semantic contradiction engine found over its committed diff, and
 * the three outcomes must be distinguishable from the body: `assessed` with a count (zero or more),
 * `not-assessed` with a reason, or — the third — an assessment that never ran because the
 * deployment configured no engine. All four keys are therefore emitted on EVERY real compile,
 * with `null` stating "not applicable" rather than absence: a client must never have to infer a
 * fact from a missing key, because "this deployment has no engine" and "this server changed its
 * response shape" would read the same.
 *
 * The field order of the nine core keys is the response's JSON key order and matches the oracle
 * byte for byte.
 *
 * ## Where the degradation counters are, and why they are not here
 *
 * `mangledChunks` and `schemaViolations` are deliberately absent from this wire shape: the ten
 * keys of the ingest response are the oracle contract, so the extraction run's quality cannot
 * travel on the response. It is recorded in the document's `audit` blob instead — under the
 * `extraction` section, optional and absent on a healthy ingest — and read back through
 * `GET /stacks/:stackId/documents/:doc_id`. A caller that wants to know whether a small
 * `entities_extracted` was a thin document or an impaired run must read that, not this.
 *
 * ## Why it is NOT `IngestionResult`
 *
 * A compile and an ingest report different work, and two of the ingest keys would have to lie to
 * fit: there is no `chunks_created`, because a compile creates no chunk (`chunks_read` replaces it
 * and counts the stored `document_chunks` rows the run extracted from), and there is no
 * `truncated`, because truncation is a READ-STAGE fact a compile never observes — it would be a
 * constant, and a constant on a wire shape is worse than an absent key.
 */
export const CompileResult = CompileCore.extend({
  /** Whether the semantic contradiction assessment ran over this compile's committed diff. */
  contradiction_assessment: z.enum(CONTRADICTION_ASSESSMENTS),
  /**
   * How many contradictions the assessment reported — and, being the count tx2 persisted, how many
   * of this Stack's finding rows this run stored or refreshed.
   *
   * `0` for an `assessed` run that was judged CLEAR and `0` for a run that was not assessed at all:
   * the two are told apart by {@link CompileResult.shape.contradiction_assessment}, never by this
   * number alone. A failed assessment cannot reach the wire as a bare zero.
   */
  contradiction_findings: z.number().int(),
  /**
   * Why the assessment reported nothing, when it did not run to a result.
   *
   * One of `engine-unconfigured` (no credential or the engine switch off), `assessment-failed` (the
   * vendor or the read behind it failed) or `budget-exhausted` (the pair ceiling admitted none of
   * the diff's candidates) — validated as the closed set in {@link CONTRADICTION_REASONS}, so an
   * unknown string is refused at the validator rather than shipped to a client; `null` when the
   * assessment ran.
   */
  contradiction_reason: z.enum(CONTRADICTION_REASONS).nullable(),
  /**
   * The failure text or the budget arithmetic behind {@link CompileResult.shape.contradiction_reason}.
   *
   * The sentence that happened, kept verbatim, so an operator acts on the vendor's own words rather
   * than on a summary; `null` when there is nothing more to say.
   */
  contradiction_detail: z.string().nullable(),
  /**
   * Chunks this compile reused without requesting an extraction from the provider: L2 cache hits
   * plus every stored chunk of an unchanged document `mode:"changed"` skipped via the L1 ledger.
   *
   * `0` in `mode:"all"`, where every stored chunk is sent to the provider.
   */
  reused_chunks: z.number().int(),
  /**
   * Chunks for which this compile made one provider extraction call (retries do not inflate it).
   *
   * `chunks_read` equals `reused_chunks + extracted_chunks` on every compiled and unchanged-skipped
   * document.
   */
  extracted_chunks: z.number().int(),
});

/** The compile response payload, derived from {@link CompileResult} so they cannot drift. */
export type CompileResultDto = z.infer<typeof CompileResult>;

/**
 * `CompilePlan` — the response body of a `dry_run` compile, in declaration order.
 *
 * ## Why it is NOT `CompileResult`
 *
 * A plan describes work that has NOT happened. Reusing the compile result shape would
 * have forced five fields to lie: `chunks_read` would report chunks nobody extracted,
 * and `entities_extracted`, `entities_in_stack`, `relationships_*` and
 * `descriptions_synthesized` would all be zeroes that read like a run which found
 * nothing. A caller could not tell a cheap plan from an empty compile, which is exactly
 * the confusion this repository keeps finding.
 *
 * So the plan is its own shape and carries only what it can honestly report:
 *
 * - `dry_run` — always `true`. A literal rather than a boolean, because a payload that
 *   can say `false` can be mistaken for a completion.
 * - `planned_chunks` — the stored chunks this run would send to the extraction provider:
 *   every chunk in `mode:"all"`; in `mode:"changed"` the L2 cache misses the read-only
 *   preflight finds for every chunk, including an unchanged document (all-warm yields `0`;
 *   missing or corrupt L2 rows yield their misses).
 * - `planned_chat_requests` — the chat requests that implies BEFORE RETRIES. Extraction
 *   sends one chat request per planned chunk, so it equals `planned_chunks`; it is reported
 *   separately because the equal sign is a property of the extraction step, not of the
 *   chunk count, and a future change to how chunks are batched has exactly one place to
 *   show up. A real run can issue MORE than this: `withProviderRetry` retries a transient
 *   failure up to `TRANSIENT_ATTEMPTS` (3) times, so the bill can be up to three times
 *   the plan. The cap bounds planned requests, not the final number of requests sent.
 * - `cap` — the bound in force for this deployment, so the comparison is auditable
 *   without knowing how the environment is configured.
 * - `would_refuse` — what the real run would do, obtained by asking the cap module's own
 *   `assertWithinExtractionRequestCap` about `planned_chunks` and `cap` and catching its
 *   refusal, so the plan and the real run cannot disagree about the boundary.
 * - `reused_chunks` — chunks the read-only L2 preflight finds warm (so an all-warm unchanged
 *   document reports its chunks here); `0` in `mode:"all"`.
 */
export const CompilePlan = z.object({
  dry_run: z.literal(true),
  planned_chunks: z.number().int(),
  planned_chat_requests: z.number().int(),
  cap: z.number().int(),
  would_refuse: z.boolean(),
  reused_chunks: z.number().int(),
});

/** The dry-run payload, derived from {@link CompilePlan} so they cannot drift. */
export type CompilePlanDto = z.infer<typeof CompilePlan>;

/** Path-parameter validator for `:stackId`, keyed by the parameter name. */
export const StackIdParams = z.object({ stackId: pydanticUuid() });

/** Path-parameter validator for `:doc_id`. */
export const DocIdParams = z.object({ doc_id: pydanticUuid() });

/**
 * Query-parameter validator for `synthesize_descriptions`.
 *
 * `Optional[bool] = Query(None)`: absent is `undefined`, and any present value
 * must be a boolean Pydantic can parse. Measured: `""` and `"maybe"` both answer
 * `bool_parsing`; `"true"`/`"false"` pass. A repeated parameter takes the
 * **last** value, which is what Express's query parser hands over as an array,
 * and what Starlette's `getlist(...)[-1]`-equivalent behaviour yields — measured
 * with `?synthesize_descriptions=true&synthesize_descriptions=false` and the
 * reverse order.
 */
/** The three admission contracts this endpoint offers, in the option's own spelling. */
export const INGEST_CONTRACTS = ["open", "strict", "persist"] as const;

/**
 * The two compile modes shared by BOTH compile routes.
 *
 * `changed` is the default (see {@link DEFAULT_COMPILE_MODE}): it requests the incremental compile,
 * reusing the document compile ledger and the L2 chunk extraction cache. `all` opts into the full
 * compile and re-extracts every stored chunk. The order is the pinned error-message order
 * (`all, changed`) and is deliberately NOT the default order.
 */
export const COMPILE_MODES = ["all", "changed"] as const;

/** One compile mode. */
export type CompileMode = (typeof COMPILE_MODES)[number];

/**
 * The compile mode a request that names none resolves to on BOTH compile routes and in MCP
 * `compile_kg`.
 *
 * Deliberately `changed`: absent `mode` used to mean `all` and the default moved to `changed`
 * (deliberate contract change), so a repeat compile of an unchanged document costs no provider
 * call. `all` stays available as the explicit full-compile opt-in.
 */
export const DEFAULT_COMPILE_MODE: CompileMode = "changed";

/**
 * Query-parameter validator for `ontology_contract`.
 *
 * ## What it selects, and why it is named this way
 *
 * It selects the extraction ADMISSION CONTRACT, using the vocabulary the
 * programmatic option already uses (`ExtractionOptions.contract`, whose three values
 * are exactly `open`, `strict` and `persist`). That reuse is the point: there is one
 * meaning of "strict" in this package and this parameter does not invent a second one.
 *
 * The three sit on ONE axis — what happens to a triplet the ontology turns away — so
 * every value below names an answer rather than a feature:
 *
 * - absent — the CONDITIONAL default, resolved where the Stack's declaration is known
 *   (`resolveOntologyContract` in `ontology-contract.ts`) and never here. A Stack that
 *   DECLARED an ontology resolves to `open`, so it behaves exactly as it did while every
 *   run defaulted to `open`. A Stack that declared NONE resolves to `strict`, so an
 *   unconfigured Stack is admitted against the documented default vocabulary instead of
 *   keeping every candidate the model proposes. The parameter is still optional and the
 *   enum it accepts is unchanged.
 * - `open` — the declaration ORIENTS the extraction: a candidate the catalog does not
 *   name is kept with the type and predicate the model proposed (S1, S7). Nothing is
 *   refused, so there is no second class to write.
 * - `strict` — the previous pipeline's behaviour, restored as an explicit opt-in. The
 *   declaration is an ADMISSION FILTER: a triplet whose entity type or predicate it does
 *   not name is dropped, counted in the document's `audit.ontology` section, and
 *   no `audit.open` section is written because nothing was kept against the catalog.
 * - `persist` — the declaration is enforced exactly as `strict` enforces it, and the
 *   triplet it turns away is KEPT. Both classes are stored with their class, their
 *   reason and the refused type, so the graph answers what the ontology decided instead
 *   of leaving the refusal unreadable. This is the contract the wiki `kg` dimension
 *   has always behaved like, which is why it is nameable from this endpoint at all.
 *
 * An explicit value always wins over the conditional default: a declared Stack that wants
 * a closed graph asks for `ontology_contract=strict`, and an unconfigured Stack that wants
 * the open path asks for `ontology_contract=open`.
 *
 * Anything else is a 422 in the query section, in the shape FastAPI gives a `Literal`
 * parameter — the endpoint already answers query failures that way.
 */
export const OntologyContractQuery = z.enum(INGEST_CONTRACTS);

export const IngestQuery = z.object({
  synthesize_descriptions: pydanticBoolean().optional(),
  ontology_contract: OntologyContractQuery.optional(),
});

/**
 * Query-parameter validator for `dry_run` — the COMPILE route's own override.
 *
 * ## Why this is NOT in {@link IngestQuery}
 *
 * It was, and that was a contract defect: both routes share `parseIngestRequest`, so
 * declaring the flag there made `POST .../ingest?dry_run=maybe` answer `422` where it has
 * always answered `200` — an unrequested behaviour change on an existing public route.
 * `dry_run` is a compile override, so it is validated on the COMPILE route alone (see
 * `parseDryRun` in `compile.ts`) and ingest answers exactly as it did before the flag
 * existed, for every value of it, garbage included.
 *
 * It accepts what `synthesize_descriptions` accepts (`1`/`true`/`0`/`false`) and refuses
 * anything else in the same query section of the same `422`, reported AFTER the ingest
 * parameters so the order stays `synthesize_descriptions`, `ontology_contract`, `dry_run`.
 * The compile route's own `mode` query is parsed separately, after `dry_run`, so it is not
 * declared here either.
 */
export const CompileQuery = z.object({
  dry_run: pydanticBoolean().optional(),
});
