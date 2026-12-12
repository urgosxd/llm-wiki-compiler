/**
 * @file src/trust/page-apply.ts
 * @description The shared per-page write primitive: confine the target path,
 * enforce create-collision + the mandatory page floor, record the pre-state in
 * the open journal batch, and write via the injectable primitive. Used by the
 * executor's page batch AND the lifecycle handler, so a lifecycle page write
 * inherits the SAME floor + journal discipline as a compile page write — without
 * re-entering the executor dispatcher.
 *
 * This module owns the PAGE concerns the executor used to inline: deriving the
 * wiki-relative path from the union target (re-asserting the identity floor as
 * defense-in-depth), re-probing a `create` collision under the lock, and
 * re-asserting the mandatory trust floor (S5) at the byte-writing boundary. The
 * executor imports these so it depends on page-apply — NOT the reverse — which
 * keeps the lifecycle handler free to import this primitive without an
 * executor↔lifecycle-apply import cycle.
 */

import path from "path";
import { lstat } from "fs/promises";
import { atomicWrite } from "../utils/markdown.js";
import { unlink } from "node:fs/promises";
import { confineUnderRoot } from "../utils/path-confine.js";
import { readConfinedLeaf } from "../utils/confined-read.js";
import { JOURNAL_PRESTATE_MAX_BYTES } from "../utils/constants.js";
import { recordPreState, type JournalBatch } from "./journal.js";
import { parseEntityId, isSafeFilenameComponent } from "../profile/identity.js";
import {
  checkResourceLimit,
  checkFrontmatter,
  resourceCapForOrigin,
  type PageWriteContext,
} from "./checks.js";
import { composeTrustDecision } from "./decision.js";
import type { PagePlannedMutation, EntityRef, RawPageRef } from "./planner.js";

/** Decisions under which the executor is cleared to write bytes to disk. */
const APPLY_ALLOWED_DECISIONS = new Set(["allow", "allow-with-warning"]);

/** A single page write. Injectable so tests can fault-inject a failure. */
export type WriteOne = (filePath: string, content: string) => Promise<void>;

/**
 * Store one page without touching the filesystem.
 *
 * Declared HERE rather than in the executor because the executor depends on this
 * module and not the reverse (see the file header) -- the lifecycle handler imports
 * this primitive too, and a type living on the other side would drag the executor
 * into that import graph. Structural on purpose: the trust path stays usable with no
 * database and no Stack, which is how every current caller runs.
 */
export type PageSink = (request: {
  directory: string;
  slug: string;
  body: string;
}) => Promise<void>;

/**
 * Remove one page from a store, without touching the filesystem.
 *
 * SEPARATE FROM {@link PageSink} rather than a method on it, for two reasons. The
 * sink is a bare function at five call sites, so widening it to an object would
 * churn all of them for one extra capability. And a store can legitimately support
 * writing without supporting deletion — the same way an object can be write-only —
 * so a caller that supplies no remover must get a clear refusal rather than a sink
 * whose `delete` silently does nothing.
 */
export type PageRemover = (request: { directory: string; slug: string }) => Promise<void>;

/**
 * Record one REMOVAL, for the caller that must leave evidence the page was there.
 *
 * A remover deletes; this records why. They are separate capabilities because they
 * answer different questions and only some removals need the second: a page removed
 * because its last owning source was retracted must be distinguishable from a page
 * that never existed, while a page removed by an operator's explicit `rm` needs no
 * such record.
 *
 * DELIBERATELY STRUCTURAL, like {@link PageSink} and {@link PageRemover}: the trust
 * path takes a function and never a database, so it stays usable with no Stack at
 * all. The row owner supplies the implementation (`createRemovedPageSink`), the
 * compiler supplies the identity and the reason, and nothing on this side learns
 * what a ledger is stored in.
 */
export type PageRemovalLedger = (request: {
  directory: string;
  slug: string;
  sourceIdentity: string;
  reason: string;
}) => Promise<void>;

/**
 * Run a set of work as ONE all-or-nothing unit.
 *
 * Declared HERE beside {@link PageSink} and {@link PageRemover}, and for the same
 * reason: the executor depends on this module and not the reverse, and the trust
 * path must stay usable with no database at all. The row owner supplies
 * `db.transaction(...)`; the consumer only knows the work either fully commits or
 * fully rolls back, so no pool, connection or `llmwiki-kg` type reaches this side.
 *
 * The ROW backend needs it because a row write records no pre-state and therefore
 * opens no journal: without this, one page batch commits once per page.
 */
