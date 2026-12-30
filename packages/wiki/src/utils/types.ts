/**
 * Core type definitions for the wiki compiler.
 * All shared interfaces live here to keep the module boundary clean.
 */

import type { PageKind } from "../schema/types.js";
import type { HeldReason, ReviewMode } from "../review/policy.js";
import type { EntityId } from "../profile/types.js";
import type { ConnectorProvenance } from "../connectors/types.js";
import type { TrustDecision } from "../trust/decision.js";
import type { PageId } from "./page-id.js";
import type { SelectedPageRef } from "../search/retrieval.js";
import type { AnswerCitationReport } from "../citations/answer-types.js";
import type { AnswerCitationManifest, ValidatedAnswerKind } from "../citations/answer-manifest.js";
import type { IngestJobObserver } from "../services/ingest/jobs/types.js";
import type { DimensionsPort } from "@repo/foundation";
import type { Dimension } from "../dimensions/types.js";

/**
 * Lifecycle state of a concept or page's provenance.
 * - `extracted`: drawn directly from a source document.
 * - `merged`: synthesised from multiple sources during compilation.
 * - `inferred`: produced by the model from context, not directly cited.
 * - `ambiguous`: sources disagree or evidence is conflicting.
 * - `imported`: brought in from an external OKF bundle (durable origin marker
 *   recorded on the page itself; never produced by local compilation).
 */
export type ProvenanceState =
  | "extracted"
  | "merged"
  | "inferred"
  | "ambiguous"
  | "imported";

/**
 * Reference to another concept that contradicts the current one.
 * The slug points to the contradicting wiki page.
 */
export interface ContradictionRef {
  slug: string;
  reason?: string;
}

/**
 * Provenance metadata shared between extraction-time concept records and
 * page-frontmatter records. Both surfaces carry the same three optional
 * fields — confidence, lifecycle state, and contradictions — so a single
 * shared shape keeps the two ends of the pipeline from drifting apart as
 * new fields are added.
 *
 * Extended by {@link ExtractedConcept} and {@link WikiFrontmatter} via
 * `interface … extends ProvenanceMetadata`, so the JSON shapes
 * serialised on disk and over the LLM tool boundary stay byte-identical
 * to the previous flat layout (TypeScript erases the indirection at
 * compile time).
 *
 * `inferredParagraphs` used to live here too but was an unreliable
 * extraction-time guess about the future page body. It is now derived
 * from the rendered body at lint time (see
 * `checkInferredWithoutCitations`) — body is the single source of
 * truth, no metadata field involved.
 */
export interface ProvenanceMetadata {
  /** Numeric confidence in 0..1 — overall confidence in the content. */
  confidence?: number;
  /** Lifecycle state describing how the content was produced. */
  provenanceState?: ProvenanceState;
  /** Slugs of other concepts/pages whose evidence contradicts this one. */
  contradictedBy?: ContradictionRef[];
  /**
   * The prompt modifiers active when the page was generated, as `key=value`
   * pairs sorted by key. Absent when none were selected, and absent on pages
   * compiled before this was stamped. Distinguishes two pages carrying the same
   * `promptVersion`, which names the prompt implementation and not the run.
   */
  promptModifiers?: string[];
}

/** A single concept extracted from a source by the LLM. */
export interface ExtractedConcept extends ProvenanceMetadata {
  concept: string;
  summary: string;
  is_new: boolean;
  tags?: string[];
}

/** Per-source entry in .llmwiki/state.json. */
export interface SourceState {
  hash: string;
  concepts: string[];
  compiledAt: string;
  /**
   * Source identity (URL or path) recorded at ingest time.
   *
   * Persisted so a REMOVED source can still be named. The source file is the only
   * other place holding it, and by the time a deletion is detected that file is
   * gone — without this, nothing could tell the graph which document to retire.
   *
   * Optional because state written before v2 has none. Absence degrades safely:
   * a source whose identity is unknown is not forgotten from the graph, rather
   * than guessed at from a filename that was never the identity.
   */
  source?: string;
  /** Optional committed extraction metadata; malformed or older entries are cache misses. */
  extraction?: { fingerprint: string; sourceHash: string; concepts: ExtractedConcept[] };
  /**
   * v2 typed-ownership mirror of {@link concepts}: each bare concept slug
   * minted into a branded `concepts/<slug>` {@link EntityId}. Kept ALONGSIDE
   * the v1 `concepts` list (never replacing it) so a v2 state stays losslessly
   * downgradeable. Present only after migration to `version: 2`.
   */
  entities?: EntityId[];
}

