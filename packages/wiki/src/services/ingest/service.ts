/**
 * @file src/services/ingest/service.ts
 * @description The ingest transaction, owned in one place.
 *
 * Every client that ingests — the CLI, the MCP server, and the HTTP host — must
 * reach THIS code. The reason is not tidiness: ingest writes across two systems
 * that share no transaction manager (a markdown file on the filesystem and rows
 * in Postgres), so the project lock and the dimension coordinator are the only
 * things keeping them in sync. A client that took a different path would silently
 * lose that guarantee.
 *
 * ## The lock wraps the whole transaction
 *
 * `saveSource` and the journal each take the lock around their own file
 * operation, which protects one write and not one run. Two concurrent ingests
 * could interleave their wiki and graph commits, and a rollback triggered by one
 * would revert the other's file. The lock therefore spans prepare + commit +
 * discard, and it lives in `.llmwiki/`, so it excludes across PROCESSES — the MCP
 * server is a separate process over the same project.
 *
 * Fail-fast, not blocking: a request handler that waited would park invisibly for
 * as long as another client's ingest takes. Callers get `LockBusyError` and retry
 * on their own terms.
 */

import { tryWithOrdinaryMutationLock } from "../../utils/mutation-lock.js";
import path from "path";
import { createHash } from "node:crypto";
import type { DimensionsPort } from "../../sdk/core-types.js";
import type { DatabaseHandle } from "@repo/foundation";
import {
  classifierLintObservation,
  createDimensionsDatabase,
  describeDimensionOutcomes,
  ingestDimensions,
  resolveDimensions,
} from "../../dimensions/index.js";
import type {
  Dimension,
  DimensionInput,
  DimensionName,
  DimensionOutcome,
  DimensionsDatabase,
  IngestDimensionsOptions,
  IngestOutcome,
} from "../../dimensions/index.js";
import type { HeldArtifact, HoldForReview, ReviewHold, ReviewHoldResult } from "../../dimensions/review-hold.js";
import type { StoredWikiWrite } from "../../dimensions/wiki/store-dimension.js";
import { CLASSIFIER_DIMENSION } from "../../dimensions/blocking-eligibility.js";
import { requireStackId } from "../../dimensions/stack-authority.js";
import type { LintResult } from "../../linter/types.js";
import {
  asStoredWikiWrite,
  createPendingResolution,
  expirePendingResolutions,
} from "../resolution/pending-store.js";
import { resolveStackAuthority } from "../../dimensions/stack-authority.js";
import { suppressAccepted } from "../resolution/suppression.js";
import { projectSourceMarkdown } from "../../dimensions/wiki/source-projection.js";
import { LockBusyError } from "../../utils/lock.js";
import { appendLog } from "../../utils/activity-log.js";
import { SOURCES_DIR } from "../../utils/constants.js";
import * as output from "../../utils/output.js";
import { verbose } from "../../utils/output.js";
import ingestWeb from "../../ingest/web.js";
import ingestFile from "../../ingest/file.js";
import ingestPdf from "../../ingest/pdf.js";
import ingestDocx from "../../ingest/docx.js";
import ingestImage from "../../ingest/image.js";
import ingestTranscript from "../../ingest/transcript.js";
import { buildDocument, enforceCharLimit, enforceMinContent } from "./document.js";
import { classifyDocumentThreats } from "./classify-document.js";
import { lintCorpusAfterCommit } from "../../dimensions/wiki/corpus-lint.js";
import { detectSourceType } from "./source-detection.js";
import { lintRunOf, type IngestJobObserver } from "./jobs/types.js";
import type { IngestResult, SourceType, WriteStatus } from "../../utils/types.js";

/** Input shape for raw-text ingestion. */
export interface IngestTextInput { title: string; text: string; source?: string }

/**
 * What a caller may say about the FINDINGS of one ingest run.
 *
 * The coordinator's own `classifyThreats` option, forwarded here through one pass-through seam so a
 * caller can supply findings without this service knowing how they are produced.
 *
 * NO PRODUCTION CALLER HAS TO SUPPLY IT, and what an absent value means differs per authority:
 *
 *   - the ROW authority's wiki lint is produced by the wiki dimension itself, after its own compile
 *     (`dimensions/wiki/store-dimension.ts`), so an absent classifier costs no finding there: the
 *     dimension reports this document's lint either way. What the option still means on that path is
 *     "judge these findings too", and its report is folded WITH the dimension's — which is why this
 *     service no longer installs a default there. A default classifier beside the dimension's own
 *     report would report one document's finding twice;
 *   - the FILE authority runs no dimension at all, so the default stays the only producer there and
 *     {@link threatClassifierOf} keeps installing it.
 *
 * Both values are synchronous and document-scoped on purpose: `classifyThreats` is
 * `(input: DimensionInput) => readonly LintResult[]`, so it can answer about the ONE document being
 * written and nothing else. The whole-corpus lint stays where it is -- it is asynchronous, reads
 * the project root, and would report corpus-wide findings as if this document had earned them.
 */
export interface IngestRunOptions {
  /** Classify this ingest's findings into the verdict the ingest acts on. */
  readonly classifyThreats?: (input: DimensionInput) => readonly LintResult[];
}

/**
 * A Stack a caller ALREADY named, for a surface that resolves none for itself.
 *
 * The MCP tools carry the Stack as their own argument, so they must not reach
 * `resolveStackForCommand` — which is not a fallback that finds one: it reads the Stack
 * an ENVIRONMENT names and REFUSES by name when a database is configured and no Stack is
 * named. No code path creates a Stack implicitly. A Stack exists because its owner
 * created it over HTTP (`POST /stacks`), or because an operator seeded it from an
 * optional declaration at boot.
 * A named id is precedence 1 of `resolveStackAuthority`, which hands it back without
 * a lookup.
 * Callers that pass nothing here (the CLI, the HTTP host, the SDK) read the Stack their
 * own environment names, and are REFUSED — not provisioned — when they name none and a
 * database is configured.
 */