export type PageBatchTransaction = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * What one page's REWRITE made true, as the emitter is told it.
 *
 * WHAT THE CALLER DECIDES, because only the resolver knows it: whether the page is one this run
 * CREATED, and what the FINAL, gate-approved bytes of the page are. An unresolvable mention is not
 * an edge (S6) and never reaches this port.
 *
 * A CALLER STATES FACTS AND NEVER A MEMBERSHIP, and that is the point of this shape. The body it
 * hands is the page's, not the edge set derived from it: which of the body's mentions is an EDGE is
 * the PORT's question, answered with the port's OWN membership (`resolvedTargets` over the index this
 * emission scope reconciled against), and the edges the log already holds are subtracted by the port
 * too. A request carrying the whole link set would be a second, unchecked answer to that question —
 * the defect `PageTopologyRewrite` closed when it lost its `known` field — which is why this
 * interface has no `links` field AT ALL rather than a validated, defaulted or legacy one.
 *
 * WHY THE WHOLE BODY AND NOT A DELTA AGAINST THE PAGE'S PREVIOUS BYTES. Generation stores a page's
 * new body BEFORE the resolver reads it, so a link generation typed into — or dropped from — a page
 * is present on BOTH sides of a before/after comparison and would never be stated by the stage that
 * owns the gate's verdict. The other side of the comparison is the LOG, which only the emitter
 * holds, so the caller answers "what are the page's approved bytes" and the port answers "which
 * edges do they state, and what does the log already hold". The previous body stays the baseline for
 * the WRITE decision and is no longer an input to the FACT decision.
 *
 * `established`/`withdrawn` remain for a caller that drives the port with a DECLARED delta instead
 * (the direct-drive fixtures do), and they answer the same question: the emitter applies ONE rule to
 * whichever form it is handed, comparing the set against the edges the log currently holds. A
 * declared delta is applied to the log's state before that comparison, so the two forms cannot
 * disagree about what becomes a fact.
 */
export interface PageTopologyPageFacts {
  /** Bare slug of the page the facts are about. */
  readonly slug: string;
  /** Whether this run created the page, so its node is declared. */
  readonly created: boolean;
  /**
   * The page's FINAL, gate-approved body, with frontmatter already stripped.
   *
   * The port derives the page's edge set from it — see this interface's own doc for why the body and
   * never the links. When present it is the ONLY input to the edge decision; `rewrite` and
   * `established`/`withdrawn` are then not read. It is supplied for EVERY page the resolver HANDS
   * the gate, not only for the pages it writes (F10): the port decides the difference against the
   * log, so a page in sync states nothing and a page whose body moved states exactly what moved.
   *
   * FRONTMATTER IS STRIPPED because `pages.links` is `extractWikilinkSlugs(body)` and a frontmatter
   * block is not prose; a caller that passed full content would make a fact about bytes a reader
   * never sees.
   */
  readonly body?: string;
  /**
   * The two bodies a POST-SEAM stage changed, so the emitter derives the delta ITSELF.
   *
   * THIS IS THE FORM THE POST-SEAM STAGES USE, and the reason is the defect a declared delta
   * carries: a caller saying "this rewrite established X" is a SECOND statement of what a body
   * means, and the emitter already owns the first (it compares a page's body against the log).
   * `link-repair` and the reference review both hold the before body when they write, so they hand
   * over the two bodies and the derivation stays in one place. No production caller declares a
   * delta; see {@link PageTopologyRewrite}.
   */
  readonly rewrite?: PageTopologyRewrite;
  /**
   * Slugs a caller DECLARED this page's rewrite established, for the delta form of this request.
   *
   * RESIDUAL, and kept because fixtures drive the port through it directly. A production site that
   * used it would be re-stating what a body means, so {@link rewrite} is the form a stage that
   * holds both bodies must supply instead.
   */
  readonly established?: readonly string[];
  /** Slugs a caller DECLARED this page's rewrite withdrew, for the delta form of this request. */
  readonly withdrawn?: readonly string[];
}

/**
 * The two bodies one POST-SEAM rewrite changed, plus the corpus that decides what a mention MEANS.
 *
 * WHY BOTH BODIES AND NOT THE EDGES BETWEEN THEM. The delta is derived here (`topology-emission.ts`)
 * with the SAME rule the resolver resolves with, so a stage cannot describe one thing while the
 * port states another. `repairBody` turns `[[written target]]` into `[[slug|written target]]` and
 * `wrapMention` turns plain prose into `[[slug|text]]`: both are visible in the after body, and
 * neither is trusted here on the caller's word.
 *
 * BOTH BODIES ARE FRONTMATTER-STRIPPED, because `pages.links` is `extractWikilinkSlugs(body)` and a
 * frontmatter block is not prose. A caller that passed full content would make a fact about bytes a
 * reader never sees.
 *
 * THE PAGE SET THE MENTIONS ARE NARROWED BY IS NOT HERE, and that is the correction this shape
 * carries. A stage used to hand over its own `known` slugs; the repair pass reads them from the
 * page SCAN, which keeps orphaned rows, so a repaired link naming an orphaned page became an edge
 * the resolver's index does not hold. The membership now belongs to the PORT, which derives it from
 * the same rows and the same rule the index is built with (`index-membership.ts`), so no site can
 * supply a different set — it never sees one.
 */
