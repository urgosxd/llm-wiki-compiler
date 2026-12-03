/**
 * @file packages/api/src/host/api-source-retraction-document-id-marks.test.ts
 * @description `odd/tasks/by-id-delete-marks-ledger.md`, T1 (S6, S7, S8): what the row-scoped
 * by-id delete leaves in the wiki ledger, and what it discloses when it cannot mark.
 *
 * ## These are REGRESSION PINS, not the RED the feature document predicts
 *
 * The feature document (S1) claims the by-id form deletes the `stack_documents` row and leaves the
 * ledger clean, so detection finds an empty deleted bucket and the page keeps serving. The source at
 * this commit says the opposite: `api-source-retraction.ts:456` makes the row-scoped removal the
 * exception (`rowsForPath > 1`), so a sole row on its `storage_path` takes the else-branch at
 * `:483-490` and `markSourceRetracted` IS called. The "retraction mark is not touched" sentence is
 * the comment on the OTHER branch (`:477-481`), the shared-path case, which also discloses
 * `notCleaned`. So no RED is observable here and none is fabricated: both cases assert behaviour
 * that already holds, and they fail the day it stops holding.
 *
 * ## Why every read is a public one
 *
 * The listing is `GET /stacks/:stackId/sources`, the surface that publishes the `documentId` this
 * form consumes; the page is `wiki_status`'s `orphanedPages` and `/api/pages`, the surfaces that say
 * a page lost its last owner and that it is still served; the job is the route a poller uses. The
 * two seeded facts (a `stack_documents` row and, in the shared case, the ledger row count) are the
 * SETUP an ingest leaves, not the claim: nothing here asserts against `wiki.pages` or a store the
 * product does not read.
 *
 * ## Why the literals are printed
 *
 * `stubOwnerClosureProvider` replaces `console.log` with a no-op, so a compile's chatter would bury
 * evidence printed with it. The tuples and bodies go to `process.stdout` directly, which is what
 * `BY-ID-MARKS-LEDGER.log` quotes.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { CompileDimensionState, IngestJob } from "@repo/wiki/job-types";
import { sourceRetractionState } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  documentsFor,
  seedDocumentRow,
  startRetractionHost,
  withDatabase,
  type HostWorld,
  type WireAnswer,
} from "./retraction-harness.js";
import { extractedHashCount } from "./chunk-ledger-probe.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";
import { buildServer, callTool } from "../../../../test/fixtures/mcp-test-env.js";

vi.hoisted(() => {
  // The wiki dimension alone: the document row this route resolves is seeded by the harness, so no
  // graph extraction is crossed at all and nothing here reaches a provider.
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any provider double replaces the global (see the harness). */
const WIRE_FETCH = globalThis.fetch;

/** The one source file this scratch project holds, and the concept answer keyed on its body. */
const FILE = "gamma.md";
const FILE_BODY = "El auditor revisa la norma GAMMA y cita el informe del trimestre.\n";

/** The slug of the concept page derived from that source's extraction answer. */
const SLUG = "gamma";

/** How long a case waits for the reconciliation job, and how often it asks. */
const JOB_WAIT_MS = 30_000;
const POLL_MS = 50;

/** The sentence a run that marked no page answers with, which a marking run may not emit. */
const UNCONDITIONAL_CLAIM = "Reconciled the wiki after the source was deleted.";

/** One entry `GET /stacks/:stackId/sources` publishes. */
interface SourceEntry {
  readonly documentId: string;
  readonly storagePath: string;
  readonly sourceIdentity: string | null;
  readonly state: string | null;
}

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("api-source-retraction-document-id-marks");

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupRetractionHosts();
});

/**
 * Boot a host over a scratch project holding the one source, with the compile's provider doubled.
 *
 * @param prefix - Distinguishes this case's scratch dirs from a neighbour's.
 * @returns The origin, the Stack and the scratch root the source lives in.
 */
async function bootWorld(prefix: string): Promise<HostWorld> {
  stubOwnerClosureProvider(() => conceptResponse("Gamma"));
  return await startRetractionHost(prefix, async (root) => {
    await writeFile(path.join(root, FILE), FILE_BODY, "utf-8");
  });
}