/** Root shape of .llmwiki/state.json. */
export interface WikiState {
  version: 1 | 2;
  indexHash: string;
  sources: Record<string, SourceState>;
  /** Concept slugs frozen across batches to preserve content from deleted sources. */
  frozenSlugs?: string[];
  /**
   * v2 typed-ownership mirror of {@link frozenSlugs}: each frozen concept slug
   * minted into a branded `concepts/<slug>` {@link EntityId}. Kept ALONGSIDE
   * the v1 `frozenSlugs` list (never replacing it). Present only after
   * migration to `version: 2`.
   */
  frozenEntities?: EntityId[];
  /**
   * Digest of the user-selected prompt modifiers the last compile ran under —
   * see `promptModifiersDigest` in compiler/prompt-modifiers.ts. `""` records
   * "none selected", and an ABSENT field reads the same way — see
   * `promptModifiersChanged` for why absence is not its own third state.
   */
  promptModifiers?: string;
}

/**
 * Change detection result for a single source DOCUMENT.
 *
 * ## Why `file` carries a source identity and not a filename
 *
 * The key used to be a filename because the corpus was a directory. Two things
 * break that now that documents are rows:
 *
 *  - A filename is not unique. `alpha` and `Alpha!` both slugify to `alpha.md`,
 *    and the file writer's collision disambiguation is what kept them apart on
 *    disk. A row has no such side channel.
 *  - A deletion has to name the document it retires, and by then the file is
 *    gone -- `SourceState.source` exists precisely to remember the identity for
 *    that case.
 *
 * So the field keeps its name (eight call sites read it as the key) and carries
 * the identity, which IS unique per Stack.
 */
export interface SourceChange {
  /** Source identity (URL, path, or `manual:<sha>`), unique within the Stack. */
  file: string;
  status: "new" | "changed" | "unchanged" | "deleted";
  /** Contribution retirement caused by selection policy, not a document removal. */
  reason?: "deselected";
}

/** Wiki page frontmatter parsed from YAML. */
export interface WikiFrontmatter extends ProvenanceMetadata {
  title: string;
  sources: string[];
  summary: string;
  orphaned?: boolean;
  tags?: string[];
  aliases?: string[];
  /** Source keys that contribute to the page but are not cited by its prose; omitted when fully attributed. */
  attributionGaps?: string[];
  createdAt: string;
  updatedAt: string;
  /**
   * Optional typed page kind. Defaults to "concept" when absent so existing
   * pages compiled before the schema layer existed continue to work.
   * Uses the canonical PageKind union from the schema layer — import is
   * type-only so it is erased at compile time and creates no runtime cycle.
   */
  kind?: PageKind;
}

/**
 * The two compile modes shared by the wiki compile pipeline.
 *
 * `changed` is the default (see {@link DEFAULT_COMPILE_MODE}): source-level
 * incremental compilation that extracts only new or changed sources and skips
 * unchanged ones. `all` requests a forced full compile that re-extracts and
 * re-renders every source. The order matches the contract spelling
 * (`changed`, `all`) so surfaces can reuse it for validation messages.
 */
export const COMPILE_MODES = ["changed", "all"] as const;

/** One wiki compile mode. */
export type CompileMode = (typeof COMPILE_MODES)[number];

/**
 * The compile mode an absent `mode` resolves to on every wiki compile surface.
 *
 * Deliberately `changed`: it preserves the established incremental behaviour,
 * where an up-to-date corpus performs no extraction and exits early.
 */
export const DEFAULT_COMPILE_MODE: CompileMode = "changed";

/** Summary entry used in index.md generation. */
export interface PageSummary {
  title: string;
  slug: string;
  summary: string;
}