export interface PageTopologyRewrite {
  /** The body the stage found, frontmatter stripped. */
  readonly before: string;
  /** The body the stage is writing, frontmatter stripped. */
  readonly after: string;
}

/**
 * What one page's ORPHANING made true: its identity was superseded by another page's.
 *
 * A SECOND CAPABILITY BESIDE the rewrite facts rather than a wider request, because the two facts
 * have different subjects and arrive from different places in the compile: a rewrite is resolved by
 * the link resolver, and a merge is decided by concept identity and applied by the orphan pass that
 * retires the alias page. Folding a merge into the page request would oblige every rewrite to say
 * "and this page was not just merged", which is a fact it never established.
 *
 * The ALIAS page is the subject, and only the alias page: the fact records that one identity ENDED,
 * which is why the compile orphans that page instead of deleting it. The canonical page is where the
 * merge POINTS, not where it happened.
 */
export type PageTopologyMerge = (request: {
  /** Bare slug of the page whose identity was superseded. */
  readonly aliasSlug: string;
  /** Bare slug of the page that now owns the merged-away names. */
  readonly canonicalSlug: string;
}) => Promise<void>;

/**
 * One page the resolver's index holds, and the body its CURRENT bytes carry.
 *
 * A BODY, not the links it resolves to, and the constraint is S4's: reconciliation's `index` side is
 * a set of edges, and receiving that set from the caller would be a membership the port could only
 * take on faith. The port derives it here with the SAME rule the deltas use (`resolvedTargets`), over
 * the SAME membership, so the two mechanisms cannot describe different wikis — which is the one
 * property this boundary exists to hold.
 *
 * THE RESOLVER'S QUESTION IS STILL THE ONE THE EMITTER ASKS ITSELF: whether the log has ever stated
 * this node, and which of the index's edges the log does not currently hold. It now receives the
 * bytes and decides both, instead of receiving one of the two answers.
 */
export interface PageTopologyIndexEntry {
  /** Bare slug of the page. */
  readonly slug: string;
  /**
   * Whether THIS RUN created the page, which decides the provenance of the facts stated about it.
   *
   * A created page's body was written by this run, in the transaction the facts join, so the facts
   * genesis states for it are OBSERVED and must not be labelled as a backfill of older table content.
   * A page this run did not create is in the backfill population: what genesis states about it was
   * read out of the tables a previous run wrote.
   */
  readonly created: boolean;
  /**
   * The body the page's current bytes hold, frontmatter already stripped.
   *
   * The port derives the edge set from it; see this interface's own doc for why a body and never the
   * links. Frontmatter is stripped for the same reason {@link PageTopologyPageFacts.body} states.
   */
  readonly body: string;
  /**
   * Whether the SOURCE speaks for this page's edge facts, because the run HANDED it to the resolver.
   *
   * The reader of this flag is the reconciliation backstop, and the rule it implements is the whole
   * boundary between the two mechanisms: a page whose final body this run READ and judged states its
   * own edges from that verdict, and a page nothing handed is the backstop's domain. Both resolve the
   * same body with the same rule against the same log state, so if they ever disagree the disagreement
   * is a bug rather than two policies. Set by the resolver; absent means "this run did not hand it".
   *
   * IT IS WIDER THAN "REWRITTEN" (F10), deliberately: a page whose generated body already carries the
   * link set the resolver composes is never written, and it is still a page this run read and judged.
   * Gating the flag on the WRITE instead left exactly that page to the backstop, which is a dependence
   * on the read model the criterion forbids.
   */
  readonly sourced?: boolean;
}

