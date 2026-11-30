/**
 * @file src/dimensions/wiki/store-dimension.ts
 * @description The wiki dimension writing to Postgres instead of the filesystem
 * (W3.2), keeping every protection `saveSource` already carries.
 *
 * ## Why this exists beside `index.ts` rather than replacing it
 *
 * W3.4 requires the file-backed implementation to stay selectable, so the two are
 * siblings behind the same `Dimension` contract and the caller picks. `index.ts`
 * keeps the journal-based rollback that makes a filesystem write revertible; this
 * one does not need a journal at all, because a transaction IS the rollback.
 *
 * ## The protections this must not lose
 *
 * `saveSource` (`utils/source-writer.ts:158`) is not a file write — it is three
 * rules that took bugs to learn:
 *
 *   1. **The empty-slug guard.** A title of pure punctuation slugifies to `""`, and
 *      without the guard the file lands at `sources/.md`. Here the same guard
 *      applies before anything touches the database, because a `"".` slug would
 *      become a page no reader ever lists.
 *   2. **Basename-collision suffixing.** Two different sources with the same title
 *      must not overwrite each other. On the filesystem that is a `-1`, `-2`
 *      filename suffix; here it is the same suffix on the slug.
 *   3. **Source identity as the key, not the slug.** Re-ingesting the same source
 *      under a changed title updates the existing page instead of forking a new
 *      one. The filesystem version scans frontmatter for the identity; here the
 *      identity is stored in the row, so the lookup is a query instead of a scan.
 *
 * Rule 3 is why `source_identity` is a column rather than being folded into the
 * slug: with it, "does this source already have a page?" is one indexed lookup
 * instead of reading every page and parsing its frontmatter.
 *
 * ## The source markdown is a PROJECTION, run after the commit
 *
 * The rows go to Postgres; the raw markdown still goes to `sources/`. That looks
 * like the migration failing halfway, and for now it is exactly that --
 * deliberately. `compile` is not migrated (it discovers work by hashing
 * `sources/`, `compiler/hasher.ts:34-43`), and the ingest caller refuses an outcome
 * without an `artifactPath` (`services/ingest/service.ts:120`), so a dimension that
 * wrote only a row would break both.
 *
 * What changed with atomic ingest is WHERE that write happens. It cannot join the
 * transaction -- no ordering makes a `writeFile` participate in a COMMIT -- so it
 * runs in `afterCommit`, owned by `source-projection.ts`, and compensates itself if
 * it fails. The consequence worth naming: when the transaction fails, the file was
 * never touched, so cleaning up a failed ingest costs nothing instead of deleting
 * content a previous ingest produced.
 *
 * ## Why prepare/commit is still two steps even though a transaction is atomic
 *
 * The coordinator's contract is prepare-then-commit across EVERY dimension, and
 * dimensions commit in a fixed order inside ONE shared transaction: `commit`
 * receives the coordinator's handle as `scope.tx` and joins it
 * (`src/dimensions/coordinator.ts:285-306`), so this dimension and the KG one
 * commit or roll back as a unit.
 *
 * `prepare` stays OUTSIDE that transaction, and the reason is the provider calls,
 * not commit ordering: it runs extraction and embeddings, measured in seconds, and
 * holding a transaction open across them would pin a pooled connection — the rule
 * `src/dimensions/types.ts:66-69` states for every implementation. So `prepare` only
 * computes what would be written and `commit` performs it on the shared handle. A
 * prepared-but-uncommitted page has nothing to undo, which is why `discard` here is
 * a no-op, exactly as in the KG dimension.
 */

import { sql } from "drizzle-orm";

import { slugify } from "../../utils/markdown.js";
import { classifyDocumentThreats } from "../../services/ingest/classify-document.js";
import { saveSourceDocument } from "./source-documents-store.js";
import { projectSourceMarkdown } from "./source-projection.js";
import { rejectionDetail } from "./not-measured-detail.js";
import { lintRunOf } from "../../services/ingest/jobs/types.js";
import type { WriteStatus } from "../../utils/types.js";
import type {
  AfterCommitHooks,
  AfterCommitLintOutcome,
  CommittedWrite,
  CommitScope,
  Dimension,
  DimensionInput,
  PreparedWrite,
} from "../types.js";
import { wikiIdempotencyKey } from "./idempotency.js";
import { withTenant } from "./page-store.js";
import type { DatabaseHandle } from "@repo/foundation";

