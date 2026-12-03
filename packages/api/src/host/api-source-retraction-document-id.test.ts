/**
 * @file packages/api/src/host/api-source-retraction-document-id.test.ts
 * @description `odd/tasks/delete-source-by-document-id.md` (S1, S2, S3, S4): the retraction route
 * accepts a `storage_path` OR a `stack_documents.id`, both over the bound listener.
 *
 * ## Why the id form is not a convenience
 *
 * `storage_path` carries no unique constraint, so one identity can name two document rows and the
 * locator form refuses them with `409 ambiguous_source`. Until now that refusal was a dead end: its
 * own message recommends deleting them "one at a time by document id" and no request could name a
 * document id at all. The last describe block here is that remedy, performed.
 *
 * ## Why every case pins the status, the whole body AND the stored rows
 *
 * "It answered 202" is compatible with "it deleted the wrong row" and with "it deleted both", so a
 * success case reads the rows back and a refusal case reads the rows and the job count before and
 * after (`expectRefusal` does that trio in one assertion). The survivor of a shared-path removal is
 * read back through the public listing, which is the surface that publishes the `documentId` this
 * form consumes: an id no read hands out would not be addressable by a client.
 *
 * ## Why each case OWNS its identity, and why nothing counts the whole Stack
 *
 * `useStackEnv` fixes ONE Stack for the file, so rows and wiki-ledger marks outlive the case that
 * wrote them. A case sharing an identity with its neighbour would measure the neighbour's residue,
 * and one asserting a Stack-wide count would fail for a reason that has nothing to do with the rule
 * it names. Every case therefore declares its own paths and asserts against those paths only.
 *
 * ## Why the wiki ledger is written through its own store here
 *
 * The `404` carries the wiki dimension's state (`ingested`/`retracted`/`absent`), and that state only
 * exists for a source the wiki dimension actually ingested. Rather than stand up the whole ingest
 * flow to move one flag, the arrangement calls the store the product itself calls — the same two
 * functions `api-retraction.ts` uses — so the state under test is the real one and no raw SQL
 * invents a row shape.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  markSourceRetracted,
  saveSourceDocument,
  sourceRetractionState,
} from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  documentsFor,
  expectRefusal,
  seedDocumentRow,
  startRetractionHost,
  storedRowCounts,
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

useStackEnv("api-source-retraction-document-id");

/**
 * A `storage_path` that is byte-for-byte a canonical uuid.
 *
 * Not a curiosity: `source_identity` is written VERBATIM by the compiler's ingest, and nothing on
 * that path demands a separator, so a source whose stored path is a bare uuid exists. That is why a
 * uuid-shaped segment still has to fall back to the locator after the id lookup misses.
 */
const UUID_SHAPED_PATH = "b1c2d3e4-0000-4000-8000-00000000000a";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupRetractionHosts();
});

/** Record that the wiki dimension ingested this source, which is what gives it a state to report. */
async function seedLedger(world: HostWorld, identity: string): Promise<void> {
  await withDatabase((db) =>
    saveSourceDocument(db, world.stackId, {
      title: "A source the wiki dimension knows",
      document: "# A source the wiki dimension knows\n\nbody",
      source: identity,
    }),
  );
}

/**
 * Record chunk hashes as already extracted for one source, as a real ingest leaves them.
 *
 * `wiki.kg_extracted_chunks` has no public read by design, so a case about the CACHE asserts it
 * through `extractedHashCount`, the probe the removal-auth suites already use.
 *
 * @param world - The host and Stack the rows belong to.
 * @param identity - Source identity the ledger is keyed by, which is a row's `storage_path`.
 */
async function seedExtractedHashes(world: HostWorld, identity: string): Promise<void> {
  await withDatabase(async (db) => {
    for (const contentHash of ["chunk-hash-one", "chunk-hash-two"]) {
      await db.execute(sql`
        insert into wiki.kg_extracted_chunks (stack_id, source, content_hash)
        values (${world.stackId}, ${identity}, ${contentHash})
      `);
    }
  });
}