export interface IngestStackArgument { readonly stackId?: string }

/**
 * The dimensions an ingest may write, in the order they are written.
 *
 * A CEILING, not an answer: `resolveDimensions` intersects it with
 * `LLMWIKI_DIMENSIONS`, so an environment that enables only `wiki` still writes
 * only `wiki`. It exists because a `DimensionsPort` must be TOLD which dimensions
 * a caller may receive -- `DimensionsRequest.only` is required, because a
 * resolution that does not state its narrowing has lost the configuration it was
 * supposed to pass -- and because the refusal a port-less api caller receives names
 * the dimensions it asked for.
 */
export const INGEST_DIMENSIONS: readonly DimensionName[] = ["wiki", "kg"];

/**
 * How many rule entries the document-scoped threat classifier dispatches: one, the pass itself.
 *
 * The classifier is ONE call -- `classifyDocumentThreats`, or the caller's own `classifyThreats` --
 * and its entries have no list to count, so unlike a corpus lint this number is not derived from an
 * array. The row-backed path states the same fact at its own site
 * (`dimensions/wiki/store-dimension.ts`): each site answers for the run IT performed, and neither
 * reads the other's number.
 */
const THREAT_CLASSIFIER_RULES_RUN = 1;

/** Format the root-relative source reference recorded in the Markdown journal. */
export function journalSavedPath(savedPath: string, pathApi = path): string {
  return `${SOURCES_DIR}/${pathApi.basename(savedPath)}`;
}

/** Fetch content from the appropriate ingestion module based on source type. */
async function fetchContent(
  source: string,
  sourceType: SourceType,
): Promise<{ title: string; content: string }> {
  switch (sourceType) {
    case "web":
      return ingestWeb(source);
    case "pdf":
      return ingestPdf(source);
    case "docx":
      return ingestDocx(source);
    case "image":
      return ingestImage(source);
    case "transcript":
      return ingestTranscript(source);
    case "file":
      return ingestFile(source);
  }
}

/**
 * Append a root-bound ingest entry to the activity journal (`log.md`).
 * Shared by both ingest paths so they journal identically: under the project
 * `root` (not cwd) with a root-relative `Saved` path, keeping the entry portable
 * regardless of the caller's working directory.
 *
 * @param env - Environment naming the Stack this ingest wrote to; `process.env` when
 *   omitted. The journal is appended as ROWS for whichever Stack the environment
 *   names, so an ingest performed for a NAMED Stack must pass that environment or the
 *   entry lands in the deployment's journal instead of the tenant's.
 */
async function journalIngest(
  root: string,
  title: string,
  source: string,
  savedPath: string,
  charCount: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  await appendLog(root, "ingest", title, {
    details: [
      `Source: ${source}`,
      `Saved: ${journalSavedPath(savedPath)}`,
      `Chars: ${charCount.toLocaleString()}`,
    ],
    env,
  });
}

/** The document one ingest writes: identity, title, its markdown, and its body. */
interface IngestDocumentInput { title: string; source: string; document: string; body: string }

/**
 * What one write produced, as the two paths that can perform it report it.
 *
 * One shape for both modes rather than a union the caller branches on: the file-authority
 * mode simply reports no {@link dimensions}, because it performs no dimension commit at all.
 */
interface WrittenSource {
  /** Path the source landed at: projected by the file mode, reported by a dimension.
   * Absent only on a row-backed run where no dimension reported one, which the caller
   * treats as a defect rather than a result. */
  readonly artifactPath?: string;
  /** Created / updated / unchanged, when the writer reports it. */
  readonly writeStatus?: WriteStatus;
  /**
   * The per-dimension report, when dimensions ran.
   *
   * ABSENT in the file-authority mode, and deliberately: that mode writes `sources/<slug>.md`
   * and no dimension commits anything, so a report would have to invent a reason for each
   * dimension. "No report was recorded" is the honest answer there.
   */
  readonly dimensions?: readonly DimensionOutcome[];
  /**
   * The lint observation this run carried, when a classifier produced one.
   *
   * ABSENT whenever no classifier ran, for the reason it is absent from `IngestOutcome`: "lint did
   * not run" must not look like "lint found nothing". PRESENT on BOTH authorities, because the
   * file-authority branch classifies its document through the same derivation the row-backed fold
   * uses; this is no longer a field only one of them can fill.
   */
  readonly lint?: NonNullable<IngestOutcome["lint"]>;
  /**
   * What the dimensions' POST-COMMIT lint reported, when any ran one.
   *
   * ABSENT in the file-authority mode, for the same reason {@link dimensions} is: that mode runs no
   * dimension, so nothing measured a corpus. Inside a present list, each entry names its own
   * dimension, because every run contributes its own report and merging two would lose one.
   */
  readonly corpusLint?: NonNullable<IngestOutcome["corpusLint"]>;
  /** The dimensions' post-commit semantic assessments, absent when no dimension ran one. */
  readonly contradictions?: NonNullable<IngestOutcome["contradictions"]>;
}

/** What the ingest writes: where the source landed, how, and the per-dimension report. */
interface IngestWriteOutcome extends Pick<IngestOutcome, "lint" | "corpusLint" | "contradictions"> {
  /** Path the source landed at. */
  readonly savedPath: string;
  /** Created / updated / unchanged, never absent: a caller always reported something. */
  readonly writeStatus: NonNullable<IngestResult["writeStatus"]>;
  /** The per-dimension report, absent in the file-authority mode. */
  readonly dimensions?: readonly DimensionOutcome[];
}

/**
 * What {@link ingestSourceWithDimensions} answers: the ingest half plus the two side records.
 *
 * A NAMED shape rather than an inline object type because its three fields have three different
 * absences -- one always present, one absent in the file-authority mode, one absent whenever no
 * classifier ran -- and that does not read inline. It is exported so a caller that stores the value
 * has something to name.
 */