/** Directory compiled concept pages live in. */
const CONCEPTS_DIRECTORY = "concepts";

/**
 * How many rule entries the document-scoped threat classifier dispatches: one, the pass itself.
 *
 * A constant rather than a literal at the call, so the ledger row and the comment that explains it
 * cannot drift apart. Unlike a corpus lint this count is not derived from an array, because the
 * classifier is ONE call (`classifyDocumentThreats`) and its entries have no list to count.
 */
const THREAT_CLASSIFIER_RULES_RUN = 1;

/**
 * The post-commit report this dimension can make, from the capability the caller composed.
 *
 * `lintCorpus` is INJECTED (see {@link AfterCommitHooks}) because importing the linter here would
 * close an import cycle through `activation.ts`. Its ABSENCE is not silently tolerated: a route that
 * composed no corpus lint still measures nothing, so the page says so instead of omitting the
 * report, which a client would read as a completed lint that found nothing.
 *
 * ## Why the runner's own contract is not TRUSTED here
 *
 * `CorpusLintRunner` documents that it must not reject, and the shipped runner keeps that promise by
 * turning a throw and an exhausted budget into data. This seam does not DEPEND on it: the runner is
 * pluggable, so a second composer's runner may reject anyway, and an unhandled rejection here would
 * escape `afterCommit`, travel through `runProjections` -- which deliberately has no `try`, because a
 * projection failure is not an ingest failure -- and fail an ingest whose rows are already committed.
 * That is the one outcome the whole seam exists to prevent, so the await is guarded: a rejection is
 * caught and reported EXACTLY as the shipped runner reports a throw, `lint-failed` with the same
 * bounded `detail` ({@link rejectionDetail}), never swallowed silently and never in a second format.
 * A runner that rejects with NOTHING is the case that makes sharing this path load-bearing: an
 * undefined rejection has no message to bound, and spelling it `String(undefined)` would put the
 * word "undefined" on the wire, which is the one thing a reader must not be shown instead of a
 * reason.
 *
 * @param options - The dimension's root and environment.
 * @param hooks - What the caller composed for the post-commit phase.
 * @returns The report the page carries.
 */
async function postCommitCorpusLint(
  options: WikiStoreDimensionOptions,
  hooks: AfterCommitHooks | undefined,
): Promise<AfterCommitLintOutcome> {
  const runner = hooks?.lintCorpus;
  if (runner === undefined) {
    return {
      dimension: "wiki",
      notMeasured: { reason: "lint-failed", detail: "no corpus lint runner was composed for this run" },
    };
  }
  try {
    return await runner(options.root, options.env ?? process.env);
  } catch (error) {
    // A runner that VOIDS its own "must not reject" contract is still a runner this boundary has to
    // survive, because the guarantee belongs to the composition, not to the caller's good behaviour.
    return { dimension: "wiki", notMeasured: { reason: "lint-failed", detail: rejectionDetail(error) } };
  }
}

/**
 * What `prepare` worked out; carried to `commit` as the opaque handle.
 *
 * Exported because a blocked ingest HOLDS this value on disk (`services/resolution`): the
 * prepared write is plain JSON (`{ input, slug, writeStatus }`), so it can be persisted and
 * committed later by a decision that arrives out of band. This interface stays the single truth
 * for that shape — a second declaration would let the held copy drift from the one `commit`
 * actually reads.
 */
export interface StoredWikiWrite {
  readonly input: DimensionInput;
  readonly slug: string;
  readonly writeStatus: WriteStatus;
}

/** What a stack's existing page for one source identity looks like. */
interface ExistingPage {
  readonly slug: string;
  readonly body: string;
}

/**
 * The title the last INGEST wrote for this source, from the ingest's own table.
 *
 * `wiki.pages.title` cannot answer this: `compile` writes those rows too, so the
 * title there may be compile's rather than the source's. `wiki.source_documents`
 * is written only by `saveSourceDocument`, which only ingest calls.
 *
 * @param db - The database handle.
 * @param stackId - The tenant.
 * @param source - Source identity.
 * @returns The stored title, or `undefined` when this source has no document row.
 */
