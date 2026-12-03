/**
 * @file packages/api/src/host/api-source-retraction-reconciliation-claim.test.ts
 * @description `odd/tasks/delete-compile-reconcile-claim.md`, T2 (S5): the terminal state of the
 * compile a `DELETE` enqueues must describe the work that run actually did.
 *
 * ## The claim under test
 *
 * A real run answered `status=succeeded`, `stage=detect_changes`,
 * `message="Reconciled the wiki after the source was deleted."`, `progress=null` — the tuple of a
 * run that reconciled nothing (S1, S3). The stage is not where the run stopped: it is the stage the
 * job was CREATED with, written once at `api-source-retraction.ts:648` and never advanced, because
 * the reconciliation compile is called without a `jobObserver` while the ingest half passes one
 * (`compile-half.ts:202`). The message is written unconditionally by `settleCompiled`
 * (`api-source-retraction.ts:673`), with no reference to a page, a count, or an orphan result.
 *
 * So the assertion below is the CONTRACT the fix must satisfy: the terminal `stage` is a stage the
 * run reached, and the terminal `message` names the page the run REMOVED. A run that removed a page
 * cannot emit the sentence a run that removed none emits — which is exactly what this file checks.
 *
 * ## Why every read is a public one
 *
 * The job is read through `GET /api/ingest/jobs/:jobId?stackId=`, the route a poller uses, and the
 * page is read through `wiki_status`'s `orphanedPages`, the tool's word for "a page whose only owning
 * source is no longer live". Since `odd/tasks/retraction-deletes-its-pages.md` (S1) a page that lost
 * its last owner is REMOVED instead of marked, so that list must be EMPTY after the run: the page is
 * gone, which is a stronger claim than "it appears in the mark list". A case that inspected
 * `wiki.pages` would prove the row moved, not that the product says so.
 *
 * ## The removal is REMOVE-ONCE, and the third case is the only pin of that
 *
 * A page can only be removed once, and "once" has to survive a SECOND compile of the same state:
 * the ledger is keyed by `(stack_id, page_directory, slug)` and records with `on conflict ... do
 * update`, so a second removal of the same slug would not grow the row count — it would REWRITE the
 * row's `removedAt`, and would report the slug to the caller as removed a second time. That is what
 * the third case reads: the second `POST /api/compile` reports no removal, changes no page, and
 * leaves `removedCount` at 1 with the SAME `removedAt`, which a rewritten row could not answer.
 * Every value comes from a public read (status, the compile report, `/api/pages`); the ledger table
 * is never opened, because the surface already answers the question.
 *
 * ## The one piece of SETUP that is not a request, and why
 *
 * The delete route resolves a source through the graph dimension's `stack_documents` row, and this
 * Stack runs the wiki dimension alone — so that ONE row is seeded with the harness's own probe
 * (`seedDocumentRow`), which is the row an ingest leaves, and the same probe
 * `api-source-retraction.test.ts` already drives. Everything the file ASSERTS still comes from the
 * two public reads above; nothing here re-reads the row it seeded.
 *
 * ## Why the triple is printed through `process.stdout` and not `console.log`
 *
 * `stubOwnerClosureProvider` replaces `console.log` with a no-op so a compile's own chatter does not
 * bury a failure; evidence printed with it would be swallowed. The literal tuple goes to stdout
 * directly, so the RED output carries the observed `stage`/`status`/`message`/`progress` and not
 * only the assertion diff.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  cleanupRetractionHosts,
  deleteSource,
  seedDocumentRow,
  startRetractionHost,
  type HostWorld,
} from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { pause } from "../../../../test/fixtures/ingest-job-rows.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";
import { buildServer, callTool } from "../../../../test/fixtures/mcp-test-env.js";

vi.hoisted(() => {
  // The wiki dimension alone: this file asserts a PAGE and a job's claim, and the graph's document
  // row — the only thing the delete route resolves a source through — is seeded by the harness, so
  // no extraction provider is crossed at all.
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any provider double replaces the global (see the harness). */
const WIRE_FETCH = globalThis.fetch;

/** The source's body; `ALFA` is the marker its concept answer is keyed on. */
const ALFA_BODY = "El auditor revisa la norma ALFA y cita el informe del trimestre.\n";

/** The second source's body. Its case never compiles it, so no concept answer is keyed on it. */
const BETA_BODY = "El auditor aprueba el informe BETA y menciona el sistema.\n";

/** How long a case waits for the reconciliation job, and how often it asks. */
const JOB_WAIT_MS = 30_000;
const POLL_MS = 50;

/** The slug of the concept page derived from the retracted identity. */
const ALFA_SLUG = "alfa";

/** The concept the OTHER source answers with, which is the page a removal must leave alone. */
const BETA_CONCEPT = "Beta";