export interface IngestSourceOutcome extends Pick<IngestOutcome, "lint" | "corpusLint" | "contradictions"> {
  /** The half of a run that every caller already reads. */
  readonly result: IngestResult;
  /** The per-dimension report, absent in the file-authority mode. */
  readonly dimensions?: readonly DimensionOutcome[];
}

/**
 * The held write a pending record must carry, or `undefined` when there is none.
 *
 * The `wiki` dimension's prepared write is preferred because it is the one a justify replays (S11);
 * another dimension's is used only when `wiki` prepared nothing, because a block with no artifact
 * at all still has to reach the human as a decision. The handle is a dimension's OPAQUE value, so it
 * is narrowed here — the ONE shape check both this service and the store use — and never trusted.
 *
 * @param artifacts - One held artifact per dimension run that prepared a write.
 * @returns The prepared write, or `undefined` when none of the handles is one.
 */
function heldArtifactOf(artifacts: readonly HeldArtifact[]): StoredWikiWrite | undefined {
  const held = artifacts.find((artifact) => artifact.dimension === "wiki") ?? artifacts[0];
  return held === undefined ? undefined : (asStoredWikiWrite(held.handle) ?? undefined);
}

/**
 * Persist a refused ingest and answer with the token that names it (S1, S4).
 *
 * Called BY the coordinator, which awaits it before it discards the prepared handles and throws: by
 * the time the blocked response exists the record is already durable, so the out-of-band decision
 * the human makes later ("via api or mcp") cannot lose it. Nothing here keeps a handle, a
 * transaction or a connection alive — the record holds plain JSON and the caller closes the pool on
 * its own way out.
 *
 * @param root - Project root; the record lives under `.llmwiki/` inside it.
 * @returns The hook the coordinator awaits, which answers with the token naming the record.
 */
function holdPendingResolution(root: string): HoldForReview {
  return async (hold) => {
    const record = await createPendingResolution({
      root,
      stackId: hold.stackId,
      resolutionKeys: hold.resolutionKeys,
      evidenceFingerprints: hold.evidenceFingerprints,
      findingIds: hold.findings.map((finding) => finding.id),
      remediation: hold.remediation,
      artifact: heldArtifactOf(hold.artifacts),
    });
    return { token: record.token };
  };
}

/**
 * What a justify hands the commit path: the artifact to replay, and where to replay it.
 *
 * The Stack is named rather than derived because a pending record already carries it, and the
 * dimensions must be bound to the SAME Stack the block was held for — a commit into another one
 * would publish a page in a tenant whose reviewer never saw it.
 */
export interface CommitHeldArtifactRequest {
  /** The Stack the block was held for. */
  readonly stackId: string;
  /** The prepared write the record holds, replayed verbatim (S11). */
  readonly artifact: StoredWikiWrite;
  /** Environment the dimensions read; defaults to this process's own. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** The dimensions, injected by a caller that owns them; absent means resolve internally. */
  readonly port?: DimensionsPort<Dimension> | undefined;
}

/** Where a held artifact landed, once it was committed. */
export interface HeldArtifactCommit {
  /** Absolute path of the projected source, `sources/<slug>.md`. */
  readonly artifactPath: string;
  /** Created / updated / unchanged, as the commit and its projection reported it. */
  readonly writeStatus: WriteStatus;
}

/**
 * Raised when a held artifact cannot be committed as the record describes it.
 *
 * Typed rather than a bare `Error`, because a resolution surface must be able to tell "this artifact
 * cannot be published" from a storage fault: the first means the human's decision cannot be carried
 * out as taken, and the second is a transient failure worth retrying.
 */
export class HeldArtifactCommitError extends Error {
  /**
   * @param message - What could not be committed, and why.
   */
  constructor(message: string) {
    super(message);
    this.name = "HeldArtifactCommitError";
  }
}

/**
 * The wiki dimension to commit a held artifact with, resolved the way an ingest resolves it.
 *
 * `only: ["wiki"]` and not the ingest route's ceiling: a held artifact IS the wiki write, and
 * building the other dimensions would ask them to prepare work this commit does not have. The
 * construction is the same `resolveDimensions` call an ingest makes, so the commit runs over one
 * dimension definition and not a second one written here.
 */
function heldWikiDimension(request: {
  readonly root: string;
  readonly stackId: string;
  readonly db: DatabaseHandle;
  readonly env: NodeJS.ProcessEnv;
  readonly port: DimensionsPort<Dimension> | undefined;
}): Dimension {
  const only: readonly DimensionName[] = ["wiki"];
  const dimensions = request.port === undefined
    ? resolveDimensions({ root: request.root, db: request.db, env: request.env, stackId: request.stackId, only })
    : request.port.resolve({ only, env: request.env, root: request.root, db: request.db, stackId: request.stackId });
  const wiki = dimensions.find((dimension) => dimension.name === "wiki");
  if (wiki === undefined) {
    throw new HeldArtifactCommitError(`no wiki dimension is enabled for this run, so ${request.stackId} cannot receive a held artifact`);
  }
  return wiki;
}

/**
 * Commit a held wiki artifact WITHOUT re-running the compile (S2, S11).
 *
 * The whole point of holding the prepared write is that the human approved THAT document. The
 * compile is a language-model call and therefore non-deterministic, so re-running it would publish
 * an artifact the human never saw. This function therefore does exactly three things — resolves the
 * Stack authority, constructs the wiki dimension the ingest path constructs, and commits the held
 * handle followed by its `afterCommit` projection — and nothing else: no model call, no compile, no
 * re-ingest, no lookup of the source to re-derive what it said.
 *
 * `unchanged: false` because a held artifact is always something the human decided to publish; the
 * reported idempotency belongs to `commit` itself, which is idempotent by contract and reuses the
 * record's own `writeStatus`. A REPEAT commit of the same artifact therefore writes the same bytes
 * as an upsert: the source document row is keyed by source identity and reports `unchanged` for
 * identical content, the page row is an `on conflict do update` of the same values, and the
 * projection finds the file already current and reports `unchanged` without rewriting it. No
 * duplicate page, no forked slug, no second file. "Exactly once" is enforced at the record's status
 * by the caller, so this function never needs an idempotency mechanism of its own.
 *
 * @param root - Project root; `sources/` is resolved against it.
 * @param request - The Stack, the artifact, and the environment/dimensions to commit with.
 * @returns Where the artifact landed and its write status.
 * @throws {HeldArtifactCommitError} when there is no wiki dimension or no projected path.
 */