/**
 * Reconcile this Stack's log against the whole index: a BACKSTOP, never the mechanism of record.
 *
 * WHY THIS CAPABILITY EXISTS, AND WHAT IT MAY NEVER BECOME. Emission from a rewrite is bounded by the
 * set of pages the run REWROTE, so a page nothing rewrote states nothing about itself, and a link the
 * GENERATION stage typed into (or dropped from) a page with history is not a delta of the resolver's
 * own read-modify-write either. Reconciliation closes both by comparing the edges the log currently
 * holds against the edges the index's current bodies resolve to, and stating the difference —
 * including withdrawing the outgoing edges of a page that VANISHED from the index, which nothing else
 * can do because a deleted page states no event of its own.
 *
 * THAT READ IS THE SECOND ONE THIS FEATURE PERMITS, and the ruling attached to it is binding: it is
 * ALLOWED as a repair net and FORBIDDEN as the mechanism that keeps the log true. If reconciliation
 * were the mechanism, the feature would invert — the read model would become the source of truth and
 * the log a derived transcript repaired on every run (the opposite of S1) — and no diff would reveal
 * it, because the diff compares exactly those two sides. The mechanism is the source: the resolver's
 * delta now reconciles each page it REWRITES against the edges the LOG states for it, and states the
 * difference itself (T11). That is why {@link PageTopologyIndexEntry.sourced} exists: a page the
 * run handed to the resolver is the source's, and this backstop does not restate it. Every future
 * read of the read model inside this feature is a reportable event.
 *
 * WHAT THE CALLER DECIDES AND WHAT THE IMPLEMENTATION DECIDES. The caller supplies the index — each
 * page's slug, the body its current bytes hold and whether this run CREATED it — and nothing about
 * which of those bytes' mentions is an edge: that is the port's rule. The implementation decides
 * WHICH of those facts the log is missing, and that is a question about the LOG (stream history and
 * the edges it currently holds), never about a count of rows and never about a flag this side could
 * invent.
 * PROVENANCE is the caller's answer travelling with each entry: reconciliation COVERS a created page
 * but does not CLAIM it, so its facts are stated as the run's own observations rather than as a
 * backfill. See {@link PageTopologyIndexEntry.created}.
 *
 * THE CONTRACT IS THE PLACEMENT, like {@link PageTopologyEmitter}'s: an implementation is invoked
 * INSIDE the page batch's transaction and BEFORE the run's writes are applied, so the facts commit
 * or roll back with the pages they describe and the source states only what the run resolved.
 * Absent on the file backend, where there is no log.
 */
export type PageTopologyReconcile = (request: {
  /** Every page the resolver's index holds, with the body its current bytes carry. */
  readonly pages: readonly PageTopologyIndexEntry[];
}) => Promise<void>;

/**
 * Rewrite the topology PROJECTION from the log, after this port's facts were appended.
 *
 * THE PROJECTION IS DERIVED FROM THE FACTS, so it is materialized AFTER they are appended and INSIDE
 * the same transaction: the tables are rewritten in the unit of work that stated them, and there is
 * therefore no window in which the log is ahead of what the read model shows.
 *
 * WHY IT IS REQUIRED RATHER THAN OPTIONAL. An optional capability is an implementation that silently
 * omits the write side, which is the defect this capability exists to repair, one level up: a Stack
 * whose log gained facts and whose tables stayed empty serves an EMPTY graph to every surface that
 * reads the projection, and does it with `available: true`. So every implementer states what it does,
 * including a double, which says in one line why doing nothing is legitimate there.
 *
 * IT TAKES NO ARGUMENTS, on purpose. The Stack, the handle and the transaction are the
 * IMPLEMENTATION's, exactly as they are for {@link PageTopologyEmitter}'s append and for
 * {@link PageTopologyReconcile}: a caller that had to hand a handle in would be a caller that knows
 * what a database is, which is what this port exists to prevent.
 *
 * NO GUARD DECIDES WHETHER TO RUN. The rebuild is idempotent (delete-then-insert, folded from the
 * log), so rebuilding on every compile is what makes a previously stale projection self-heal: a
 * "nothing was emitted" condition would leave exactly the Stack this repairs unrepaired.
 *
 * @throws Error when no page batch transaction is ambient, because the projection would then be
 * rebuilt outside the unit of work that stated the facts it is derived from.
 */
export type PageTopologyMaterialize = () => Promise<void>;

/**
 * Append the wiki TOPOLOGY facts one HANDED page's final body makes true.
 *
 * Declared HERE beside {@link PageSink} and {@link PageBatchTransaction}, and for the same
 * reason: the resolver depends on this module and the trust path must stay usable with no
 * database at all. The row owner supplies the implementation (`createPageTopologyEmitter`,
 * which holds the Stack and the handle), and nothing on this side learns where a fact is
 * stored -- a fact store, a log, and a table are all invisible from here.
 *
 * THE CONTRACT IS THE PLACEMENT, not only the shape: an implementation is invoked INSIDE the
 * page batch's transaction, BEFORE the batch's writes are applied, so a fact commits or rolls back
 * with the pages of the run that read it. An implementation that opened a transaction of its own
 * would let the log hold a fact about a page state nothing committed, which is the split binding
 * rule 5 forbids.
 *
 * IT IS NOT CONFINED TO PAGES THE RUN WRITES (F10). A page can be handed to the gate and handed
 * back with the bytes it already had, and it is still a page this run READ: the request carries its
 * gate-approved body, the implementation derives what those bytes state, states the difference
 * against the log, and a page in sync states nothing. Binding the call to the write is what left
 * that population to the backstop.
 *
 * CALLABLE for one HANDED page's facts, and carrying {@link merge} for the orphaning of a superseded
 * alias page and {@link PageTopologyReconcile} for the reconciliation of the whole index against the
 * log. The call shape is kept because five call sites already hand this port to stages that
 * only ever state a page's facts; the other two are SEPARATE capabilities on the same port rather than
 * fields of the request, so nothing that states a page has to know a merge or a reconciliation
 * exists.
 *
 * WHICH PAGES IT IS CALLED FOR (F10): every page the resolver HANDS the link gate, not only the pages
 * it writes. The request carries the gate-approved body either way, and the implementation states the
 * difference against the log, so an unchanged page states nothing.
 *
 * ABSENT on the file backend, and that is the whole mechanism by which a file-backed run
 * emits nothing: a project with no Stack resolves no port, so the sink is never wrapped.
 */