/** Structured result returned by the compile pipeline. */
export interface CompileResult {
  compiled: number;
  skipped: number;
  deleted: number;
  concepts: string[];
  pages: string[];
  errors: string[];
  /**
   * The compile mode this run RESOLVED to: `options.mode ?? "changed"`.
   *
   * Optional so existing literal consumers of `CompileResult` remain valid,
   * but the compiler fills it on every result, including early exits and
   * lock-busy refusals, so callers can read the mode the run actually used.
   */
  mode?: CompileMode;
  /**
   * Set when the run never started because another mutation held the lock.
   *
   * A flag rather than only an `errors` string because callers must BRANCH on it:
   * an HTTP handler answers 409 and invites a retry, while a genuine compile
   * failure is a different status entirely. Prose cannot be branched on reliably,
   * and `errors` is populated for ordinary failures too, so its presence is not a
   * discriminator.
   */
  busy?: true;
  /**
   * The pages this run REMOVED, by slug, in the order it removed them.
   *
   * PRESENT only when the run removed at least one: a compile that detected no deleted source, or
   * whose deleted source owned no page exclusively, or whose deleted source was not a RETRACTED
   * identity, omits the field entirely, so a caller can tell "removed nothing" from "removed these"
   * by key presence and never by an empty array.
   *
   * Why it is a member of the result rather than a log line: the terminal message of the
   * delete-triggered compile has to NAME what that run did, and a run that removed a page must not
   * be able to emit the same sentence as a run that removed none. These slugs are the run's own
   * record of the removal — not a re-read of the corpus afterwards, which could attribute another
   * run's page to this one.
   *
   * REMOVALS ONLY, and the field name predates that. It carried the MARKED slugs before the
   * retraction decision narrowed the action by cause; the mark path now (`markOrphaned`,
   * `compiler/orphan.ts`) reports nothing here at all, and only `removeRetractedSourcePages` fills
   * it. A marked page still EXISTS, so it is not one of these slugs, and a reader that needs the
   * marked population asks the status read's own `orphanedPages` (`src/status/collect.ts`), which is
   * the surface that carries it. On a file-backed project this field is always absent: retraction
   * exists only as a Stack row (`wiki.source_documents.retracted_at`), so that backend marks every
   * cause and removes none.
   */
  orphanedPages?: readonly string[];
}

