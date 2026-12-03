/**
 * @file packages/api/src/host/api-source-retraction-document-id-marks.test.ts
 * @description `odd/tasks/by-id-delete-marks-ledger.md`, T1 (S6, S7, S8): what the row-scoped
 * by-id delete leaves in the wiki ledger, and what it discloses when it cannot mark.
 *
 * ## What these pins assert, after the retraction decision (S1, S2, S3)
 *
 * Both cases drive the row-scoped by-id delete, which makes the removal the exception
 * (`api-source-retraction.ts:456`, `rowsForPath > 1`); a sole row on its `storage_path` takes the
 * else-branch at `:483-490`, so `markSourceRetracted` IS called and a compile reconciles the wiki.
 * The page that sole row owned is now DELETED and the deletion is RECORDED, so case 1 asserts the
 * removal and the record it leaves, and case 2 asserts the survivor stays byte-identical and
 * records nothing. Reads are the published ones only: `wiki_status` (`orphanedPages`,
 * `removedPages`, `removedCount`), `/api/pages`, `read_page` and the job route. The two seeded
 * facts (a `stack_documents` row and, in the shared case, the ledger row count) are the SETUP an
 * ingest leaves, not the claim.
 *
 * ## Why the literals are printed
 *
 * `stubOwnerClosureProvider` no-ops `console.log`, so the tuples and bodies go to `process.stdout`,
 * which is what `RETRACTION-DELETES-PAGES.log` quotes.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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

/** One removal `wiki_status` publishes (S3): what vanished, whose it was, and when. */
interface RemovedPage {
  readonly slug: string;
  readonly sourceIdentity: string | null;
  readonly removedAt: string;
}

/** The artifact a compile writes for the one page this file is about. */
const ARTIFACT = path.join("wiki", "concepts", `${SLUG}.md`);
/**
 * The surfaces a pin reads in ONE round, so neither case can quietly read a fifth to make its claim.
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
  /** The removals `wiki_status` publishes (S3), and the count it reports beside them. */
  readonly removed: readonly RemovedPage[];
  readonly removedCount: number;
  /** `wiki.pages` rows the Stack holds: the count a removal must move by one. */
  readonly pageRows: number;
  /** Whether the page's `.md` artifact is on disk, checked rather than assumed. */
  readonly artifact: boolean;
}

/**
 * How many `wiki.pages` rows the Stack holds: read raw because NO public surface counts rows for a
 * page that is gone, `/api/pages` being the surface that lists the survivors.
 */