/** Its slug, as `/api/pages` publishes it. */
const BETA_SLUG = "beta";

/** The two source files the scratch project holds, and the names their requests send. */
const ALFA_FILE = "alfa.md";
const BETA_FILE = "beta.md";

/**
 * The sentence the run emitted for every outcome before this fix.
 *
 * It was the constant `COMPILED` (`api-source-retraction.ts`), written by `settleCompiled` on the
 * success branch alone. Named here because the assertion is that a run which marked a page cannot
 * answer with it.
 */
const UNCONDITIONAL_CLAIM = "Reconciled the wiki after the source was deleted.";

/**
 * What the run must say when it removed NO page.
 *
 * The incident's run detected no source change at all, so nothing was reconciled; a sentence
 * containing `Reconciled` claims work that never happened, and one that claimed `succeeded`
 * unconditionally told a reader the wiki was now consistent.
 *
 * The sentence says `remove`, not `mark`: this path deletes the pages a retraction orphans, so a
 * sentence about marking would describe an action the code no longer takes. The pin is still one
 * exact string — the vocabulary moved with the action, the strength of the check did not.
 */
const NOTHING_RECONCILED =
  "Nothing to remove: no page lost its last source, so the wiki already matched the removal.";

/** One removal `wiki_status` publishes (S3): what vanished, whose it was, and when. */
interface RemovedPage {
  readonly slug: string;
  readonly sourceIdentity: string | null;
  readonly removedAt: string;
}

/** The `wiki_status` fields this file reads, as the tool answers them. */
interface StatusView {
  readonly orphanedPages: readonly string[];
  readonly removedPages?: readonly RemovedPage[];
  readonly removedCount?: number;
}

/** The compile half of a job, as the job read answers it. */
interface CompileReading {
  readonly stage?: string;
  readonly status: string;
  readonly message?: string;
  readonly progress: unknown;
}

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("api-source-reconciliation-claim");

/** Uninstall the compile's provider double, then release every host and scratch root a case left. */
async function cleanupWorld(): Promise<void> {
  await cleanupRetractionHosts();
}

afterEach(cleanupWorld);

/**
 * Boot a host over a scratch project holding both sources, with the compile's provider doubled.
 *
 * @returns The origin, the Stack and the scratch root.
 */
async function bootWorld(): Promise<HostWorld> {
  return await startRetractionHost("reconcile-claim-", async (root) => {
    await writeFile(path.join(root, ALFA_FILE), ALFA_BODY, "utf-8");
    await writeFile(path.join(root, BETA_FILE), BETA_BODY, "utf-8");
    // Keyed on the source TEXT, which the compile puts in the extraction prompt, so each source gets
    // its own concept without this file counting calls.
    stubOwnerClosureProvider((system) =>
      conceptResponse(system.includes("BETA") ? BETA_CONCEPT : "Alfa"),
    );
  });
}

/**
 * Ingest one source through the real endpoint.
 *
 * @param world - The host and Stack to address.
 * @param file - The scratch file's basename, which is also what the ingest is sent.
 * @param compile - Whether the ingest compiles. `false` is the route's own opt-out (`api.ts`): the
 *   source lands and no `source_compile_state` row is written, which is what makes the delete below
 *   detect no change at all.
 */
async function ingest(world: HostWorld, file: string, compile: boolean): Promise<void> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: path.join(world.root, file), compile }),
  });
  expect(res.status).toBe(200);
}

/**
 * Wait, bounded, until the job a `202` named stops moving.
 *
 * @param world - The host and Stack to address.
 * @param jobId - The identity the `202` answered with.
 * @returns The job as `GET /api/ingest/jobs/:jobId?stackId=` last answered it.
 */
async function settledJob(world: HostWorld, jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const res = await WIRE_FETCH(
      `${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`,
    );
    const job = (await res.json()) as Record<string, unknown>;
    if (isSettled(job as unknown as IngestJob) || Date.now() > deadline) return job;
    await pause(POLL_MS);
  }
}

/** The whole `wiki_status` read, called as the registered MCP tool. */
async function statusOf(world: HostWorld): Promise<StatusView> {
  const envelope = await callTool(buildServer(world.root), "wiki_status", {
    stackId: world.stackId,
  });
  return envelope.structuredContent?.result as StatusView;
}

/** The pages `wiki_status` reports as orphaned. */
async function orphanedPages(world: HostWorld): Promise<readonly string[]> {
  return (await statusOf(world)).orphanedPages;
}

/**
 * The removals `wiki_status` publishes, and the count it reports beside them (S3).
 *
 * Both keys are read together: the list is CAPPED and the count is the true total, so a case that
 * asserted only the list would not be checking how many rows the ledger holds.
 *
 * @param world - The host and Stack to address.
 * @returns Every removal this Stack recorded, and its count.
 */