/**
 * The `notCleaned` entry a shared-path removal must carry: the table, the key it is keyed by, the real
 * number of ledger rows left in place and the reason they could not be separated.
 *
 * Spelled out here rather than inlined so both shared-path cases assert the same value, and so a
 * change to the disclosure is a change in one place with a failing test behind it.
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

/**
 * The arrangement both ledger cases share: a live source, two recorded chunk hashes, and the cache
 * read BEFORE the removal.
 *
 * The pre-removal read is the non-vacuity assertion: an unchanged count afterwards cannot then be an
 * unbound read, or a cache that was never there. The provider double answers the reconciliation
 * compile a live source earns, so no case reaches a real endpoint.
 *
 * @param prefix - Distinguishes this case's scratch dirs from a neighbour's.
 * @param identity - The `storage_path` the source and its chunk hashes are seeded under.
 * @param label - Title the double answers for that compile.
 * @returns The host and Stack, with the ledger already holding two rows for the identity.
 */
async function startLedgerWorld(
  prefix: string,
  identity: string,
  label: string,
): Promise<HostWorld> {
  stubOwnerClosureProvider(() => conceptResponse(label));
  const world = await startRetractionHost(prefix);
  await seedLedger(world, identity);
  await seedExtractedHashes(world, identity);
  expect(await extractedHashCount(world.stackId, identity)).toBe(2);
  return world;
}

/**
 * Assert every observable effect of removing ONE row from a path that still holds another.
 *
 * Both shared-path cases end here: the `202` echoes the id the caller named, its body discloses the
 * ledger rows it deliberately left in place — table, shared source and the real count — and the
 * sibling row is still stored and still published under the id it kept.
 *
 * @param answer - What the request answered.
 * @param world - The host and Stack to address.
 * @param identity - The `storage_path` the two rows shared.
 * @param removedId - The `stack_documents.id` the request named.
 * @param survivorId - The sibling's `stack_documents.id`, which must still be addressable.
 * @param rows - How many ledger rows the answer must report as left in place.
 */
async function expectSiblingSurvives(
  answer: WireAnswer,
  world: HostWorld,
  identity: string,
  removedId: string,
  survivorId: string,
  rows: number,
): Promise<void> {
  expect(answer.status).toBe(202);
  expect(answer.body).toEqual({
    deleted: removedId,
    jobId: expect.any(String),
    notCleaned: [uncleanedLedger(identity, rows)],
  });
  expect(await documentsFor(identity)).toBe(1);
  await expectSurvivor(world, identity, survivorId);
}

/** The `404` sentence a state earns, spelled out so a case pins the split rather than a prefix. */
function notFoundMessage(world: HostWorld, identity: string, clause: string): string {
  return (
    `Stack ${world.stackId} holds no source with the identity ${identity}, ` +
    `so there is nothing to delete: ${clause}.`
  );
}

/** Send one removal that must be refused `404 source_not_found` with this state's clause. */
async function expectNotFound(
  world: HostWorld,
  identity: string,
  clause: string,
): Promise<void> {
  const before = await storedRowCounts();
  const answer = await deleteSource(world, identity);
  await expectRefusal(answer, 404, "source_not_found", before);
  expect(answer.body).toEqual({
    error: { code: "source_not_found", message: notFoundMessage(world, identity, clause) },
  });
}

/**
 * The job a 202 named, followed through the READ a poller uses until both halves stop moving.
 *
 * The public read rather than the store: this suite's claim is about what a client can do with the
 * answer it was handed, and a job id that no route can resolve is a promise nothing can keep.
 */