async function findIngestedTitle(
  db: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<string | undefined> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<{ title: string }>(sql`
      select title from wiki.source_documents
      where stack_id = ${stackId} and source_identity = ${source}
    `);
    return rows[0]?.title;
  });
}

/**
 * The slug the empty-slug guard demands.
 *
 * Same rule and same message as `saveSource`: a title of pure punctuation has no
 * derivable filename, and silently storing it under `""` would create a page that
 * exists in the table and appears in no listing.
 *
 * @param title - Source title.
 * @returns The slug.
 * @throws When the title yields no usable slug.
 */
function requireSlug(title: string): string {
  const slug = slugify(title);
  if (!slug) {
    throw new Error(
      `Could not derive a filename from title "${title}". ` +
        `The title contains no letter or number characters. ` +
        `Rename the source file to one with at least one letter or digit.`,
    );
  }
  return slug;
}

/**
 * The page already stored for this source identity, if any.
 *
 * Scoped by `stack_id` explicitly as well as by the bound GUC, for the reason
 * `page-store.ts` documents: RLS is inert under a bypassing role, so the explicit
 * predicate is the guarantee.
 *
 * @param db - The database handle.
 * @param stackId - The tenant.
 * @param source - Source identity.
 * @returns The existing page, or `undefined`.
 */
async function findPageBySource(
  db: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<ExistingPage | undefined> {
  return withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<{ slug: string; body: string }>(sql`
      select slug, body from wiki.pages
      where stack_id = ${stackId}
        and page_directory = ${CONCEPTS_DIRECTORY}
        and source_identity = ${source}
    `);
    return rows[0];
  });
}

/**
 * A slug that does not collide with a DIFFERENT source's page.
 *
 * Mirrors `resolveCollisionFreeFilename`: the same title from two sources must
 * produce two pages, suffixed `-1`, `-2`, and so on. Returns `slug` untouched when
 * the only existing holder is the same source, which is what keeps a re-ingest
 * under a changed title updating in place rather than forking.
 *
 * @param db - The database handle.
 * @param stackId - The tenant.
 * @param slug - The desired slug.
 * @param source - The source asking for it.
 * @returns A collision-free slug.
 */