export interface PageTopologyEmitter {
  /**
   * State what one HANDED page's final, gate-approved body makes true.
   *
   * @param request - The page, and the body its gate approved.
   */
  (request: PageTopologyPageFacts): Promise<void>;
  /**
   * State that one page's identity was superseded by another's.
   *
   * Called from the pass that ORPHANS the alias page, so the fact and the orphaning commit or roll
   * back together.
   */
  readonly merge: PageTopologyMerge;
  /**
   * Reconcile the whole index against the log, before this resolution's handed pages are stated.
   *
   * A BACKSTOP: it keeps the log from staying wrong about what the log itself never observed. The
   * mechanism that keeps it true is the source, which compares each HANDED page's approved body
   * against the same log state — never this call. It is also the call that establishes the membership
   * the handed pages' bodies are then judged with (`topology-emission.ts`), so it runs FIRST.
   */
  readonly reconcile: PageTopologyReconcile;
  /**
   * Materialize the projection this port's facts are derived from.
   *
   * Called AFTER the facts — reconciliation and every handed page — and INSIDE the same transaction,
   * so the derived tables and the log facts are one unit of work. See
   * {@link PageTopologyMaterialize} for why it is required and why no guard decides whether it runs.
   */
  readonly materialize: PageTopologyMaterialize;
}

/**
 * Clean up the rows a RETRACTED source still owns that are NOT pages.
 *
 * S3 says the blocks die "in the same transaction as its pages", and S4 that the page body, the
 * artifact and the search index are all cleaned or the guarantee has a hole. The page rows and
 * the page side of the index travel as page `delete` mutations, and the artifact is unlinked
 * after the batch commits. The BLOCK rows travel as neither: they are not pages, and they are
 * not a file. They are index rows keyed by the source, so they need this one capability -- and
 * it exists as a seam rather than as a database handle in the compile for the reason every other
 * seam does: the trust path stays usable with no database, and the row owner decides where the
 * rows are.
 *
 * The contract is the placement, not the name: an implementation is invoked INSIDE the removal
 * batch's transaction, so its work commits or rolls back with the page deletes around it. One
 * that opened a transaction of its own would leave a retraction in two commits -- the pages gone
 * and the blocks restored, or the reverse -- which is the hole this type exists to close.
 *
 * ABSENT on the file backend, where there are no block rows and no retraction at all: a
 * file-backed project unlinks its page and records it in the journal, and nothing else was ever
 * written for that source.
 */
export type SourceRetractionCleanup = (sourceIdentity: string) => Promise<void>;

/**
 * Both page-store options a batch call takes, narrowed together.
 *
 * `ApplyOptions` declares both fields OPTIONAL, and under `exactOptionalPropertyTypes`
 * passing `{ pageSink: undefined }` is not the same as passing `{}`: the former
 * asserts the key exists holding undefined. Five compile stages forward a writer and a
 * remover they may not have, so the narrowing lives here once instead of being
 * retyped at each call.
 *
 * The two travel together on purpose. A writer without a remover is a shape worth
 * making hard to express: it stores a page and then cannot remove it, so a `delete`
 * unlinks a file that does not exist and reports success.
 *
 * THE TRANSACTION TRAVELS WITH THEM for the same reason, one step further: a row
 * batch whose pages commit one at a time is the partial-application failure the
 * file backend's journal exists to prevent. A caller that supplies a sink without a
 * transaction gets that failure, so the three are narrowed together rather than
 * left as three independent optional fields a caller can half-fill.
 *
 * @param pageSink - The row writer, or undefined to keep writing files.
 * @param pageRemover - The row remover, or undefined to keep unlinking files.
 * @param pageBatchTransaction - Runs the batch as one unit, or undefined when the
 *   file backend's journal batch already supplies that guarantee.
 * @returns Options carrying only the capabilities that were supplied.
 */