/** Optional behaviour controls for the compile pipeline. */
export interface CompileOptions {
  /**
   * How much extraction work the run performs.
   *
   * - `changed` (default): source-level incremental compilation — only new,
   *   changed and deleted sources are processed; unchanged sources are skipped
   *   and the run exits early when nothing changed.
   * - `all`: forced full — every source is treated as changed/new and is
   *   re-extracted and its pages re-rendered, bypassing the extraction
   *   snapshot cache. `changeFilter` still applies first and scopes the run.
   *
   * A scoped regeneration (`compileRecompiling`) wins over this option: the
   * recompile scope resolves without forced-full promotion.
   */
  mode?: CompileMode;
  /**
   * Narrows a compile run to a subset of detected source changes. Applied to the
   * FULL change set from `detectChanges` (new | changed | deleted) immediately
   * after detection and BEFORE affected-source expansion. A change is processed
   * only if the predicate returns true; the deleted entries it keeps still go
   * through deletion/orphan bookkeeping. Omitted ⇒ all detected changes are
   * processed (normal compile). Used by `refresh --stale` to scope a run.
   */
  changeFilter?: (change: SourceChange) => boolean;
  /**
   * Skip schema seed-page generation (but still run index/MOC/link/embedding
   * finalization). Used by `refresh --stale` so a stale-repair run does not
   * write seed pages unrelated to the repair.
   */
  skipSeedPages?: boolean;
  /**
   * Maximum concurrent LLM calls during compile (extraction + page generation).
   * Set by the `--concurrency` flag; overrides LLMWIKI_COMPILE_CONCURRENCY and
   * the built-in default. Out-of-range values are clamped with a warning.
   */
  concurrency?: number;
  /**
   * Extra instructions appended to the built-in compile prompts, for a host
   * that needs deployment-specific editorial or publication guidance without
   * forking the prompts.
   *
   * ADDITIVE: it never replaces a built-in instruction, and it is placed before
   * the source material so the full instruction block still precedes the
   * content it describes. Blank or whitespace-only is the same as omitting it,
   * and omitting it leaves the prompt byte-identical.
   *
   * ADVISORY, not enforceable. It makes a model more likely to follow a rule; it
   * cannot make it obey one, and nothing verifies that it did. Anything that
   * must hold belongs in a lint rule or a trust gate.
   *
   * A prompt modifier: changing it invalidates pages compiled under the previous
   * policy, and its digest is recorded per page. See compiler/prompt-modifiers.ts.
   */
  systemPolicy?: string;
  /**
   * Refresh semantic embeddings after compilation. Defaults to true.
   * Set to false for a lexical-only build with no embedding-provider calls or
   * pending-embedding retries.
   */
  embeddings?: boolean;
  /**
   * Observe the run as the stages of an async ingest job.
   *
   * Carried on the OPTIONS rather than as a separate parameter because it is an
   * observation of this run, not an input to it: it changes no page, no prompt, no
   * digest and no outcome. The CLI, the MCP server and the SDK omit it and behave
   * exactly as before.
   */
  jobObserver?: IngestJobObserver;
  /**
   * Environment the run should resolve its Stack from; defaults to `process.env`.
   *
   * ## Why this exists
   *
   * Every storage seam in the pipeline already took an environment as an argument —
   * `wikiStateRowsBackend`, `resolvePageSeams`, `sourceContentReading` and the rest —
   * but the pipeline called them all with the literal `process.env`. So a host serving
   * several Stacks had no way to compile into a chosen one, and had to mutate
   * `process.env` from outside to do it. That mutation is correct only while no two
   * runs overlap, which is true today because of locks and is not a property this
   * pipeline can guarantee.
   *
   * Passing the environment collapses that whole class: the caller owns the value, the
   * pipeline never reads the ambient one, and two runs cannot see each other's Stack.
   *
   * Omitted, behaviour is unchanged — the CLI, the SDK and every existing test keep
   * compiling against the process environment exactly as before.
   */
  env?: NodeJS.ProcessEnv;
  /**
   * The configured dimensions, when the caller already holds them.
   *
   * OPTIONAL, AND OMITTING IT IS VALID: the compiler composes this build's own
   * default port at the point of use, so an absent port means "resolve with the
   * default" — never "throw", and never "resolve nothing". A required field would
   * be a breaking change for every embedder reaching a compile through
   * `createWiki().compile()`; an optional field that refused at runtime is the same
   * break discovered later instead of at the call site.
   *
   * It is consulted for graph retirement, the one dimension resolution a compile
   * performs itself. A supplied port is the caller's own answer to "which dimensions
   * does this deployment have", so a run that accepted it and then read the ambient
   * switch anyway would retire from a different graph than the caller named.
   */
  dimensionsPort?: DimensionsPort<Dimension>;
}

/**
 * A wiki page change that was once recorded for human review.
 *
 * Persisted as JSON under `.llmwiki/candidates/<id>.json`, or as a
 * `wiki.review_candidates` row, by staging paths that no longer exist: nothing
 * produces a new record now, and no surface promotes or rejects one. What
 * survives is the READ side — stored records stay readable, so this shape still
 * describes real data on disk.
 */