async function pageRowCount(stackId: string): Promise<number> {
  return await withDatabase(async (db) => {
    const rows = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from wiki.pages where stack_id = ${stackId}`,
    );
    return rows[0]?.n ?? 0;
  });
}

/**
 * Plant a leftover `.md` artifact for a page whose authority is its ROW.
 *
 * A Stack-backed compile writes no artifact, so the artifact half of a removal has no natural
 * reproduction there — and `false` before plus `false` after proves nothing at all. This plants
 * the state a project migrated off the file backend is really in: a row for the page, and the old
 * file still on disk. That file is exactly what `unlinkRemovedArtifacts` exists to remove, so
 * planting it makes the assertion discriminating (`true` → `false`) instead of vacuous.
 *
 * @param target - Absolute artifact path to create under the scratch root.
 */
async function plantLeftoverArtifact(target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    "---\ntitle: Gamma\n---\n\nLeftover artifact: a page whose row is the authority.\n",
  );
}

/** Whether a path exists, as a check rather than an assumption. */
const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,  );

/** What `read_page` answers for the one slug; a miss is that tool's own rejection naming it. */
async function readPageAnswer(world: HostWorld): Promise<{ served: boolean; body: string | null }> {
  try {
    const envelope = await callTool(buildServer(world.root), "read_page", {
      slug: SLUG,
      stackId: world.stackId,
    });
    const page = envelope.structuredContent?.result as { body?: string } | null;
    return { served: true, body: page?.body ?? null };
  } catch {
    return { served: false, body: null };
  }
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
  const status = envelope.structuredContent?.result as {
    orphanedPages: readonly string[];
    removedPages?: readonly RemovedPage[];
    removedCount?: number;
  };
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
    removed: status.removedPages ?? [],
    removedCount: status.removedCount ?? 0,
    pageRows: await pageRowCount(world.stackId),
    artifact: await exists(path.join(world.root, ARTIFACT)),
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

describe("the id form's ledger, when it names the ONLY row on the path (S1, S3, S8)", () => {
  it("deletes the page the source alone owned and leaves a record of the removal", async () => {
    const world = await bootWorld("by-id-marks-sole-");
    const identity = path.join(world.root, FILE);
    const id = await seedDocumentRow(identity, "hash-gamma-sole");
    await ingest(world, identity);
    // The leftover artifact, planted AFTER the ingest so nothing but the removal can take it away:
    // it is what makes "the artifact is gone" a measurement here rather than a guarded constant.
    await plantLeftoverArtifact(path.join(world.root, ARTIFACT));
    // Non-vacuity: the page exists, is served, is NOT orphaned, is NOT yet recorded as removed, and
    // its artifact is on disk.
    const before = await readSurfaces(world, identity);
    expect(before.slugs).toContain(SLUG);
    expect(before.orphaned).not.toContain(SLUG);
    expect(before.removedCount).toBe(0);
    expect(before.artifact).toBe(true);
    const answer = await deleteSource(world, id);
    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ deleted: id, jobId: expect.any(String) });
    const compile = await settledCompile(world, String(answer.body["jobId"]));
    const after = await readSurfaces(world, identity);
    const evidence = { listing: after.listing, ledger: after.ledger, orphaned: after.orphaned,
      slugs: after.slugs, pageRows: [before.pageRows, after.pageRows],
      artifact: [before.artifact, after.artifact], removed: after.removed,
      removedCount: after.removedCount, readPage: await readPageAnswer(world) };
    process.stdout.write(`case-1-removes ${JSON.stringify(evidence)}\n`);
    // The identity leaves the listing (its mark was written), and so does the PAGE — S1's removal in
    // both halves: the row count here, and the artifact below, which is the planted leftover. Both
    // halves are measured: the row from 1 to 0, the file from present to absent.
    expect(after.listing).toEqual([]);
    expect(after.ledger).toBe("retracted");
    expect(after.slugs).not.toContain(SLUG);
    expect(after.orphaned).not.toContain(SLUG);
    expect(after.pageRows).toBe(before.pageRows - 1);
    expect(after.artifact).toBe(false);
    // S3: the removal is RECORDED, with the identity that took it, on the status read itself.
    expect(after.removedCount).toBeGreaterThanOrEqual(1);
    expect(after.removed.find((entry) => entry.slug === SLUG)?.sourceIdentity).toBe(identity);
    expect(after.removed.find((entry) => entry.slug === SLUG)?.removedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    // The terminal tuple, EXACT — and it names the REMOVAL, not a mark.
    expect(compile.status).toBe("succeeded");
    expect(compile.message).toBe(`Removed 1 page whose last owner was deleted: ${SLUG}.md.`);
    expect(compile.progress).toBeNull();
    expect(compile.stage).not.toBe("detect_changes");
  });
});

describe("the removal record's other half (S3): never compiled is not never removed", () => {
  it("leaves the removal count alone when the retracted source compiled no page", async () => {
    const world = await bootWorld("by-id-marks-never-");
    const identity = path.join(world.root, FILE);
    const id = await seedDocumentRow(identity, "hash-gamma-never");
    // NO ingest at all: this Stack never compiled this source, so it holds no page to lose — which
    // is the half the record must tell apart from a removal.
    const before = await readSurfaces(world, identity);
    expect(before.slugs).toEqual([]);
    expect(before.removedCount).toBe(0);

    const answer = await deleteSource(world, id);

    expect(answer.status).toBe(202);
    await settledCompile(world, String(answer.body["jobId"]));
    const after = await readSurfaces(world, identity);
    // A page that never existed and a page removed with its source must not look identical, so
    // the record the FIRST case reads must stay empty here rather than gain an entry.
    expect(after.removed).toEqual([]);
    expect(after.removedCount).toBe(before.removedCount);
    expect(after.listing).toEqual([]);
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
    // The survivor's served bytes BEFORE the neighbour's removal, on the read a client uses.
    const before = await readSurfaces(world, identity);
    const beforeBytes = await readPageAnswer(world);
    expect(beforeBytes).toEqual({ served: true, body: expect.any(String) });

    const answer = await deleteSource(world, removedId);
    expect(answer.status).toBe(202);
    // A value, not prose: the table, the shared source and the real count left in place.
    expect(answer.body).toEqual({ deleted: removedId, jobId: expect.any(String),
      notCleaned: [uncleanedLedger(identity, ledgerRows)] });
    await settledCompile(world, String(answer.body["jobId"]));
    const after = await readSurfaces(world, identity);
    const evidence = { orphaned: after.orphaned, slugs: after.slugs, listing: after.listing,
      ledger: after.ledger, pageRows: [before.pageRows, after.pageRows], removed: after.removed,
      removedCount: after.removedCount };
    process.stdout.write(`case-2-marks ${JSON.stringify(evidence)}\n`);
    // S2: the survivor's page is NOT orphaned, still served and byte-identical; not deleted
    // either, since the row survived and nothing was recorded as removed.
    expect(after.orphaned).not.toContain(SLUG);
    expect(after.slugs).toContain(SLUG);
    expect(await readPageAnswer(world)).toEqual(beforeBytes);
    expect(after.pageRows).toBe(before.pageRows);
    expect(after.removed).toEqual([]);
    expect(after.removedCount).toBe(0);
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