export function pageStoreOptions(
  pageSink: PageSink | undefined,
  pageRemover: PageRemover | undefined,
  pageBatchTransaction?: PageBatchTransaction,
): { pageSink?: PageSink; pageRemover?: PageRemover; pageBatchTransaction?: PageBatchTransaction } {
  return {
    ...(pageSink === undefined ? {} : { pageSink }),
    ...(pageRemover === undefined ? {} : { pageRemover }),
    ...(pageBatchTransaction === undefined ? {} : { pageBatchTransaction }),
  };
}

/**
 * Thrown when a `create` target — free at plan time — has appeared on disk by
 * the time the batch runs under the lock. Aborting before any write closes the
 * plan→apply TOCTOU so a create never clobbers a concurrently-created file.
 * Callers match on the typed `create-collision:` message prefix.
 */
class CreateCollisionError extends Error {
  constructor(targetPath: string) {
    super(`create-collision: target already exists, refusing to overwrite: ${targetPath}`);
    this.name = "CreateCollisionError";
  }
}

/**
 * Thrown when a mutation's target identity is not slug-safe. The planner's
 * `checkIdentitySafe` guard only protects the planner path; a hand-built
 * {@link PagePlannedMutation} bypasses it, so the executor re-asserts the
 * identity before deriving a path. Callers match on the typed
 * `invalid-identity:` prefix.
 */
class InvalidIdentityError extends Error {
  constructor(message: string) {
    super(`invalid-identity: ${message}`);
    this.name = "InvalidIdentityError";
  }
}

/**
 * Thrown when a mutation fails the mandatory trust floor re-asserted at apply
 * time (S5): an oversized body, malformed frontmatter, or any block-composing
 * floor result. Refusing here — at the byte-writing boundary — means a
 * hand-built mutation that never passed the planner cannot reach disk. Callers
 * match on the typed `mutation-floor:` message prefix.
 */
class MutationFloorError extends Error {
  constructor(reason: string) {
    super(`mutation-floor: refused before write: ${reason}`);
    this.name = "MutationFloorError";
  }
}

/** True when something exists at `abs` (regular file, dir, or symlink). */
async function targetExists(abs: string): Promise<boolean> {
  try {
    await lstat(abs);
    return true;
  } catch {
    return false;
  }
}

/**
 * The wiki-relative page path for a DEFAULT page's {@link RawPageRef} target.
 *
 * Defense-in-depth: the executor does not trust the caller, so it RE-ASSERTS the
 * {@link isSafeFilenameComponent} floor on both the directory and the raw slug —
 * a hand-built mutation carrying a `..`/separator slug is rejected with a typed
 * {@link InvalidIdentityError} BEFORE `path.join` could collapse it into a wrong
 * in-root location (the planner's `checkDefaultIdentitySafe` guard is not on this
 * path).
 */
function rawPageRelPath(target: RawPageRef): string {
  if (!isSafeFilenameComponent(target.directory) || !isSafeFilenameComponent(target.slug)) {
    throw new InvalidIdentityError(`directory/slug is not a safe filename component: ${target.directory}/${target.slug}`);
  }
  return path.join("wiki", target.directory, `${target.slug}.md`);
}

/**
 * The wiki-relative page path for a PROFILE entity's {@link EntityRef} target.
 *
 * Defense-in-depth: the entityType/slug are re-validated by re-parsing the
 * branded `target.id` (which throws on a non-slug-safe slug half), so a
 * hand-built mutation carrying a `..` slug is rejected with a typed
 * {@link InvalidIdentityError} BEFORE `path.join` could collapse it into a wrong
 * in-root location — the planner's `checkIdentitySafe` guard is not on this path.
 */
function entityPageRelPath(target: EntityRef): string {
  let entityType: string;
  let slug: string;
  try {
    ({ entityType, slug } = parseEntityId(target.id));
  } catch (err) {
    throw new InvalidIdentityError((err as Error).message);
  }
  return path.join("wiki", entityType, `${slug}.md`);
}

/**
 * The wiki-relative page path for a page mutation's target, discriminating the
 * union: a DEFAULT page ({@link RawPageRef}, no `id`) takes the raw-component
 * path; a PROFILE entity ({@link EntityRef}) takes the typed-id path. Both
 * re-assert their identity floor as defense-in-depth.
 */
function pageRelPath(mutation: PagePlannedMutation): string {
  const target = mutation.target;
  if ("id" in target) return entityPageRelPath(target);
  return rawPageRelPath(target);
}