export interface ReviewCandidate {
  /** Exclusive reviewed-answer discriminator and proposal audit metadata. */
  candidateKind?: ValidatedAnswerKind;
  citationManifest?: AnswerCitationManifest;
  /** Stable identifier, and the name a stored record is keyed by. */
  id: string;
  /** Human-readable concept title. */
  title: string;
  /** Filename slug that the page would be written to. */
  slug: string;
  /** Short summary copied from the LLM extraction. */
  summary: string;
  /** Source filenames that contributed to this candidate. */
  sources: string[];
  /** Full page content (frontmatter + body) ready to be written verbatim. */
  body: string;
  /** ISO timestamp recorded when the candidate was generated. */
  generatedAt: string;
  /**
   * Origin recorded on the record: policy-selected, forced, imported or
   * connector-fetched. The `policy` and `forced` literals have no producer any more
   * — every candidate stager is retired — and stay declared so records written
   * before the retirement remain readable.
   */
  reviewMode: ReviewMode;
  /** Structured reasons the candidate is awaiting review. */
  heldReasons: HeldReason[];
  /**
   * Wiki subdir the approved page is written to; defaults to concepts.
   * OKF query docs set `queries` to round-trip back into the right subdir.
   */
  targetDirectory?: "concepts" | "queries";
  /**
   * Typed entity directory the approved page routes to under a configurable
   * profile (e.g. `"papers"`). Phase-2 typed-target metadata; OMITTED for
   * default-profile candidates.
   */
  targetEntityType?: string;
  /**
   * Trust Guard decision attached to this candidate at generation time, so
   * reviewers see how the write was routed. Phase-2 typed-target metadata;
   * OMITTED for default-profile candidates.
   */
  trustDecision?: TrustDecision;
  /** Original OKF bundle-relative path, for imported candidates. */
  okfPath?: string;
  /**
   * SHA-256 (hex) of the TARGET page's content captured when this candidate was
   * proposed — a stale-state guard for a candidate that UPDATES an existing page
   * (e.g. a `lint --fix-propose` repair). At approval the live target is
   * re-hashed and the write is refused if it no longer matches, so a page edited
   * since the proposal is never clobbered. OMITTED for candidates that create a
   * new page or carry no pre-image expectation.
   */
  expectedTargetHash?: string;
  /**
   * The complementary CLOSED precondition: the proposal expected NO page at the
   * target. At approval the write is refused if a page now exists (created since
   * the proposal), so a create-after-proposal never blind-overwrites. Mutually
   * exclusive with {@link expectedTargetHash}; omitted when the candidate carries
   * no precondition at all.
   */
  expectTargetAbsent?: boolean;
  /** Host-authored provenance for connector-fetched candidates. */
  connectorProvenance?: ConnectorProvenance;
  /** Confidence parsed from the generated page frontmatter, for review display. */
  confidence?: number;
  /** True when the generated page frontmatter declares contradictions. */
  contradicted?: boolean;
  /**
   * Per-source incremental-state snapshots captured at compile time.
   *
   * Approving the candidate persists these into `.llmwiki/state.json` so the
   * source files are marked compiled and won't be reprocessed on the next
   * `compile` run. Without this, approved candidates would silently
   * regenerate on every subsequent compile.
   */
  sourceStates?: Record<string, SourceState>;
  /**
   * Digest of the prompt modifiers this candidate was GENERATED under — see
   * `promptModifiersDigest` in compiler/prompt-modifiers.ts.
   *
   * Compile skips a source whose pending candidate already covers it, which is
   * only true when that candidate was produced under the same selection. The
   * source hash alone cannot say so: the bytes are identical across a modifier
   * change while the candidate's wording is stale. Absent on candidates written
   * before this was recorded, and read as "none selected" like the state field.
   */
  promptModifiers?: string;
  /**
   * Schema lint violations detected at candidate-generation time.
   *
   * Populated when the candidate body violates a schema rule (e.g. fewer
   * wikilinks than the kind's `minWikilinks` requires). Only set when at
   * least one violation exists — absent when the candidate is clean.
   * Recorded with the candidate and round-tripped by the row store; no surface
   * reads it back to gate a write any more.
   */
  schemaViolations?: import("../linter/types.js").LintResult[];
  /**
   * Provenance lint violations detected at candidate-generation time.
   *
   * Covers malformed claim citations (`^[file.md:abc]`), out-of-bounds
   * line spans, and citations referencing source files that don't exist.
   * Surfaced beside schema violations for the same reason: a stored record
   * carries the citation findings the page had when it was recorded, so a
   * reader can see them without re-linting the corpus.
   */
  provenanceViolations?: import("../linter/types.js").LintResult[];
}

/** A single chunk citation surfaced as part of a query result. */
export interface ChunkCitation {
  /**
   * Qualified parent-page id (`<namespace>/<part>`) — keeps same-slug chunks
   * (`concepts/foo` vs `papers/foo`) distinct in provenance/reasoning/debug.
   */
  pageId: PageId;
  slug: string;
  title: string;
  chunkIndex: number;
  score: number;
  text: string;
}

/** Diagnostic snapshot of how the retrieval pipeline picked context. */
export interface RetrievalDebug {
  /** Pages selected after collapsing chunks to their parent qualified pageId. */
  pages: Array<{ pageId: PageId; score: number }>;
  /** Top-ranked chunks before the page-collapse step. */
  chunks: ChunkCitation[];
  /** True when chunk-level entries drove the selection (vs. page-level fallback). */
  usedChunks: boolean;
  /** True when reranking reordered the initial semantic ranking. */
  reranked: boolean;
}