async function settledJob(world: HostWorld, jobId: string): Promise<IngestJob> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const res = await fetch(`${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`);
    const job = (await res.json()) as IngestJob;
    if (isSettled(job) || Date.now() > deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** What `GET /stacks/:stackId/sources` publishes for this Stack, in the order it gives it. */
async function listed(
  world: HostWorld,
): Promise<{ documentId: string; storagePath: string }[]> {
  const res = await fetch(`${world.origin}/stacks/${world.stackId}/sources`);
  const body = (await res.json()) as { sources: { documentId: string; storagePath: string }[] };
  return body.sources;
}

/** This Stack's published entries for ONE path, so a neighbour's rows cannot colour the answer. */
function entriesFor(
  rows: { documentId: string; storagePath: string }[],
  identity: string,
): { documentId: string; storagePath: string }[] {
  return rows.filter((row) => row.storagePath === identity);
}

/** The wiki dimension's state for one identity, read through its own store. */
async function ledgerState(world: HostWorld, identity: string): Promise<string> {
  return withDatabase((db) => sourceRetractionState(db, world.stackId, identity));
}

/**
 * Seed ONE row under a fresh identity, start its host, and remove it by a SPELLING of that row.
 *
 * Two cases differ only in how they spell the one thing they name — its stored path (uuid-shaped, so
 * the id lookup misses first) and its id in upper case — so the arrangement and the three observable
 * effects of a successful removal live here once: the status, the whole body and the row count.
 *
 * @param prefix - Distinguishes this case's scratch dirs from a neighbour's.
 * @param identity - The `storage_path` the one row is seeded under.
 * @param hash - Content hash for the row, unique per Stack.
 * @param locatorOf - The spelling to DELETE by, derived from the row's own id.
 * @returns The id Postgres gave that row.
 */
async function removeSoleRowBySpelling(
  prefix: string,
  identity: string,
  hash: string,
  locatorOf: (rowId: string) => string,
): Promise<string> {
  const rowId = await seedDocumentRow(identity, hash);
  const world = await startRetractionHost(prefix);
  const locator = locatorOf(rowId);
  const answer = await deleteSource(world, locator);
  expect(answer.status).toBe(202);
  expect(answer.body).toEqual({ deleted: locator, jobId: expect.any(String) });
  expect(await documentsFor(identity)).toBe(0);
  return rowId;
}

/**
 * Assert every observable effect of removing a source's LAST row.
 *
 * Both forms end here when the row is the only one the path holds, and they must end identically:
 * the 202 echoes what the caller named, the row is gone, the wiki ledger marks the source retracted
 * rather than never-ingested, and the job the answer named resolves and settles naming the SOURCE.
 *
 * @param answer - What the request answered.
 * @param identity - The `storage_path` the removed row was stored under.
 * @param locator - The value the request named, which the body must echo verbatim.
 * @param world - The host and Stack to address.
 */
async function expectSoleRowRemoved(
  answer: WireAnswer,
  identity: string,
  locator: string,
  world: HostWorld,
): Promise<void> {
  expect(answer.status).toBe(202);
  expect(answer.body).toEqual({ deleted: locator, jobId: expect.any(String) });
  expect(await documentsFor(identity)).toBe(0);
  expect(await ledgerState(world, identity)).toBe("retracted");
  expect((await settledJob(world, String(answer.body["jobId"])))?.source).toBe(identity);
}

describe("the locator form, which keeps its meaning (S1)", () => {
  it("deletes the row its storage_path names and retracts the source", async () => {
    const identity = "notes/locator-form.md";
    await seedDocumentRow(identity, "hash-locator-form");
    const world = await startRetractionHost("e-id-locator-");
    await seedLedger(world, identity);

    const answer = await deleteSource(world, identity);

    await expectSoleRowRemoved(answer, identity, identity, world);
    // The published row went with the delete, so no read still advertises an id that names nothing.
    expect(entriesFor(await listed(world), identity)).toEqual([]);
  });

  it("still resolves a storage_path that is itself uuid-shaped", async () => {
    // Nothing ever holds that string as an id, so the id lookup misses and the locator resolves it —
    // exactly as it did before this form existed.
    const rowId = await removeSoleRowBySpelling(
      "e-id-uuid-path-",
      UUID_SHAPED_PATH,
      "hash-uuid-shaped-path",
      () => UUID_SHAPED_PATH,
    );

    expect(rowId).not.toBe(UUID_SHAPED_PATH);
  });
});

describe("a locator that resolves to nothing, and the state it names (S2)", () => {
  it("answers 404 with the absent clause for a source the Stack never held", async () => {
    await seedDocumentRow("notes/absent-survivor.md", "hash-absent-survivor");
    const world = await startRetractionHost("e-id-absent-");

    await expectNotFound(world, "notes/never-ingested.md", "it was never ingested");

    // The seeded neighbour is still there: a zero is never mistaken for an unbound read.
    expect(await documentsFor("notes/absent-survivor.md")).toBe(1);
  });

  it("answers 404 with the retracted clause for a source this Stack already retracted", async () => {
    const identity = "notes/already-retracted.md";
    const world = await startRetractionHost("e-id-retracted-");
    await seedLedger(world, identity);
    await withDatabase((db) => markSourceRetracted(db, world.stackId, identity));

    await expectNotFound(world, identity, "it was already retracted from this Stack");

    expect(await ledgerState(world, identity)).toBe("retracted");
  });

  it("answers 404 with the ingested clause for a source with no document row", async () => {
    const identity = "notes/ledger-only.md";
    const world = await startRetractionHost("e-id-ingested-");
    await seedLedger(world, identity);

    await expectNotFound(
      world,
      identity,
      "this Stack's wiki ledger still holds it as ingested and no document row names it",
    );

    expect(await ledgerState(world, identity)).toBe("ingested");
  });
});

describe("the document-id form (S1)", () => {
  it("deletes the one row its id names", async () => {
    const identity = "notes/by-id.md";
    const id = await seedDocumentRow(identity, "hash-by-id");
    const world = await startRetractionHost("e-id-by-id-");
    await seedLedger(world, identity);

    // `deleted` echoes the value the caller NAMED, and the job names the SOURCE, not the uuid.
    await expectSoleRowRemoved(await deleteSource(world, id), identity, id, world);
  });

  it("matches an id in any letter case, as its canonical text form allows", async () => {
    // The uppercase spelling is the Postgres uuid parser's, so it has to reach the same row.
    await removeSoleRowBySpelling(
      "e-id-uppercase-",
      "notes/uppercase-id.md",
      "hash-uppercase-id",
      (rowId) => rowId.toUpperCase(),
    );
  });
});

describe("an id that names no row in this Stack (S2)", () => {
  it("answers 404 with the absent clause and reads no other row", async () => {
    await seedDocumentRow("notes/id-absent-survivor.md", "hash-id-absent-survivor");
    const world = await startRetractionHost("e-id-missing-id-");

    await expectNotFound(world, crypto.randomUUID(), "it was never ingested");

    expect(await documentsFor("notes/id-absent-survivor.md")).toBe(1);
  });
});

/** The locator form's refusal over two rows — the dead end the id form has to end. */
async function expectAmbiguousLocator(world: HostWorld, identity: string): Promise<void> {
  const before = await storedRowCounts();
  const ambiguous = await deleteSource(world, identity);
  await expectRefusal(ambiguous, 409, "ambiguous_source", before);
  expect(ambiguous.body).toEqual({
    error: {
      code: "ambiguous_source",
      message:
        `Stack ${world.stackId} holds 2 document rows whose storage_path is ${identity}, ` +
        "so that identity names more than one source. Nothing was deleted: " +
        "delete them one at a time by document id.",
    },
  });
  expect(await documentsFor(identity)).toBe(2);
}

/**
 * The FIRST row is still published under the shared path with its own id, and the source is live.
 *
 * The listing is the surface that hands out the `documentId` the id form consumes, so it is also the
 * evidence that the surviving id is addressable rather than merely stored.
 */
async function expectSurvivor(
  world: HostWorld,
  identity: string,
  firstId: string,
): Promise<void> {
  expect(entriesFor(await listed(world), identity)).toEqual([
    { documentId: firstId, storagePath: identity, sourceIdentity: identity, state: "live" },
  ]);
  // Still live: one of the source's rows is still here, so nothing retracted it.
  expect(await ledgerState(world, identity)).toBe("ingested");
}

describe("two rows sharing one storage_path (S3, S4)", () => {
  it("refuses the locator form and deletes the SECOND row by its id", async () => {
    const identity = "notes/shared-path.md";
    const firstId = await seedDocumentRow(identity, "hash-first-generation");
    const secondId = await seedDocumentRow(identity, "hash-second-generation");
    // The source stays live through the first removal, so its reconciliation compile really does
    // extract. The double answers that extraction, so this case never reaches a provider — a live
    // compile is not what the rule under test is about, and no credential belongs in a fixture.
    stubOwnerClosureProvider(() => conceptResponse("Shared path"));
    const world = await startRetractionHost("e-id-two-rows-");
    await seedLedger(world, identity);
    await seedExtractedHashes(world, identity);

    await expectAmbiguousLocator(world, identity);

    // The remedy that message recommends, performed for the first time: ONE row, by its id.
    const removed = await deleteSource(world, secondId);

    // The shared path has a SECOND document row, so the ledger could not be narrowed to the row the
    // id named: nothing in it was touched, and the answer says so as a VALUE rather than in prose.
    await expectSiblingSurvives(removed, world, identity, secondId, firstId, 2);
    // The job names the SOURCE, and it settles before the next request: a second removal while it
    // is in flight would be answered `409 busy` for a reason this rule has nothing to do with.
    expect((await settledJob(world, String(removed.body["jobId"])))?.source).toBe(identity);

    // The survivor is addressable by the id it kept, and the path now names exactly one row.
    const survivor = await deleteSource(world, firstId);

    expect(survivor.status).toBe(202);
    expect(survivor.body).toEqual({ deleted: firstId, jobId: expect.any(String) });
    expect(await documentsFor(identity)).toBe(0);
    expect(await ledgerState(world, identity)).toBe("retracted");
  });
});

describe("the id form against a sibling whose PATH spells that uuid (S1)", () => {
  it("resolves the segment as an id, never as the row whose path looks like one", async () => {
    const path = "notes/precedence-path-row.md";
    const rowAId = await seedDocumentRow(path, "hash-precedence-row-a");
    // Row B's `storage_path` IS row A's id. The id is looked up first, so it wins.
    await seedDocumentRow(rowAId, "hash-precedence-row-b");
    const world = await startRetractionHost("e-id-precedence-");

    const answer = await deleteSource(world, rowAId);

    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ deleted: rowAId, jobId: expect.any(String) });
    // The ID decided it: row A's own path is gone...
    expect(await documentsFor(path)).toBe(0);
    // ...and the row that merely SPELLS that uuid as its path is untouched.
    expect(await documentsFor(rowAId)).toBe(1);
  });
});