async function resolveFreeSlug(
  db: DatabaseHandle,
  stackId: string,
  slug: string,
  source: string,
): Promise<string> {
  const taken = await withTenant(db, stackId, async (tx) => {
    const rows = await tx.execute<{ slug: string; source_identity: string | null }>(sql`
      select slug, source_identity from wiki.pages
      where stack_id = ${stackId} and page_directory = ${CONCEPTS_DIRECTORY}
        and (slug = ${slug} or slug like ${`${slug}-%`})
    `);
    return rows;
  });

  const ownedByThisSource = taken.find((row) => row.source_identity === source);
  if (ownedByThisSource !== undefined) return ownedByThisSource.slug;

  const used = new Set(taken.map((row) => row.slug));
  if (!used.has(slug)) return slug;

  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${slug}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** What the database-backed wiki dimension needs to exist. */
export interface WikiStoreDimensionOptions {
  /** The tenant whose pages this dimension writes. */
  readonly stackId: string;
  /** The database handle; the pooled one in production, a test's own in tests. */
  readonly db: DatabaseHandle;
  /**
   * Project root whose `sources/` the raw markdown is ALSO written to.
   *
   * Required rather than optional, for the reason in the file header: an
   * `IngestOutcome` without an `artifactPath` throws at
   * `services/ingest/service.ts:120`, so a dimension that cannot produce one
   * makes every ingest fail. Making this optional would move that failure from
   * the constructor, where it is visible, to the first ingest, where it is not.
   */
  readonly root: string;
  /**
   * Environment the POST-COMMIT corpus lint reads its budget and its tenant from.
   *
   * Optional, so every constructor that predates the corpus lint keeps compiling, and absent means
   * `process.env` -- which is what `lint` itself already defaults to. A caller that resolved this
   * dimension from a run's environment passes that one, so the lint judges the corpus in the same
   * tenant the write landed in.
   */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Work out what a write would do, without making anything visible.
 *
 * Two lookups: the page this source already owns (identity is the key, so a
 * re-ingest under a changed title updates in place), and otherwise a slug no OTHER
 * source holds.
 *
 * @param options - Tenant binding and database handle.
 * @param input - Source identity, title and document.
 * @returns The handle `commit` acts on, and whether this is a no-op.
 */
async function prepareWikiWrite(
  options: WikiStoreDimensionOptions,
  input: DimensionInput,
): Promise<PreparedWrite> {
  const desired = requireSlug(input.title);
  const existing = await findPageBySource(options.db, options.stackId, input.source);

  if (existing !== undefined) {
    // Compare against the row's BODY and against the title THIS INGEST last wrote,
    // not against whatever title the row currently shows.
    //
    // `wiki.pages.title` is not ingest's alone: `compile` writes the same row
    // through `upsertStoredPage`, and a page it retitles would otherwise look
    // like an ingest-side change on the next re-ingest. Treating that as `updated`
    // made `commitPageRow` run and revert compile's title back to the source's on
    // every re-ingest. `wiki.source_documents.title` is the ingest's own record of
    // what it wrote, so it is the honest term for "did this ingest change
    // anything".
    //
    // `unchanged` stays the conjunction, so a genuinely identical re-ingest is
    // still a no-op and its journaling is still suppressed.
    const lastIngestedTitle = await findIngestedTitle(
      options.db, options.stackId, input.source,
    );
    const unchanged =
      existing.body === input.body &&
      (lastIngestedTitle === undefined || lastIngestedTitle === input.title);
    const handle: StoredWikiWrite = {
      input,
      slug: existing.slug,
      writeStatus: unchanged ? "unchanged" : "updated",
    };
    return { unchanged, handle };
  }

  const slug = await resolveFreeSlug(options.db, options.stackId, desired, input.source);
  const handle: StoredWikiWrite = { input, slug, writeStatus: "created" };
  return { unchanged: false, handle };
}

/**
 * Write the source document row -- EVERY ingest, including an unchanged one.
 *
 * The two stores start empty relative to each other: a project migrating in has
 * files but no rows, so skipping the row because the FILE was unchanged would leave
 * the compiler seeing a Stack with zero documents and retiring every one of them.
 * `saveSourceDocument` is idempotent and reports `unchanged` on identical bytes, so
 * this costs one query, not a rewrite.
 *
 * @param options - Tenant binding and database handle.
 * @param handle - What `prepare` worked out.
 * @param tx - Coordinator's transaction to join, when it owns one.
 */
async function commitSourceDocument(
  options: WikiStoreDimensionOptions,
  handle: StoredWikiWrite,
  tx: DatabaseHandle | undefined,
): Promise<void> {
  await saveSourceDocument(
    options.db,
    options.stackId,
    {
      title: handle.input.title,
      document: handle.input.document,
      source: handle.input.source,
    },
    tx,
  );
}

/**
 * Upsert the compiled page row, unless this ingest is a no-op.
 *
 * @param options - Tenant binding and database handle.
 * @param handle - What `prepare` worked out.
 * @param tx - Coordinator's transaction to join, when it owns one.
 */
async function commitPageRow(
  options: WikiStoreDimensionOptions,
  handle: StoredWikiWrite,
  tx: DatabaseHandle | undefined,
): Promise<void> {
  // Reporting `unchanged` is what tells the coordinator this dimension did no work,
  // so an unchanged ingest writes no page row at all.
  if (handle.writeStatus === "unchanged") return;
  await withTenant(
    options.db,
    options.stackId,
    async (tenantTx) => {
      await tenantTx.execute(sql`
        insert into wiki.pages
          (stack_id, page_directory, slug, title, summary, body, source_identity)
        values (
          ${options.stackId}, ${CONCEPTS_DIRECTORY}, ${handle.slug},
          ${handle.input.title}, ${""}, ${handle.input.body}, ${handle.input.source}
        )
        on conflict (stack_id, page_directory, slug) do update set
          title = excluded.title,
          body = excluded.body,
          source_identity = excluded.source_identity,
          updated_at = now()
      `);
    },
    tx,
  );
}

/**
 * Build the wiki dimension backed by Postgres for one tenant.
 *
 * @param options - Tenant binding, database handle, and the root for `sources/`.
 * @returns The dimension.
 */
export function createWikiStoreDimension(options: WikiStoreDimensionOptions): Dimension {
  return {
    name: "wiki",

    prepare: async (input: DimensionInput): Promise<PreparedWrite> =>
      prepareWikiWrite(options, input),

    async commit(prepared: PreparedWrite, scope?: CommitScope): Promise<CommittedWrite> {
      const handle = prepared.handle as StoredWikiWrite;
      const tx = scope?.tx as DatabaseHandle | undefined;

      // THE ROWS, inside the coordinator's transaction when it supplied one. Order
      // between the two statements is free now: the transaction makes both
      // invisible until COMMIT.
      await commitSourceDocument(options, handle, tx);
      await commitPageRow(options, handle, tx);

      // THE WIKI LINT, AFTER THE COMPILE. The report the coordinator folds has to describe the
      // document THIS run produced, so it is computed here, where the commit is the only thing that
      // knows this ingest's own input, rather than by a pre-transaction classifier that a second
      // authority could also install -- two producers for one document is one finding reported
      // twice. The input is already in memory (`handle.input`), so this adds no filesystem read and
      // no lock time inside the caller's transaction, and `lint()` -- the corpus-wide walker -- is
      // never called from the ingest path at all. Reported, never deciding: the coordinator stamps
      // this as wiki-origin, and the wiki has no blocking tier.
      // THE CLOCK, read HERE and not in a helper the coordinator owns: this is the only place that
      // knows when THIS document's classifier ran, and the ledger row is this site's own account of
      // its own run. The exit read happens inside `lintRunOf` and nowhere else, so the two instants and
      // `durationMs` come from one measurement.
      const classifierStartedAt = Date.now();
      const findings = classifyDocumentThreats(handle.input);

      return {
        idempotencyKey: wikiIdempotencyKey(handle.input),
        summary: `wiki:${handle.writeStatus}`,
        writeStatus: handle.writeStatus,
        // Present even when empty: `[]` is "the lint ran over this document and found nothing", a
        // fact the run's observation has to keep distinct from "no linter ran".
        findings,
        // The same run, as the run states it about itself: one entry dispatched, a real clock pair,
        // and `completed` with no reason because a classifier over an in-memory document cannot outlive
        // a budget and cannot throw here. Carries no verdict (see `LintRun`): the gate is the
        // coordinator's and the wiki has no blocking tier.
        lintRun: lintRunOf(
          { dimension: "wiki", scope: "threat-classifier", rulesRun: THREAT_CLASSIFIER_RULES_RUN },
          classifierStartedAt,
          { outcome: "completed", findings: findings.length },
        ),
        // `artifactPath` is deliberately ABSENT: the real one comes from the
        // PROJECTION below, which runs after the commit because no ordering makes a
        // writeFile participate in a COMMIT. Setting it here would be a second,
        // wrong answer to the same question -- the stored filename is not a path.
        afterCommit: async (_scope, hooks) => {
          const projected = await projectSourceMarkdown(options.root, handle.input);
          // AFTER the projection, and therefore long after the commit: the corpus walk reads whole
          // files, so running it before these bytes land would measure the page this ingest just
          // replaced. It cannot throw -- the runner reports a throw or an exhausted budget as
          // `notMeasured`, and a runner that rejects anyway is caught by `postCommitCorpusLint` --
          // because a throw HERE would fail a run whose rows are already committed.
          const postCommitLint = await postCommitCorpusLint(options, hooks);
          return {
            artifactPath: projected.artifactPath,
            // The page's verdict stays authoritative for the coordinator's no-op
            // decision; the projection only reports where the bytes went.
            writeStatus: handle.writeStatus,
            lint: postCommitLint,
          };
        },
      };
    },

    async discard(): Promise<void> {
      // Nothing to undo: `prepare` only reads and computes. The graph dimension
      // documents the same reasoning -- a prepared-but-uncommitted write has no
      // visible effect, so a transaction is not left open across the coordinator.
    },

    async forget(): Promise<void> {
      // DELIBERATELY A NO-OP, matching the filesystem dimension. `compile` owns the
      // removal story for the wiki: it detects a vanished source and marks the
      // pages only it owned as orphaned, preserving content other sources still
      // support. Deleting rows here as well would be a second answer to the same
      // question, and the two would disagree the moment orphan rules change.
    },
  };
}