/**
 * The effective resource cap for one mutation at apply time.
 *
 * `create` always gets the absolute origin cap — a new page is never exempt. An
 * `update` gates on NET GROWTH instead of absolute size: the content-size floor
 * is sized for NEW content, but an update that adds none (e.g. a lifecycle
 * transition flipping one frontmatter field on an already-large page) must not be
 * floor-blocked. So an update's effective cap is `max(originCap, existingChars)`
 * — a normal-sized page (existing ≤ cap) is still capped at the origin cap
 * unchanged, while an already-over-cap page may be rewritten as long as the new
 * body does NOT GROW beyond what is already on disk. A growing rewrite is still
 * blocked. `abs` exists for an update (the target was probed), so its current
 * character length is read directly; a missing/unreadable file yields 0 (no
 * exemption), keeping the origin cap.
 */
async function effectiveMaxChars(root: string, mutation: PagePlannedMutation, abs: string): Promise<number> {
  const originCap = resourceCapForOrigin(mutation.provenance.origin);
  if (mutation.operation !== "update") return originCap;
  // Root-anchored, no-follow, capped read (mirrors recordPreState one hop later):
  // a symlinked leaf, a symlinked PARENT dir escaping root, or a non-regular page
  // yields `unavailable` here — fall through to 0 (origin cap) rather than reading
  // through the symlink; recordPreState then refuses the mutation. `expectedDir`
  // is the LEXICAL in-root parent from `pageRelPath` so it is NOT realpath'd (which
  // would follow the very symlink we must reject).
  const expectedDir = path.join(path.resolve(root), path.dirname(pageRelPath(mutation)));
  const existing = await readConfinedLeaf(root, abs, expectedDir, JOURNAL_PRESTATE_MAX_BYTES);
  const existingChars = existing.kind === "ok" ? existing.body.length : 0;
  return Math.max(originCap, existingChars);
}

/**
 * Re-assert the mandatory trust floor for one mutation at apply time (S5),
 * against a context whose `allowOverwrite` mirrors the operation (`update`
 * overwrites; `create` does not). Runs the floor checks not already enforced on
 * this path — resource-limit and frontmatter — and composes them; a non-allow
 * decision throws {@link MutationFloorError} so nothing is written.
 *
 * The resource cap is the {@link effectiveMaxChars} for the operation: `create`
 * keeps the absolute origin cap, while an `update` gates on net growth so a
 * no-content-added update of an already-large page is admitted (see that helper).
 */
async function assertFloorAtApply(root: string, mutation: PagePlannedMutation, abs: string): Promise<void> {
  const ctx: PageWriteContext = {
    root,
    targetPath: abs,
    body: mutation.body,
    allowOverwrite: mutation.operation === "update",
    // SAME origin→cap mapping the planner used, so a compile page allowed at plan
    // time is not rejected here by a smaller (single-source) cap, and a non-compile
    // page never sneaks past the single-source floor at apply time. For an update,
    // raised to the on-disk length so a no-growth rewrite of an over-cap page is
    // not blocked by a floor sized for NEW content.
    maxBodyChars: await effectiveMaxChars(root, mutation, abs),
  };
  const checks = await Promise.all([checkResourceLimit(ctx), checkFrontmatter(ctx)]);
  const decision = composeTrustDecision(checks, { reviewRouted: false });
  if (!APPLY_ALLOWED_DECISIONS.has(decision)) {
    const reason = checks.find((c) => c.verdict === "block")?.message ?? decision;
    throw new MutationFloorError(reason);
  }
}

/**
 * Apply ONE page mutation under an already-open journal batch: confine the
 * target, re-probe a `create` collision under the lock, re-assert the trust
 * floor (S5), record the target's pre-state, then write it.
 *
 * A `create` target is RE-PROBED under the lock (the planner's collision check
 * runs before the lock): if it now exists, abort with {@link CreateCollisionError}
 * BEFORE any write lands, so a create never overwrites a file that appeared
 * after planning. `update` operations may legitimately overwrite. Throws on a
 * collision, floor violation, or failing write, leaving the journal uncommitted
 * for replay.
 *
 * @param root - Absolute project root the write must stay confined to.
 * @param mutation - The approved page mutation to apply.
 * @param batch - The open journal batch the pre-state is recorded into.
 * @param writeOne - Per-target write primitive (defaults to {@link atomicWrite}).
 */
/**
 * Remove one confined page, recorded so a crash reverts it.
 *
 * CRASH SAFETY COMES FREE FROM THE EXISTING JOURNAL, which is a ROLLBACK log
 * rather than a redo log: it records what was at the path BEFORE the batch and
 * recovery restores it. A delete therefore needs no new journal entry kind —
 * record the prior content, unlink, and an interrupted batch reverts by writing
 * the page back exactly as it was.
 *
 * NO CONTENT FLOOR RUNS, which is correct rather than a shortcut: the floor
 * validates the bytes a mutation WRITES (resource limits, frontmatter shape),
 * and a delete writes none.
 *
 * DELETING WHAT IS ALREADY ABSENT IS NOT AN ERROR. The goal state is "not
 * present"; something else reaching it first does not make this batch a
 * failure, and refusing would strand a retry after a partial apply.
 */