export async function commitHeldWikiArtifact(
  root: string,
  request: CommitHeldArtifactRequest,
): Promise<HeldArtifactCommit> {
  // @cite-anchor: commit-held-wiki-artifact
  const env = request.env ?? process.env;
  const dimensionsDb = createDimensionsDatabase(env);
  try {
    const authority = await resolveStackAuthority({ stackId: request.stackId, env, db: dimensionsDb.db });
    const stackId = requireStackId(authority, "committing a held wiki artifact");
    const dimension = heldWikiDimension({ root, stackId, db: dimensionsDb.db, env, port: request.port });
    const committed = await dimension.commit({ unchanged: false, handle: request.artifact });
    const effect = await committed.afterCommit?.({ tx: undefined });
    if (effect?.artifactPath === undefined) {
      throw new HeldArtifactCommitError(`the wiki dimension committed ${request.artifact.slug} without projecting a source path`);
    }
    return {
      artifactPath: effect.artifactPath,
      writeStatus: effect.writeStatus ?? committed.writeStatus ?? request.artifact.writeStatus,
    };
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * Discard every pending record past its TTL, once per ingest attempt (S12).
 *
 * Run on the way IN, before the lock and before any dimension is built, for two reasons that both
 * have to hold: a record is swept even when the attempt is about to be refused (nothing else would
 * ever run it), and a sweep that fails or is slow cannot touch the transaction that follows — it
 * neither holds the lock nor leaves a half state an ingest could inherit. The failure is swallowed
 * deliberately: this is housekeeping, and a leftover record costs one future sweep, while a
 * propagating error would turn a perfectly good ingest into a failed one.
 *
 * @param root - Project root the pending records live under.
 */
async function sweepExpiredResolutions(root: string): Promise<void> {
  // @cite-anchor: sweep-expired-resolutions
  try {
    await expirePendingResolutions(root);
  } catch {
    // Intentionally swallowed; see the doc comment.
  }
}

/**
 * Write one source into `sources/`, for the named mode where this wiki has no database.
 *
 * S2 of `odd/tasks/single-stack-authority.md`: "a wiki with no database at all is a
 * legitimate mode". This is the whole of what an ingest still does in it, stated
 * rather than implied: the raw markdown lands at `sources/<slug>.md` and NOTHING else
 * is written. No `wiki.*` row, no page file under `wiki/`, no `.llmwiki/state.json` --
 * pages and compile state belong to `compile`, which reads this directory back from
 * disk, and that is what makes such a wiki file-backed rather than degraded.
 *
 * The file it writes is the SAME one the row-backed path projects after its commit,
 * through the same function: `projectSourceMarkdown` owns the slug-to-filename
 * resolution, the stable collision suffix, the path confinement and the
 * self-compensation after a failed write. Calling `saveSource` here would be a second
 * answer to "where does a source live".
 *
 * @param root - Project root; `sources/` is resolved against it.
 * @param input - Title, full markdown, and source identity.
 * @returns Where the source landed and whether it changed.
 */
async function ingestAsFiles(
  root: string,
  input: IngestDocumentInput,
): Promise<WrittenSource> {
  // @cite-anchor: ingest-as-files
  const projected = await projectSourceMarkdown(root, input);
  return { artifactPath: projected.artifactPath, writeStatus: projected.writeStatus };
}

/**
 * Write one source into `sources/` on the no-Stack authority, and REPORT what its document earned.
 *
 * This is {@link ingestAsFiles} plus the classification the file-authority branch performs, kept
 * together so the order is not a matter of reading two call sites: the document is classified
 * FIRST, then written. A classifier that throws therefore fails the ingest with its own error and
 * no source has been written when it does, which is what the row-backed path's pre-transaction
 * classifier does as well.
 *
 * The observation reaches the caller through {@link writeToDimensions}'s final assembly, exactly as
 * the row-backed path's does, so one document is reported the same way whichever authority wrote it.
 * The CLASSIFICATION also records ITSELF here: the observation carries the one ledger row this run
 * wrote, because this route runs no dimension and nothing else would ever report it -- an empty
 * `lintRuns` would state that lint did not run, which is the one thing this route proves false.
 *
 * @param root - Project root; `sources/` is resolved against it.
 * @param input - Title, full markdown, and source identity.
 * @param runOptions - What the caller says about this run's findings, classified through this
 *   authority's own selection ({@link threatClassifierOf}): with no dimension to compile, the file
 *   authority is the one place where an absent classifier still has to mean "run the default".
 * @returns Where the source landed, whether it changed, and the lint observation it earned.
 */
async function writeAsFiles(
  root: string,
  input: IngestDocumentInput,
  runOptions: IngestRunOptions,
): Promise<WrittenSource> {
  // The `?? []` is the row path's OWN tolerance, mirrored rather than invented: `classifyFindingsOf`
  // answers `[]` for a classifier that answered nothing, and a caller whose `classifyThreats` returns
  // `undefined` must not get a TypeError on one authority and a clean pass on the other.
  //
  // THE CLOCK IS READ HERE, around the call itself, because this is the only frame that knows when
  // THIS document's classifier ran. The exit read happens inside `lintRunOf` and nowhere else, so the
  // two instants and `durationMs` are one measurement.
  const classifierStartedAt = Date.now();
  const findings = threatClassifierOf(runOptions)(input) ?? [];
  // THE RUN RECORDS ITSELF, at the site that invoked it. Without this row the record would carry
  // `lintRuns: []`, and an EMPTY array states "lint did not run" (`jobs/types.ts`) -- false on this
  // route, which has just classified the document. The row shape is the row-backed classifier's own
  // (`dimensions/wiki/store-dimension.ts`), stated again here rather than inferred downstream: this
  // route runs no dimension, so nothing else would ever report this run.
  const site = { dimension: CLASSIFIER_DIMENSION, scope: "threat-classifier", rulesRun: THREAT_CLASSIFIER_RULES_RUN } as const;
  const lint = classifierLintObservation(findings, [lintRunOf(site, classifierStartedAt, { outcome: "completed", findings: findings.length })]);
  return { ...(await ingestAsFiles(root, input)), lint };
}

/**
 * Write one document to every enabled dimension, atomically.
 *
 * The coordinator owns ordering and compensation; this helper only adapts the
 * caller's shape (title, document, body) to the dimension port and unwraps what
 * the caller needs back. Dimensions come from `LLMWIKI_DIMENSIONS`; unset means
 * wiki only, so this is behaviour-preserving for projects that never asked for a
 * graph.
 *
 * ## The Stack is decided ONCE, by the authority, and the mode is its answer
 *
 * `resolveStackAuthority` owns the precedence: the caller's id wins; otherwise a
 * configured database leaves the run to the Stack its environment NAMES, read through
 * `resolveStackForCommand`, which creates nothing; otherwise -- no database configured at
 * all -- the NAMED `file` mode. A configured database that names no Stack is a loud,
 * named refusal, never a provisioned row and never a file fallback: no code path creates
 * a Stack implicitly, and a Stack exists only because its owner created it over HTTP or
 * an operator seeded it from an explicit declaration.
 *
 * That is why nothing here reads `AKS_STACK_ID` or asks whether a DSN exists: an empty
 * id used to decide the mode by itself, and the two situations it conflated -- "this
 * wiki has no database", a supported wiki, and "a configured database answered no
 * Stack", an outage -- became one file-backed success. Only the second may fail, and
 * only the authority can tell them apart.
 *
 * The same id reaches the coordinator and the dimensions, so the two can never
 * disagree -- the job rows and the document CONTENT must land in one Stack. A second
 * resolution was a second answer: the job landed in the requested Stack while the
 * document went to the host's bound one, so a caller was told "unchanged, nothing to
 * do" about a Stack that did not contain the file at all.
 *
 * A caller that already knows the Stack (the MCP tool, whose argument is required)
 * supplies it as precedence 1: there is nothing to fall back to there, and a call that
 * named none is refused by name rather than handed a Stack nobody named. No code path
 * creates a Stack implicitly.
 *
 * @param root - Project root.
 * @param input - Source identity, title, frontmatter document, and body.
 * @param observer - Optional job observer.
 * @param env - Environment the dimensions write with; defaults to `process.env`.
 * @param explicitStackId - A Stack the CALLER named -- precedence 1 of the authority,
 *   so a caller that knows its Stack costs no lookup and creates nothing.
 * @param port - The dimensions, injected by the caller that owns them.
 *   OPTIONAL, and its omission is VALID: absent means "resolve the dimensions
 *   internally, exactly as this function always has", never "throw" and never
 *   "write to nothing". The loud refusal belongs to the API-owned entry points,
 *   which require a port and raise `MissingDimensionsPortError` when they were not
 *   given one; a shared function that threw on omission would break every caller
 *   that legitimately has no port (the SDK facade, the published surface).
 * @param runOptions - What the CALLER says about this run's findings, forwarded to the
 *   coordinator unchanged; see {@link IngestRunOptions}.
 * @returns The written path, its write status, and the per-dimension report when the
 *   row-backed path ran. The report is built HERE because this is the only place that knows
 *   both what the route composes ({@link INGEST_DIMENSIONS}) and which dimensions the
 *   resolution actually enabled.
 * @throws {LockBusyError} When another mutation holds the project lock.
 * @throws {StackAuthorityError} When a database is configured and no Stack resolves;
 *   never a file-backed result in that case.
 */
async function writeToDimensions(
  root: string,
  input: IngestDocumentInput,
  observer?: IngestJobObserver,
  env: NodeJS.ProcessEnv = process.env,
  explicitStackId?: string,
  port?: DimensionsPort<Dimension>,
  runOptions: IngestRunOptions = {},
): Promise<IngestWriteOutcome> {
  // @cite-anchor: write-to-dimensions
  // S12: housekeeping FIRST, and once per attempt. It runs before the lock, so a sweep that is
  // slow cannot extend the lock's hold, and before any dimension exists, so a sweep that fails
  // cannot reach a transaction that is already open; its own failure is swallowed there.
  await sweepExpiredResolutions(root);
  // Built for this operation and released right after, because an unclosed pool keeps
  // the event loop alive. Building it in the named file mode is harmless and measured,
  // not assumed: the pool is LAZY, so a run that never queries opens no socket. The mode
  // is not decided here -- the authority below decides it -- and the handle is passed
  // along for the row-backed work that follows: resolution provisions nothing and never
  // reads it.
  const dimensionsDb = createDimensionsDatabase(env);
  observer?.ingest.stage("preparing");
  // The request's OWN environment is handed to the lock, because it is what names the
  // Stack: `buildIngestEnv(stackId)` computed it upstream and every seam below reads it
  // (`resolveStackAuthority`, the dimensions, the journal). Without it the lock read
  // `process.env`, so an ingest for a named Stack took the PATH-keyed file lock while the
  // compile half of the same request took the Stack-keyed advisory lock -- two locks for
  // one operation, and two Stacks colliding on one path key. It is the same value, in the
  // same position, that the rest of this transaction already uses; no second resolution.
  const locked = await tryWithOrdinaryMutationLock(root, async () => {
    try {
      const authority = await resolveStackAuthority({ stackId: explicitStackId, env, db: dimensionsDb.db });
      // NO DATABASE CONFIGURED AT ALL: the source lands on disk and no row-shaped
      // dimension runs. `ingestDimensions` is keyed by a Stack, so it is not reached.
      //
      // THIS ROUTE CLASSIFIES ITS DOCUMENT. The no-Stack authority used to return before any
      // classification existed, so an ingest that wrote a file bypassed the linter entirely; it now
      // classifies through {@link threatClassifierOf} and judges the report through the coordinator's
      // OWN derivation, so one document produces one observation whichever authority wrote it. The
      // classifier default is still installed HERE and not on the row path, because this route has
      // no dimension to produce the lint after its compile. Reported and never blocking: a
      // classifier's findings are wiki-origin, so this route still cannot refuse a run.
      if (authority.kind === "file") return await writeAsFiles(root, input, runOptions);
      observer?.ingest.stage("committing");
      return await ingestIntoStack(dimensionsDb, authority.stackId, { root, input, env, observer, port, runOptions });
    } finally {
      await dimensionsDb.close();
    }
  }, { env });
  if (locked.busy) {
    // The project's existing lock error: callers already branch on it.
    throw new LockBusyError(0);
  }
  const outcome = locked.value;
  if (outcome.artifactPath === undefined) {
    throw new Error(`no file-backed dimension reported a write path for ${input.source}`);
  }
  observer?.ingest.stage("projecting");
  return {
    savedPath: outcome.artifactPath,
    writeStatus: outcome.writeStatus ?? "created",
    ...(outcome.dimensions === undefined ? {} : { dimensions: outcome.dimensions }),
    ...(outcome.lint === undefined ? {} : { lint: outcome.lint }),
    ...(outcome.corpusLint === undefined ? {} : { corpusLint: outcome.corpusLint }),
    ...(outcome.contradictions === undefined ? {} : { contradictions: outcome.contradictions }),
  };
}

/**
 * What this service says to the coordinator about one run, in one place.
 *
 * The two hooks are supplied ALWAYS and neither is a producer: the hold owns the durability of a
 * refusal (S1, S4) and the suppressor owns the memory of a decision (S5), and both belong to this
 * layer because it is the one that owns the stores. The coordinator only awaits them.
 *
 * The CLASSIFIER is the third value, and it is forwarded, never defaulted: see
 * {@link IngestRunOptions} and the call below for why the default moved to the ONE authority that
 * has no dimension to produce the lint itself.
 *
 * @param root - Project root the pending records and acceptances live under.
 * @param observer - The job observer, when a job is driving this run.
 * @param runOptions - What the caller says about this run's findings.
 * @returns The options `ingestDimensions` is called with.
 */
function coordinatorOptions(
  root: string,
  observer: IngestJobObserver | undefined,
  runOptions: IngestRunOptions,
  env: NodeJS.ProcessEnv,
): IngestDimensionsOptions {
  // @cite-anchor: coordinator-options
  return {
    attempts: observer?.attempts,
    // EACH DIMENSION'S OWN COMPILE, forwarded from the bundle the job runner already supplies: this
    // layer owns no step of its own, so it forwards the observer and nothing else. Absent on every
    // caller that renders nothing, which is the CLI, the MCP server and the sync route.
    ...(observer === undefined ? {} : { dimensionCompile: observer.dimensionCompile }),
    holdForReview: holdPendingResolution(root),
    // THE corpus lint, composed HERE because this layer is the one that owns the run's root and
    // environment, and INJECTED because the wiki dimension must not import the linter (it would close
    // an import cycle through `activation.ts`). The dimension decides when to call it: from its
    // `afterCommit`, which is after the transaction has committed.
    postCommitLint: lintCorpusAfterCommit,
    // S5: the other half of the same ownership. This layer owns the acceptance store, so it is the
    // one that can answer "was this contradiction already justified"; the coordinator stamps the
    // report and runs the verdict on what comes back, so an accepted finding stops refusing an
    // ingest of a different source while a stale one still does.
    suppressResolved: suppressAccepted(root),
    // NO DEFAULT HERE, and that is the point: the wiki dimension reports this document's own lint
    // from its `commit`, so a default classifier installed BESIDE it would make two producers for
    // one document and report every finding twice. An absent value leaves the coordinator's
    // `undefined`, which is the honest answer on this path -- the dimension is the producer, and the
    // lint observation stays present because a `wiki` dimension ran (`dimensions/coordinator.ts`).
    //
    // A classifier the CALLER supplies still travels, unchanged and unfolded, and is the seam the
    // fixtures that pin a threat depend on.
    ...(runOptions.classifyThreats === undefined
      ? {}
      : { classifyThreats: runOptions.classifyThreats }),
  };
}

/**
 * THE classifier the FILE authority classifies with — its default, spelled once.
 *
 * A caller's `classifyThreats` wins, and otherwise the document-scoped wiki rule runs. The row
 * authority does NOT come through here any more: its wiki dimension produces the lint from its own
 * `commit`, and calling this on that path would give one document two producers. Signatures agree by
 * construction rather than by a second `?? classifyDocumentThreats` in {@link writeAsFiles}.
 *
 * @param runOptions - What the caller says about this run's findings.
 * @returns The classifier this authority uses, over one `DimensionInput`.
 */
function threatClassifierOf(runOptions: IngestRunOptions): (input: DimensionInput) => readonly LintResult[] {
  return runOptions.classifyThreats ?? classifyDocumentThreats;
}

/**
 * Write one document to the dimensions of ONE Stack, through the coordinator.
 *
 * ABSENT PORT MEANS RESOLVE INTERNALLY -- not "throw", not "write to nothing". The two
 * branches are deliberately the SAME resolution: the port forwards exactly the root,
 * handle, environment and Stack this run already holds, so an injected port cannot
 * answer a different question than the internal one. The refusal for a missing port
 * lives at the API-owned entry points that require one; here, omission is valid by
 * design, because the SDK facade and the published surface legitimately have none.
 *
 * A separate function because `writeToDimensions` branches on the authority's kind
 * first: keeping the coordinator call in that body would put the row-backed write and
 * the file-mode write in one scope, which is how a mode ends up decided twice.
 *
 * @param dimensionsDb - The handle the caller opened, and closes.
 * @param stackId - The Stack the authority resolved.
 * @param request - Project root, source input, the one environment this run reads, the
 *   job observer, the caller's dimensions port when it supplied one, and what the caller
 *   says about this run's findings.
 * @returns What the coordinator wrote, plus the report built from the per-run state it
 *   recorded and the `enabled` list this run actually resolved.
 */
async function ingestIntoStack(
  dimensionsDb: DimensionsDatabase,
  stackId: string,
  request: {
    readonly root: string;
    readonly input: IngestDocumentInput;
    readonly env: NodeJS.ProcessEnv;
    readonly observer: IngestJobObserver | undefined;
    readonly port: DimensionsPort<Dimension> | undefined;
    readonly runOptions: IngestRunOptions;
  },
): Promise<WrittenSource> {
  const { root, input, env, observer, port, runOptions } = request;
  // The resolved list is held in a variable because it answers TWO questions that must not
  // be answered twice: which dimensions to write, and which of them this run ENABLED.
  // Re-deriving the second from the environment at report time would be a second reading of
  // the switch, free to disagree with the one that decided the run.
  //
  // `env` reaches the resolution because it carries the dimension switch, the Stack name and
  // the connection string; `stackId` settles the one question this run answered.
  const resolved = port === undefined
    ? resolveDimensions({ root, db: dimensionsDb.db, env, stackId })
    : port.resolve({ only: INGEST_DIMENSIONS, env, root, db: dimensionsDb.db, stackId });
  const outcome: IngestOutcome = await ingestDimensions(
    dimensionsDb.db,
    stackId,
    input,
    resolved,
    coordinatorOptions(root, observer, runOptions, env),
  );
  return {
    ...(outcome.artifactPath === undefined ? {} : { artifactPath: outcome.artifactPath }),
    ...(outcome.writeStatus === undefined ? {} : { writeStatus: outcome.writeStatus }),
    ...(outcome.lint === undefined ? {} : { lint: outcome.lint }),
    ...(outcome.corpusLint === undefined ? {} : { corpusLint: outcome.corpusLint }),
    ...(outcome.contradictions === undefined ? {} : { contradictions: outcome.contradictions }),
    dimensions: describeDimensionOutcomes({
      // The CEILING this service composes, never widened: calling a dimension the route
      // cannot run anything but `not-in-route` would be a different, false claim.
      route: INGEST_DIMENSIONS,
      enabled: resolved.map((dimension) => dimension.name),
      runs: outcome.dimensionRuns,
    }),
  };
}

/**
 * The result every ingest entry returns, built in one place.
 *
 * Both entry points build the same shape, so it is built once: the halves type carries no
 * per-dimension information (see the split above), which means the only thing that may
 * differ between two callers is WHICH halves fields they have, never how they are filled.
 *
 * @param savedPath - Where the source landed; its basename is the reported filename.
 * @param extracted - The extracted content and whether it was truncated.
 * @param identity - The source URI and the source type that was detected for it.
 * @param writeStatus - Created / updated / unchanged, as the writer reported it.
 * @returns The half of a run that every caller already reads.
 */
function ingestResultOf(
  savedPath: string,
  extracted: { readonly content: string; readonly truncated: boolean },
  identity: { readonly source: string; readonly sourceType: SourceType },
  writeStatus: NonNullable<IngestResult["writeStatus"]>,
): IngestResult {
  return {
    filename: path.basename(savedPath),
    charCount: extracted.content.length,
    truncated: extracted.truncated,
    source: identity.source,
    sourceType: identity.sourceType,
    writeStatus,
  };
}

/**
 * Ingest a source (URL, file, PDF, DOCX, image, or transcript) into `sources/`.
 *
 * ## Why there are two exports over one body
 *
 * {@link ingestSourceWithDimensions} is the whole operation and also returns the
 * per-dimension report; {@link ingestSource} is the thin delegation that returns only the
 * result. The split exists because the report must NOT be folded into `IngestResult`: that
 * type is the ingest HALF of a run, and modelling the dimensions on it is the conflation
 * that made the reported gap invisible. So the halves type stays exactly as it was, and a
 * caller that wants the report asks for it by name.
 *
 * @param root - Project root.
 * @param source - A URL (http/https), YouTube URL, local file, PDF, DOCX, or image path.
 * @param observer - Optional job observer.
 * @param env - Environment the dimensions write with; defaults to `process.env`.
 * @param stack - A Stack the caller named. Absent for every existing caller, which
 *   leaves the run to the Stack its own environment NAMES -- and refuses, naming what
 *   is missing, when it names none and a database is configured.
 * @param port - The dimensions, injected by the caller that owns them. Omitted means
 *   "resolve internally", exactly as before; see {@link writeToDimensions}.
 * @param runOptions - What this run's caller says about its findings; forwarded unchanged and
 *   absent for every caller that has nothing to say, in which case the row authority's wiki
 *   dimension reports the document's lint and the file authority falls back to its own default.
 * @returns The saved filename, character count and write status, plus the report when
 *   dimensions ran. `dimensions` is absent in the file-authority mode, which performs no
 *   dimension commit and therefore reports nothing rather than inventing a reason. `lint` is the
 *   run's lint observation, absent only when no classifier ran AND no dimension reported one.
 * @throws {LockBusyError} When another mutation holds the project lock.
 */
export async function ingestSourceWithDimensions(
  root: string,
  source: string,
  observer?: IngestJobObserver,
  env: NodeJS.ProcessEnv = process.env,
  stack: IngestStackArgument = {},
  port?: DimensionsPort<Dimension>,
  runOptions: IngestRunOptions = {},
): Promise<IngestSourceOutcome> {
  observer?.ingest.stage("detecting");
  const sourceType = await detectSourceType(source);
  output.status("*", output.info(`Ingesting [${sourceType}]: ${source}`));
  verbose(`source type: ${sourceType}`);

  observer?.ingest.stage("fetching");
  const { title, content } = await fetchContent(source, sourceType);
  verbose(`fetched: ${content.length} chars`);

  observer?.ingest.stage("extracting");
  const result = enforceCharLimit(content);
  enforceMinContent(result.content);
  const document = buildDocument(title, source, result, sourceType);
  const { savedPath, writeStatus, dimensions, lint, corpusLint, contradictions } = await writeToDimensions(root, {
    title,
    source,
    document,
    body: result.content,
  }, observer, env, stack.stackId, port, runOptions);
  verbose(`saved: ${savedPath} (${result.content.length} chars extracted)`);

  // Journal only real writes — a no-op re-ingest must not append a log line.
  if (writeStatus !== "unchanged") {
    observer?.ingest.stage("journaling");
    // The SAME environment the dimensions wrote with, so the entry names the tenant
    // whose pages were just written rather than the deployment this process runs in.
    await journalIngest(root, title, source, savedPath, result.content.length, env);
  }

  return {
    result: ingestResultOf(savedPath, result, { source, sourceType }, writeStatus),
    ...(dimensions === undefined ? {} : { dimensions }),
    ...(lint === undefined ? {} : { lint }),
    ...(corpusLint === undefined ? {} : { corpusLint }),
    ...(contradictions === undefined ? {} : { contradictions }),
  };
}

/**
 * Ingest a source (URL, file, PDF, DOCX, image, or transcript) into `sources/`.
 *
 * The operation every existing caller reaches; {@link ingestSourceWithDimensions} is the
 * same body plus the per-dimension report. Kept as a delegation rather than a second
 * implementation so the five callers that need only the result cannot drift from the one
 * that needs the report.
 *
 * @param root - Project root.
 * @param source - A URL (http/https), YouTube URL, local file, PDF, DOCX, or image path.
 * @param observer - Optional job observer.
 * @param env - Environment the dimensions write with; defaults to `process.env`.
 * @param stack - A Stack the caller named. Absent for every existing caller, which
 *   leaves the run to the Stack its own environment NAMES -- and refuses, naming what
 *   is missing, when it names none and a database is configured.
 * @param port - The dimensions, injected by the caller that owns them. Omitted means
 *   "resolve internally", exactly as before; see {@link writeToDimensions}.
 * @returns Saved filename, character count, truncation flag, source URI, and source type.
 * @throws {LockBusyError} When another mutation holds the project lock.
 */
export async function ingestSource(
  root: string,
  source: string,
  observer?: IngestJobObserver,
  env: NodeJS.ProcessEnv = process.env,
  stack: IngestStackArgument = {},
  port?: DimensionsPort<Dimension>,
): Promise<IngestResult> {
  const { result } = await ingestSourceWithDimensions(root, source, observer, env, stack, port);
  return result;
}

/**
 * Ingest raw text directly into the wiki sources directory.
 *
 * When `source` is omitted a deterministic synthetic identity
 * `manual:<sha256(title,text)>` is derived so that identical content is
 * idempotent and differing content coexists (mirrors saveSource collision rules).
 * The hash is fed a length-prefixed title so the title/text boundary is
 * unambiguous — a raw separator (newline) or bare concatenation would let a
 * boundary-shifted pair collide (e.g. title="a",text="b" vs title="ab",text="").
 *
 * @param root - Absolute path to the wiki root directory.
 * @param input - Title, raw text body, and optional explicit source identity.
 * @param env - Environment naming the Stack this ingest writes to; `process.env` when
 *   omitted. A caller that resolved the request environment must pass it, or the
 *   document and its journal entry land in the AMBIENT Stack instead of the one the
 *   request named.
 * @param port - The dimensions, injected by the caller that owns them: the parameter
 *   `ingestSource` already takes, in the position `ingestSource` takes it. Omitted
 *   means "resolve internally", exactly as before.
 * @returns Structured ingest result with filename, char count, and source URI.
 * @throws {LockBusyError} When another mutation holds the project lock.
 */
export async function ingestTextSource(
  root: string,
  input: IngestTextInput,
  env: NodeJS.ProcessEnv = process.env,
  port?: DimensionsPort<Dimension>,
): Promise<IngestResult> {
  const digest = createHash("sha256")
    .update(`${input.title.length}\n`)
    .update(input.title)
    .update(input.text)
    .digest("hex");
  const source = input.source ?? `manual:${digest}`;
  const result = enforceCharLimit(input.text);
  enforceMinContent(result.content);
  const document = buildDocument(input.title, source, result, "file");
  // `env` keeps the position it has in `ingestSource`, and is forwarded rather than
  // dropped: omitting it here made this path resolve the tenant from the ambient
  // environment, so a request for one Stack wrote into the deployment's.
  //
  // `port` rides in the SAME trailing position `ingestSource` uses. It is the injected
  // resolution seam: a port this function accepted but did not forward would revert to
  // the ambient read, which makes the published option a decorative consumer.
  const { savedPath, writeStatus } = await writeToDimensions(root, {
    title: input.title,
    source,
    document,
    body: result.content,
  }, undefined, env, undefined, port);

  // Journal only real writes — a no-op re-ingest must not append a log line.
  if (writeStatus !== "unchanged") {
    await journalIngest(root, input.title, source, savedPath, result.content.length, env);
  }

  return ingestResultOf(savedPath, result, { source, sourceType: "file" }, writeStatus);
}