/**
 * Ingest the source through the real endpoint, compiled.
 *
 * Compiled is the point: a source that never compiled has no `wiki.source_compile_state` row, so its
 * removal would detect no change and there would be no page to lose an owner.
 *
 * @param world - The host and Stack to address.
 * @param source - The absolute path the scratch project holds.
 */
async function ingest(world: HostWorld, source: string): Promise<void> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source, compile: true }),
  });
  expect(res.status).toBe(200);
}

/**
 * Settle the job a `202` named through the public read, and PRINT its terminal tuple.
 *
 * @param world - The host and Stack to address.
 * @param jobId - The identity the `202` answered with.
 * @returns The compile half as the public read last answered it.
 */
async function settledCompile(world: HostWorld, jobId: string): Promise<CompileDimensionState> {
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const res = await WIRE_FETCH(
      `${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`,
    );
    const job = (await res.json()) as IngestJob;
    if (isSettled(job) || Date.now() > deadline) {
      const { compile } = job;
      process.stdout.write(
        `stage=${String(compile.stage)} status=${compile.status}` +
          ` message=${String(compile.message)} progress=${JSON.stringify(compile.progress)}\n`,
      );
      return compile;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** Print what the request answered, verbatim, before any assertion reads it. */
function printAnswer(label: string, answer: WireAnswer): void {
  process.stdout.write(`${label} status=${answer.status} body=${JSON.stringify(answer.body)}\n`);
}

/**
 * The four surfaces a pin reads, taken in ONE round so that both cases measure the same things and
 * neither can quietly read a fifth one to make its claim.
 */
interface Surfaces {
  /** `GET /stacks/:stackId/sources`, narrowed to the one `storage_path` the case is about. */
  readonly listing: readonly SourceEntry[];
  /** The wiki dimension's own record for that same path, read through the store the route writes. */
  readonly ledger: string;
  /** The pages `wiki_status` reports as orphaned, called as the registered MCP tool. */
  readonly orphaned: readonly string[];
  /** The slugs `/api/pages` still serves, which is what a reader can still reach. */
  readonly slugs: readonly string[];
}

/**
 * Read every published surface one case needs, for ONE `storage_path`.
 *
 * @param world - The host and Stack to address.
 * @param identity - The absolute path this case deleted a row on.
 * @returns The listing, the ledger state, the orphaned pages and the served slugs.
 */
async function readSurfaces(world: HostWorld, identity: string): Promise<Surfaces> {
  const envelope = await callTool(buildServer(world.root), "wiki_status", {
    stackId: world.stackId,
  });
  const status = envelope.structuredContent?.result as { orphanedPages: readonly string[] };
  const pagesAnswer = await WIRE_FETCH(`${world.origin}/api/pages?stackId=${world.stackId}`);
  const { pages = [] } = (await pagesAnswer.json()) as {
    pages?: readonly { slug?: string }[];
  };
  const listingAnswer = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/sources`);
  const { sources } = (await listingAnswer.json()) as { sources: readonly SourceEntry[] };
  return {
    listing: sources.filter((entry) => entry.storagePath === identity),
    ledger: await withDatabase((db) => sourceRetractionState(db, world.stackId, identity)),
    orphaned: status.orphanedPages,
    slugs: pages.flatMap((page) => (page.slug === undefined ? [] : [String(page.slug)])),
  };
}

/**
 * The `notCleaned` entry a shared-path removal must carry: the table, the key it is keyed by, the
 * real number of ledger rows left in place and the reason they could not be separated.
 *
 * Spelled out locally because the sibling suite that owns the same shape is already over the file
 * budget; the values are the route's own, quoted so a change to the disclosure fails here.
 *
 * @param source - The shared `storage_path`, which is the ledger's `source` column value.
 * @param rows - How many ledger rows the removal left in place for that `(stack, source)`.
 */
function uncleanedLedger(
  source: string,
  rows: number,
): { table: string; source: string; rows: number; reason: string } {
  return {
    table: "wiki.kg_extracted_chunks",
    source,
    rows,
    reason:
      "the chunk ledger is keyed by (stack_id, source, content_hash) and carries no document row " +
      "id, so the marks of one row cannot be separated from the surviving row's; they are left in " +
      "place",
  };
}

describe("the id form's ledger mark, when it names the ONLY row on the path (S6, S8)", () => {
  it("marks the source retracted and lets detection orphan the page it alone owned", async () => {
    const world = await bootWorld("by-id-marks-sole-");
    const identity = path.join(world.root, FILE);
    const id = await seedDocumentRow(identity, "hash-gamma-sole");
    await ingest(world, identity);
    // Non-vacuity: the page exists, is served, and is NOT orphaned before the removal.
    const before = await readSurfaces(world, identity);
    expect(before.slugs).toContain(SLUG);
    expect(before.orphaned).not.toContain(SLUG);

    const answer = await deleteSource(world, id);

    printAnswer("case-1-delete", answer);
    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ deleted: id, jobId: expect.any(String) });
    const compile = await settledCompile(world, String(answer.body["jobId"]));
    const after = await readSurfaces(world, identity);
    process.stdout.write(
      `case-1-marks listing=${JSON.stringify(after.listing)} ledger=${after.ledger}` +
        ` orphanedPages=${JSON.stringify(after.orphaned)}` +
        ` pageSlugs=${JSON.stringify(after.slugs)}\n`,
    );
    // The listing the client addresses no longer offers this identity...
    expect(after.listing).toEqual([]);
    // ...because the ledger mark the LOCATOR form writes was written by the id form too.
    expect(after.ledger).toBe("retracted");
    // The derived page lost its last owner: reported orphaned, still served (mark, never delete).
    expect(after.orphaned).toContain(SLUG);
    expect(after.slugs).toContain(SLUG);
    // The terminal tuple, EXACT — the same contract the reconciliation-claim suite pins.
    expect(compile.status).toBe("succeeded");
    expect(compile.message).toBe(
      `Reconciled the wiki after the source was deleted: orphaned ${SLUG}.md.`,
    );
    expect(compile.progress).toBeNull();
    expect(compile.stage).not.toBe("detect_changes");
    expect(compile.message).not.toBe(UNCONDITIONAL_CLAIM);
  });
});

describe("the id form's disclosure, when a sibling still holds the path (S7, S8)", () => {
  it("keeps the survivor live and addressable, and discloses that nothing was marked", async () => {
    const world = await bootWorld("by-id-marks-shared-");
    const identity = path.join(world.root, FILE);
    const survivorId = await seedDocumentRow(identity, "hash-gamma-first");
    await ingest(world, identity);
    // The SECOND row is what makes the path un-narrowable; the ingest wrote none of it.
    const removedId = await seedDocumentRow(identity, "hash-gamma-second");
    expect(await documentsFor(identity)).toBe(2);
    const ledgerRows = await extractedHashCount(world.stackId, identity);

    const answer = await deleteSource(world, removedId);

    printAnswer("case-2-delete", answer);
    expect(answer.status).toBe(202);
    // A value, not prose: the table, the shared source and the real count left in place.
    expect(answer.body).toEqual({
      deleted: removedId,
      jobId: expect.any(String),
      notCleaned: [uncleanedLedger(identity, ledgerRows)],
    });
    await settledCompile(world, String(answer.body["jobId"]));
    const after = await readSurfaces(world, identity);
    process.stdout.write(
      `case-2-marks orphanedPages=${JSON.stringify(after.orphaned)}` +
        ` pageSlugs=${JSON.stringify(after.slugs)}` +
        ` listing=${JSON.stringify(after.listing)} ledger=${after.ledger}\n`,
    );
    // The survivor's page is NOT orphaned, and the page is still served.
    expect(after.orphaned).not.toContain(SLUG);
    expect(after.slugs).toContain(SLUG);
    // Still live and still addressable: the listing publishes the id it kept, and the id works.
    expect(after.listing).toEqual([
      { documentId: survivorId, storagePath: identity, sourceIdentity: identity, state: "live" },
    ]);
    expect(after.ledger).toBe("ingested");
    const survivor = await deleteSource(world, survivorId);
    printAnswer("case-2-survivor-delete", survivor);
    expect(survivor.status).toBe(202);
    expect(survivor.body).toEqual({ deleted: survivorId, jobId: expect.any(String) });
  });
});