async function deletePageLocked(
  abs: string,
  batch: JournalBatch | undefined,
  remover: PageRemover | undefined,
  mutation: PagePlannedMutation,
): Promise<void> {
  if (remover !== undefined) {
    // Same reasoning as the write path: a row has no previous bytes to snapshot, so
    // the journal is skipped and durability belongs to the transaction.
    await remover(pageRemoveRequest(mutation));
    return;
  }
  if (!(await targetExists(abs))) return;
  await recordPreState(requireJournal(batch), abs);
  await unlink(abs);
}

/**
 * The identity a remover needs, taken from the mutation's own structured target.
 *
 * Mirrors {@link pageWriteRequest}: the planner already validated the identity, and
 * re-splitting the path would reintroduce the escaping concerns `confineUnderRoot`
 * exists to settle.
 *
 * @param mutation - The page mutation being removed.
 * @returns Directory and slug.
 */
function pageRemoveRequest(mutation: PagePlannedMutation): { directory: string; slug: string } {
  const target = mutation.target;
  if ("id" in target) {
    const { entityType, slug } = parseEntityId(target.id);
    return { directory: entityType, slug };
  }
  return { directory: target.directory, slug: target.slug };
}

export async function applyPageMutationLocked(
  root: string,
  mutation: PagePlannedMutation,
  batch: JournalBatch | undefined,
  writeOne: WriteOne = atomicWrite,
  pageSink?: PageSink,
  pageRemover?: PageRemover,
): Promise<void> {
  const abs = await confineUnderRoot(pageRelPath(mutation), root, { mustExist: false });
  if (mutation.operation === "delete") {
    return deletePageLocked(abs, batch, pageRemover, mutation);
  }
  // The floor runs BEFORE the branch and for both backends: it validates the BYTES
  // (size, frontmatter shape), which is a property of the content rather than of
  // where the content lands.
  await assertFloorAtApply(root, mutation, abs);
  if (pageSink !== undefined) {
    return storeRowLocked(mutation, pageSink);
  }
  if (mutation.operation === "create" && (await targetExists(abs))) {
    throw new CreateCollisionError(abs);
  }
  await recordPreState(requireJournal(batch), abs);
  await writeOne(abs, mutation.body);
}

/**
 * Assert a batch is present, for the file-backend branches only.
 *
 * Those branches record a pre-state and therefore REQUIRE a batch. The batch is
 * optional at the call site because a row-backed apply has nothing to journal;
 * reaching a file-branch without one means the caller decided no journal was
 * needed while still writing files -- a planner/dispatch disagreement that must
 * fail loudly rather than skip the write-ahead record.
 *
 * @param batch - The batch supplied by the executor, possibly absent.
 * @returns The same batch, narrowed to non-undefined.
 */
function requireJournal(batch: JournalBatch | undefined): JournalBatch {
  if (batch === undefined) {
    throw new Error("file-backed page mutation requires an open journal batch");
  }
  return batch;
}

/**
 * Store one page as a row, skipping both the file write and the journal entry.
 *
 * THE JOURNAL IS SKIPPED ON PURPOSE, and that is the one behaviour that changes
 * with the backend rather than travelling with it. A journal entry records the
 * target's PREVIOUS BYTES so replay can restore them; a row write has no file to
 * snapshot, and recording a path this function never touches would make the batch
 * claim a revert capability it does not have -- turning a recoverable batch into a
 * silently unrecoverable one. Row durability is the transaction's job, not the
 * journal's.
 *
 * The create-collision re-probe is also skipped, and correctly: it exists to stop a
 * `create` clobbering a file that appeared between plan and apply, and the row path
 * never opens that file. A row's create/update distinction is the upsert's own.
 *
 * @param mutation - The approved page mutation to store.
 * @param pageSink - The row writer.
 */
async function storeRowLocked(
  mutation: PagePlannedMutation,
  pageSink: PageSink,
): Promise<void> {
  await pageSink(pageWriteRequest(mutation));
}

/**
 * The identity and markdown a sink needs, taken from the mutation's own target.
 *
 * Read from the structured target rather than re-parsed from the path: the planner
 * already validated it, and splitting a path back apart would re-introduce exactly
 * the escaping concerns `confineUnderRoot` exists to settle.
 *
 * @param mutation - The page mutation being stored.
 * @returns Directory, slug and rendered markdown.
 */
function pageWriteRequest(mutation: PagePlannedMutation): {
  directory: string;
  slug: string;
  body: string;
} {
  const target = mutation.target;
  if ("id" in target) {
    const { entityType, slug } = parseEntityId(target.id);
    return { directory: entityType, slug, body: mutation.body };
  }
  return { directory: target.directory, slug: target.slug, body: mutation.body };
}