/** A structured warning surfaced in a {@link QueryResult} (S6). */
export interface QueryWarning {
  code: string;
  message: string;
}

/** Structured result returned by the query pipeline. */
export interface QueryResult {
  answer: string;
  /**
   * Link diagnostics, not factual support. Omitted when collection fails (or by
   * older producers); an available report with no recognized links has citations: [].
   */
  answerCitations?: AnswerCitationReport;
  /** Requested publication was refused; the generated answer remains available. */
  publicationRefusal?: {
    /**
     * Why the request was refused. `answers-not-persisted` is the only live one: the wiki
     * stores concepts, and an answer is not one, so `query --save` is refused instead of
     * redirected (`odd/tasks/wiki-concepts-only.md`, S6). The other four are retained for
     * producers of older results.
     */
    code: "pending" | "broken" | "unavailable" | "profile-disabled" | "answers-not-persisted";
    targets: string[];
    message: string;
  };
  /**
   * Legacy DERIVED display field: the bare page-part of each selected
   * {@link pageIds} entry (via `slugFromPageId`). Kept populated for back-compat
   * with consumers that read slugs; prefer {@link pageIds}/{@link refs} as the
   * canonical, collision-free identity (a typed `papers/foo` and a concept `foo`
   * share the slug `foo` but are DISTINCT pageIds).
   */
  selectedPages: string[];
  /**
   * Canonical qualified ids the answer was grounded on (`<namespace>/<part>`),
   * deduped and order-preserved. Carries the typed namespace so a `papers/foo`
   * hit grounds on `wiki/papers/foo.md`, never `wiki/concepts/foo.md`.
   */
  pageIds: PageId[];
  /** The selected page refs (qualified id + slug + title + selection kind). */
  refs: SelectedPageRef[];
  reasoning: string;
  saved?: string;
  /** Populated when the query was run in debug mode. */
  debug?: RetrievalDebug;
  /**
   * Degrade warnings surfaced in the result payload (S6) rather than only
   * logged: an outdated (non-v3) or unavailable index degrades query to
   * lexical/index selection (`embedding-index-outdated`), a failing embed call
   * degrades to the same fallback (`embedding-degraded`), and a selected page
   * that could not be hydrated into the prompt is dropped from the identity
   * fields (`page-hydration-dropped`). Omitted (key absent) when there are no
   * warnings, so a healthy query is unchanged.
   */
  warnings?: QueryWarning[];
}

/**
 * Source type tag persisted in frontmatter to describe the ingest origin.
 *
 * `file` covers the text-shaped formats handled by `src/ingest/file.ts`
 * (`.md`, `.txt`); `docx` is its own member because a Word document is a zip of
 * OOXML parts and needs a dedicated adapter, exactly as `pdf` does.
 */
export type SourceType = "web" | "file" | "image" | "pdf" | "docx" | "transcript";

/** Outcome of a source write: a new file, a content change, or a no-op. */
export type WriteStatus = "created" | "updated" | "unchanged";

/** Structured result returned by the ingest pipeline. */
export interface IngestResult {
  filename: string;
  charCount: number;
  truncated: boolean;
  source: string;
  /** Detected source type; undefined for legacy results produced before this field was added. */
  sourceType?: SourceType;
  /** Whether the source file was created, updated (content changed), or unchanged (no-op). */
  writeStatus: WriteStatus;
}

/**
 * A single source span pointing back into ingested source text.
 * Spans are inclusive on both ends and 1-indexed when referring to lines,
 * mirroring the way humans cite editor line numbers.
 */
export interface SourceSpan {
  /** Source filename (e.g. `paper.md`) — always relative to `sources/`. */
  file: string;
  /** Optional inclusive line range; `start` and `end` may be equal. */
  lines?: { start: number; end: number };
}

/**
 * A claim-level citation parsed from a `^[file.md:42-58]` or
 * `^[file.md#L42-L58]` marker. The plain `^[file.md]` form parses with
 * `spans[i].lines` undefined, preserving paragraph-level provenance.
 */
export interface ClaimCitation {
  /** Raw text inside the brackets, useful for diagnostics. */
  raw: string;
  /** One or more source spans contributed by this marker. */
  spans: SourceSpan[];
}