async function removals(
  world: HostWorld,
): Promise<{ readonly removed: readonly RemovedPage[]; readonly count: number }> {
  const status = await statusOf(world);
  return { removed: status.removedPages ?? [], count: status.removedCount ?? 0 };
}

/**
 * The ONE removal this Stack recorded for the page a case just retracted.
 *
 * Non-vacuity for the second compile's case: the idempotency pin is about a removal that really
 * happened, so the removal and its identity are asserted BEFORE anything is compiled again.
 *
 * @param world - The host and Stack to address.
 * @param identity - The source identity the retraction named.
 * @returns The removals the ledger held at that instant.
 */
async function oneRemovalOf(
  world: HostWorld,
  identity: string,
): Promise<readonly RemovedPage[]> {
  const first = await removals(world);
  expect(first.count).toBe(1);
  expect(first.removed.find((entry) => entry.slug === ALFA_SLUG)?.sourceIdentity).toBe(identity);
  return first.removed;
}

/**
 * Compile the same state AGAIN and assert it removes nothing further — the remove-once pin.
 *
 * Three effects, each read from a public surface, and each one a way the second run could lie:
 * (a) it reports no removal (the field is ABSENT, this result's word for "removed nothing");
 * (b) it deletes nothing further (the served page set is unchanged);
 * (c) it leaves exactly ONE ledger row for the slug — the count did not grow AND the row was not
 * rewritten. Both halves of (c) are needed: the ledger writes with `on conflict ... do update`, so
 * a second removal keeps the count at 1 while moving `removedAt`, which only the value exposes.
 *
 * @param world - The host and Stack to address.
 * @param recordedOnce - The removals recorded before the second run.
 * @param servedBefore - The slugs `/api/pages` served before the second run.
 */
async function expectNoSecondRemoval(
  world: HostWorld,
  recordedOnce: readonly RemovedPage[],
  servedBefore: readonly string[],
): Promise<void> {
  const again = await compileAgain(world);
  expect(again.orphanedPages).toBeUndefined();
  expect(again.errors).toEqual([]);
  expect(await servedSlugs(world)).toEqual(servedBefore);
  const second = await removals(world);
  process.stdout.write(
    `remove-once before=${JSON.stringify(recordedOnce)} after=${JSON.stringify(second.removed)}` +
      ` count=${second.count} served=${JSON.stringify(servedBefore)}\n`,
  );
  expect(second.count).toBe(1);
  // The row itself, entry for entry: `removedAt` is the member a rewrite would move.
  expect(second.removed).toEqual(recordedOnce);
  expect(second.removed.find((entry) => entry.slug === ALFA_SLUG)?.removedAt).toBe(
    recordedOnce.find((entry) => entry.slug === ALFA_SLUG)?.removedAt,
  );
}

/** The slugs `GET /api/pages` still serves, which is what a reader can still reach. */
async function servedSlugs(world: HostWorld): Promise<readonly string[]> {
  const res = await WIRE_FETCH(`${world.origin}/api/pages?stackId=${world.stackId}`);
  expect(res.status).toBe(200);
  const { pages = [] } = (await res.json()) as { pages?: readonly { slug?: string }[] };
  return pages.flatMap((page) => (page.slug === undefined ? [] : [String(page.slug)]));
}

/** The compile half of a `POST /api/compile` answer, narrowed to the members a run reports. */
interface CompileReport {
  readonly compiled: number;
  readonly skipped: number;
  readonly deleted: number;
  readonly orphanedPages?: readonly string[];
  readonly errors: readonly string[];
}

/**
 * Compile the same project a SECOND time through the compile route, and print what it reported.
 *
 * `POST /api/compile` is the surface a client uses to ask for a compile of the current state, and
 * the answer is the run's own report — the same `CompileResult` the retraction route settles the job
 * from, so the two cannot disagree about what a run removed.
 *
 * @param world - The host and Stack to address.
 * @returns The report the route answered with.
 */
async function compileAgain(world: HostWorld): Promise<CompileReport> {
  const res = await WIRE_FETCH(`${world.origin}/api/compile?stackId=${world.stackId}`, {
    method: "POST",
  });
  expect(res.status).toBe(200);
  const { compiled, skipped, deleted, orphanedPages, errors } = (await res.json()) as CompileReport;
  const report = { compiled, skipped, deleted, orphanedPages, errors };
  process.stdout.write(`second-compile ${JSON.stringify(report)}\n`);
  return report;
}