describe("the id form, asked twice (S2)", () => {
  it("answers 404 with the state clause and moves no row or job counter", async () => {
    const identity = "notes/twice-by-id.md";
    const id = await seedDocumentRow(identity, "hash-twice-by-id");
    const world = await startRetractionHost("e-id-twice-");
    expect((await deleteSource(world, id)).status).toBe(202);
    const before = await storedRowCounts();

    const again = await deleteSource(world, id);

    await expectRefusal(again, 404, "source_not_found", before);
    // The state model has no history keyed by ID, so the second answer is the absent clause against
    // the segment itself. Pinned exactly, because redesigning that is a separate decision.
    expect(again.body).toEqual({
      error: {
        code: "source_not_found",
        message: notFoundMessage(world, id, "it was never ingested"),
      },
    });
  });
});

describe("the id form and the chunk-reuse cache (S5, rule L4)", () => {
  it("touches nothing in the cache when a second row still holds the path", async () => {
    const identity = "notes/survivor-ledger.md";
    const firstId = await seedDocumentRow(identity, "hash-ledger-first");
    const secondId = await seedDocumentRow(identity, "hash-ledger-second");
    const world = await startLedgerWorld("e-id-ledger-", identity, "Survivor ledger");

    const removed = await deleteSource(world, secondId);

    // THE RULE: two document rows share this path, so the ledger CANNOT name the one the id named.
    // Every row it had is still there — the deleted row's marks and the survivor's alike — because
    // a stale mark costs a visible, recoverable re-extraction while wiping a live sibling's marks is
    // silent. The scratch root holds no page for this source, so the reconciliation compile behind
    // the 202 cannot write a hash of its own into this window.
    expect(await extractedHashCount(world.stackId, identity)).toBe(2);
    // The disclosure is a VALUE in the body, with the real count of rows left in place; what the
    // rule does NOT change is the sibling row, its published id and the source's ledger state — the
    // source is still listed, so it must not read as retracted.
    await expectSiblingSurvives(removed, world, identity, secondId, firstId, 2);
  });

  it("cleans the path's cache when the id form removes the only row on it", async () => {
    // ONE row on the path is the ordinary case, and it must clean exactly as it always has: refusing
    // to clean here would be a regression dressed as caution.
    const identity = "notes/sole-row-ledger.md";
    const id = await seedDocumentRow(identity, "hash-sole-ledger");
    const world = await startLedgerWorld("e-id-sole-ledger-", identity, "Sole row ledger");

    const removed = await deleteSource(world, id);

    expect(removed.status).toBe(202);
    expect(await extractedHashCount(world.stackId, identity)).toBe(0);
    // No empty array, no null, no extra key: a cleaned removal answers exactly what it always did.
    expect(Object.keys(removed.body)).toEqual(["deleted", "jobId"]);
    expect(removed.body).toEqual({ deleted: id, jobId: expect.any(String) });
    expect(await documentsFor(identity)).toBe(0);
  });
});