/**
 * Settle the job a `202` named, then PRINT its literal tuple before any assertion sees it.
 *
 * @param world - The host and Stack to address.
 * @param jobId - The identity the `202` answered with.
 * @returns The compile half as the public read last answered it.
 */
async function settledCompileOf(world: HostWorld, jobId: string): Promise<CompileReading> {
  const job = await settledJob(world, jobId);
  const compile = job["compile"] as CompileReading;
  process.stdout.write(
    `stage=${String(compile.stage)} status=${compile.status}` +
      ` message=${String(compile.message)} progress=${JSON.stringify(compile.progress)}\n`,
  );
  return compile;
}

/**
 * Ingest one source through the real endpoint, delete it, and settle the job the `DELETE` answered.
 *
 * The document row is SEEDED before the ingest, because the delete route resolves a source through
 * the graph dimension's `stack_documents` and this Stack runs the wiki dimension alone. Seeding it
 * is the harness's own probe (`seedDocumentRow`), which is the same row an ingest would leave.
 *
 * @param world - The host and Stack to address.
 * @param file - The scratch file's basename, sent to both requests.
 * @param compile - Whether the ingest compiles; see {@link ingest}.
 * @returns The compile half of the settled job, printed on the way.
 */
async function deleteAndSettle(
  world: HostWorld,
  file: string,
  compile: boolean,
): Promise<CompileReading> {
  const identity = path.join(world.root, file);
  await seedDocumentRow(identity, `hash-${file}`);
  await ingest(world, file, compile);
  const removal = await deleteSource(world, identity);
  expect(removal.status).toBe(202);
  return await settledCompileOf(world, String(removal.body["jobId"]));
}

describe("the terminal state of the compile a DELETE enqueues (S3, S5)", () => {
  it("names the page the run removed, and reports a stage the run reached", async () => {
    const world = await bootWorld();
    const compile = await deleteAndSettle(world, ALFA_FILE, true);
    // A (S5): the page derived from the retracted identity is REMOVED, so no surface reports it as
    // a marked page any more — the list this file used to require it in is now the wrong list.
    expect(await orphanedPages(world)).not.toContain(ALFA_SLUG);
    // The whole terminal tuple, EXACT — the same contract case 2 pins for its own sentence. The
    // message can only be this one if the run really removed this page, so the value pins both the
    // derivation and the page set; `progress` is null because a run reports counts, not a ratio.
    expect(compile.status).toBe("succeeded");
    expect(compile.message).toBe(
      "Removed 1 page whose last owner was deleted: alfa.md.",
    );
    expect(compile.progress).toBeNull();
    // B (S5): the terminal tuple describes what the run did.
    // (a) `detect_changes` is the stage the job was CREATED with, never one it stopped at.
    expect(compile.stage).not.toBe("detect_changes");
    // (b) a run that removed a page names that page, so it cannot answer with the unconditional
    // sentence a run that removed none answers with.
    expect(compile.message).not.toBe(UNCONDITIONAL_CLAIM);
    expect(compile.message).toContain(ALFA_SLUG);
  });

  it("does not remove the same page twice when the same state is compiled again", async () => {
    const world = await bootWorld();
    // TWO pages: alfa is the one the retraction takes, beta the SURVIVOR. Without a survivor the
    // served page set would be empty before the second run and "nothing further was deleted"
    // could not be observed at all.
    await ingest(world, BETA_FILE, true);
    // The removal itself, through the real retraction route: one page, one ledger row.
    const compile = await deleteAndSettle(world, ALFA_FILE, true);
    expect(compile.message).toBe(`Removed 1 page whose last owner was deleted: ${ALFA_FILE}.`);
    const recordedOnce = await oneRemovalOf(world, path.join(world.root, ALFA_FILE));
    // The survivor is still served and the removed page is not: the non-vacuity half.
    const servedBefore = await servedSlugs(world);
    expect(servedBefore).toEqual([BETA_SLUG]);
    await expectNoSecondRemoval(world, recordedOnce, servedBefore);
  });

  it("claims no reconciliation when the run found nothing to reconcile", async () => {
    const world = await bootWorld();
    // The incident's own shape (S1): a source that was never compiled has no `source_compile_state`
    // row, so its removal leaves `buckets.deleted` empty and the run reaches
    // `finalizeNothingToCompile` having marked nothing.
    const compile = await deleteAndSettle(world, BETA_FILE, false);
    // The A half is EMPTY here on the same public read the first case uses: nothing was marked, so
    // there is no page for the run to have reconciled.
    expect(await orphanedPages(world)).toEqual([]);
    expect(compile.status).toBe("succeeded");
    // The word may not appear: nothing was reconciled, so no sentence may say it was.
    expect(compile.message).not.toContain("Reconciled");
    expect(compile.message).toBe(NOTHING_RECONCILED);
  });
});
