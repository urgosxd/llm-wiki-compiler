/**
 * @file packages/api/src/host/api-source-identity-read.test.ts
 * @description `GET /stacks/:stackId/sources` — the read that publishes, for EVERY document row a
 * Stack holds, the `storagePath` the sibling `DELETE` takes as its input, beside the source's ledger
 * identity and state when a ledger row exists for it.
 *
 * ## Why the payload carries `storagePath`, and why it is the verbatim stored string
 *
 * A caller does not derive an identity: its identity IS the string `stack_documents.storage_path`
 * holds, which is exactly what `DELETE /stacks/:stackId/sources/:identity` compares for equality. The
 * two families that write that column store different things — a compiler ingest stores the source
 * string verbatim, an upload stores `uploads/<stackId>/<documentId><ext>` — and their strings coincide
 * only for the first. So one member named `identity` would be a lie about half the rows, and any
 * recomposition here (a base URL, a prefix, an encoding) would break the delete it feeds.
 *
 * ## Why every reading goes through a REAL request on a REAL listener
 *
 * `packages/api/src/parity/host-routes.ts` enumerates the routes it parses and does not read this one,
 * so a green parity suite proves nothing about it. The claim lives ahead of the graph hand-off, and
 * `/stacks` is a graph prefix: a claim that never runs, or one that runs and is then answered by the KG
 * sub-app, would pass a unit test of the handler and be unreachable in the product. So every
 * reading here is a real request against a bound host — `fetch`, or a raw client when the target
 * must be written verbatim — and each entry is asserted whole.
 *
 * The harness is the family's own (`retraction-harness.ts`), because it boots exactly this listener
 * with the graph app mounted — which is what makes the DECLINE cases meaningful: their control is the
 * graph app's own `access-control-allow-origin: *`, a header only it writes.
 *
 * ## Why uploads get their own assertions
 *
 * An uploaded document has NO `wiki.source_documents` row at all (the ledger is written by the wiki
 * ingest coordinator; the upload route never touches it). A listing built on the ledger alone would
 * silently omit every upload while looking correct for compiler rows, so an upload present with both
 * ledger members `null` is asserted explicitly and not left implied.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { isSettled } from "@repo/wiki/job-registry";
import { readIngestJob } from "@repo/wiki/job-store";
import {
  forgetDocumentRow,
  registerDocumentRow,
} from "../../../llmwiki-kg/ts/src/core/document-consolidation.js";
import {
  markSourceRetracted,
  saveSourceDocument,
} from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import { expectPerRunDatabase } from "../../../../test/fixtures/per-run-database-assertions.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  seedDocumentRow,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";

useStackEnv("api-source-identity-read");

beforeEach(() => {
  expectPerRunDatabase(process.env["AKS_DATABASE_URL"] ?? "");
});

afterEach(cleanupRetractionHosts);

/** A compiler-ingested source: `storage_path` is this string verbatim, and so is the ledger identity. */
const INGESTED = "notes/alfa.md";

/** A compiler-ingested source the removal route has since retracted. */
const RETRACTED = "notes/zulu.md";

/** A document whose own row was CLOSED by a forget (S21e). */
const FORGOTTEN = "notes/forgotten.md";

/** An uploaded document: the path family, which has no ledger row at all. */
const UPLOAD = "uploads/9f1c0c7e-0c4e-4f0a-9e1f-1c2b3a4d5e6f/8d2b6a10-6a1f-4f2c-8f66-1a2b3c4d5e6f.txt";

/** The first identity two Stacks never share. */
const CROSS_STACK = "notes/b-only.md";

/**
 * One identity TWO document rows can hold, because `storage_path` is not unique.
 *
 * The only uniqueness `stack_documents` carries is `(stack_id, source_hash)`, and neither it nor the
 * current-row index forbids a second row at one path. The compiler's write addresses a document by
 * `(stack_id, storage_path)` now, so it no longer produces the pair — a Stack written before that
 * rule still holds it, which is what this fixture seeds.
 */
const AMBIGUOUS = "notes/dup.md";

/** The exact sentence the route fixes for a segment that names no Stack, quoted, never paraphrased. */
const NOT_A_STACK =
  "`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.";

/** How long a removal's reconciliation compile may take to settle, and how often its row is read. */
const JOB_SETTLE_DEADLINE_MS = 20_000;
const JOB_POLL_INTERVAL_MS = 25;

/** One entry of the payload, as the contract fixes it. */
interface SourceEntry {
  readonly documentId: string;
  readonly storagePath: string;
  readonly sourceIdentity: string | null;
  readonly state: "live" | "retracted" | null;
}

/** The path this route serves, built from the Stack the case runs under. */
function sourcesPath(stackId: string): string {
  return `/stacks/${stackId}/sources`;
}

/**
 * Write one compiler-ingested source: its document row AND its ledger row, through the real writers.
 *
 * `registerDocumentRow` is the path a compiler ingest takes into `stack_documents` (it stores the
 * source string in `storage_path`), and `saveSourceDocument` is the wiki coordinator's only insert
 * into `wiki.source_documents`. Hand-built inserts could disagree with both, and the join under test
 * is the identity equality between the two.
 *
 * @param identity - Source identity, which is `storage_path` here and the ledger key.
 * @param options - Stack to write into, and whether the ledger row is marked retracted.
 * @returns The `stack_documents.id` the row was given.
 */
async function seedIngestedSource(
  identity: string,
  options: { retracted?: boolean; stackId?: string } = {},
): Promise<string> {
  const stackId = options.stackId ?? process.env["AKS_STACK_ID"] ?? "";
  const document = `# ${identity}\n\nOne sentence so the row is a real document.\n`;
  return withDatabase(async (db) => {
    const documentId = await db.transaction((tx) =>
      registerDocumentRow(tx, { stackId, source: identity, body: document, title: identity }),
    );
    await saveSourceDocument(db, stackId, { title: identity, document, source: identity });
    if (options.retracted === true) await markSourceRetracted(db, stackId, identity);
    return documentId;
  });
}

/**
 * Register a second Stack, so a listing can be asked whether it leaks across tenants.
 *
 * @param label - Slug used for both `name` and `domain` (`valid_domain_slug` rejects anything else).
 * @returns The new Stack's id.
 */
async function seedStack(label: string): Promise<string> {
  const stackId = randomUUID();
  await withDatabase(async (db) => {
    await db.execute(sql`
      insert into stacks (id, name, domain) values (${stackId}::uuid, ${label}, ${label})
    `);
  });
  return stackId;
}

/** One request, carrying the `Origin` a browser would send so the graph app's control is possible. */
async function request(
  world: HostWorld,
  path: string,
  method = "GET",
): Promise<{ status: number; body: Record<string, unknown>; graphAnswered: boolean }> {
  const res = await fetch(`${world.origin}${path}`, { method, headers: { origin: world.origin } });
  const graphAnswered = res.headers.get("access-control-allow-origin") === "*";
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, graphAnswered };
}

/**
 * Wait, bounded, until the job a `202` named stops moving.
 *
 * The reconciliation compile runs AFTER the response, so a case that walked away from it left a
 * compile writing into a Stack the harness was already tearing down. Waiting on the durable row the
 * `202` promised is what a poller does, and it keeps the next case's log free of a race it never
 * asked for.
 *
 * @param world - The host and Stack the delete ran against.
 * @param body - The `202` body, whose `jobId` names the job.
 */
async function settleDeletedJob(world: HostWorld, body: Record<string, unknown>): Promise<void> {
  const jobId = String(body["jobId"]);
  const deadline = Date.now() + JOB_SETTLE_DEADLINE_MS;
  while (Date.now() <= deadline) {
    const job = await withDatabase((db) => readIngestJob(db, world.stackId, jobId));
    if (job !== undefined && isSettled(job)) return;
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS));
  }
  throw new Error(`job ${jobId} never settled`);
}

/**
 * Store one compiler-ingested source per identity, then read the storage paths the wire publishes.
 *
 * Two cases here need the same two steps — "store these sources, then ask what the listing says" —
 * and they disagree about the ORDER that comes back, so only the storing and the mapping live here:
 * each case keeps its own expected sequence, which is the whole point of its assertion.
 *
 * @param world - The host that serves the Stack the sources are written into.
 * @param identities - Source identities, one document row and one ledger row each.
 * @returns Every entry's `storagePath`, in the order the wire returned them.
 */
async function publishedStoragePaths(world: HostWorld, identities: string[]): Promise<string[]> {
  for (const identity of identities) await seedIngestedSource(identity);

  const answer = await request(world, sourcesPath(world.stackId));
  return sourcesOf(answer).map((entry) => entry.storagePath);
}

/**
 * Take the one published path from the WIRE, hand it back to the removal route unaltered, and assert
 * the pair of answers that proves the published string IS that route's delete input.
 *
 * The string is never rebuilt here: a read that published anything but the stored column would
 * address nothing below, and the `202` names the identity the route actually deleted. What the two
 * families disagree about is seeded by the caller and asserted through `expectedDeleted`, so this
 * helper carries no expectation of its own about which family it is running for.
 *
 * @param world - A host holding exactly one document row, and the Stack it serves.
 * @param expectedDeleted - The identity the `202` must name, passed verbatim by the case.
 */
async function expectPublishedPathDeletes(
  world: HostWorld,
  expectedDeleted: string,
): Promise<void> {
  const published = sourcesOf(await request(world, sourcesPath(world.stackId)))[0]?.storagePath;

  const answer = await deleteSource(world, published ?? "");

  expect(answer.status).toBe(202);
  expect(answer.body).toEqual({ deleted: expectedDeleted, jobId: expect.any(String) });
  await settleDeletedJob(world, answer.body);
  expect(await request(world, sourcesPath(world.stackId))).toMatchObject({
    status: 200,
    body: { sources: [] },
  });
}

/**
 * The shapes on this prefix that must still reach the graph app, with the status each one answers.
 *
 * `/stacks/:stackId` is in the list as a POSITIVE control: a Stack that exists answers `200` there, so
 * the case can tell "the graph app answered" from "the graph app 404s everything".
 *
 * @param stackId - The Stack the world serves, so the shapes name a real one.
 * @returns One entry per shape, as `request` takes them.
 */
function declinedShapes(stackId: string): { method: string; path: string; status: number }[] {
  const path = `/stacks/${stackId}/sources`;
  return [
    { method: "POST", path, status: 404 },
    { method: "PUT", path, status: 404 },
    { method: "GET", path: `${path}/`, status: 404 },
    { method: "GET", path: `${path}z`, status: 404 },
    { method: "GET", path: `${path}/${encodeURIComponent(INGESTED)}`, status: 404 },
    // A query string is NOT claimed: it is a URL the graph app answered before this route existed,
    // and claiming it would turn a former 404 into an answer nobody asked for.
    { method: "GET", path: `${path}?limit=5`, status: 404 },
    { method: "GET", path: `/stacks/${stackId}`, status: 200 },
  ];
}

/** The payload's `sources` array, as the contract fixes each entry. */
function sourcesOf(answer: { body: Record<string, unknown> }): SourceEntry[] {
  return answer.body["sources"] as SourceEntry[];
}

/**
 * One GET whose request TARGET is handed to the client verbatim, plus the graph app's own header.
 *
 * `fetch` cannot express a bare `?`: its URL parser reports an empty search, so the target it writes
 * omits the `?` entirely. This client writes the target it is given, which is what a `curl` caller
 * does — the only way the shape this rule is about reaches the listener.
 *
 * @param origin - The bound host, and the `Origin` a browser would send.
 * @param target - The request target, with any query string written literally.
 * @returns Status, whether the graph app answered, and the parsed body.
 */
async function getWithLiteralTarget(
  origin: string,
  target: string,
): Promise<{ status: number; cors: boolean; body: Record<string, unknown> }> {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const outgoing = http.request(
      { host: url.hostname, port: Number(url.port), path: target, method: "GET", headers: { origin } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            cors: res.headers["access-control-allow-origin"] === "*",
            body: JSON.parse(text) as Record<string, unknown>,
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

describe("the read publishes both families, one entry per document (S1, S4)", () => {
  it("answers 200 with the stored path verbatim, the ledger identity and the state", async () => {
    const world = await startRetractionHost("e8-sources-both-");
    const ingestedId = await seedIngestedSource(INGESTED);
    const retractedId = await seedIngestedSource(RETRACTED, { retracted: true });
    const uploadId = await seedDocumentRow(UPLOAD, "hash-upload");

    const answer = await request(world, sourcesPath(world.stackId));
    const expected: SourceEntry[] = [
      { documentId: ingestedId, storagePath: INGESTED, sourceIdentity: INGESTED, state: "live" },
      {
        documentId: retractedId,
        storagePath: RETRACTED,
        sourceIdentity: RETRACTED,
        state: "retracted",
      },
      { documentId: uploadId, storagePath: UPLOAD, sourceIdentity: null, state: null },
    ];

    expect(answer.status).toBe(200);
    // The whole body, so no second member can be added and no entry shape can drift.
    expect(answer.body).toEqual({ sources: expected });
  });

  it("gives an uploaded document an entry with both ledger members explicitly null (S4)", async () => {
    const world = await startRetractionHost("e8-sources-upload-");
    const uploadId = await seedDocumentRow(UPLOAD, "hash-upload-only");

    const sources = sourcesOf(await request(world, sourcesPath(world.stackId)));

    // Both members PRESENT and null: dropped keys would make a caller unable to tell an upload from
    // a row the route forgot to describe, which is the defect this route removes, in a new place.
    expect(sources).toEqual([
      { documentId: uploadId, storagePath: UPLOAD, sourceIdentity: null, state: null },
    ]);
    expect(Object.keys(sources[0] as object)).toEqual([
      "documentId",
      "storagePath",
      "sourceIdentity",
      "state",
    ]);
  });
});

describe("a forgotten document is not a source (S21e)", () => {
  it("drops the entry once the document's own validity is closed, and keeps the live sibling", async () => {
    const world = await startRetractionHost("e8-sources-forgotten-");
    const forgottenId = await seedDocumentRow(FORGOTTEN, "hash-forgotten");
    const liveId = await seedDocumentRow(UPLOAD, "hash-live");

    // BEFORE: the entry this case is about is present, so the assertion below cannot pass for an
    // empty Stack.
    const before = sourcesOf(await request(world, sourcesPath(world.stackId)));
    expect(before.map((entry) => entry.documentId)).toEqual([forgottenId, liveId]);

    // The write path's contract is "the caller's transaction": the append reads the Stack from the
    // transaction's own binding (`set_config('app.stack_id', …, true)` is statement-local), and every
    // production caller passes one (`routes/documents/delete.ts`, `api-source-retraction.ts`). The
    // harness models the production caller here rather than the pool handle, which cannot carry a
    // tenant binding between two statements.
    await withDatabase((db) =>
      db.transaction((tx) => forgetDocumentRow(tx, world.stackId, forgottenId)),
    );

    // AFTER: the closed document is gone from the payload and its row is still stored and marked —
    // the row survives, the SERVED list does not publish it. A payload that still carried it is the
    // leak this case was written for: `GET` on that id answers 404 while this endpoint listed it.
    const after = sourcesOf(await request(world, sourcesPath(world.stackId)));
    expect(after).toEqual([
      { documentId: liveId, storagePath: UPLOAD, sourceIdentity: null, state: null },
    ]);
    const stored = await withDatabase(
      async (db) =>
        (
          await db.execute<{ forgotten: string | null }>(sql`
            select forgotten_at::text as forgotten from stack_documents
            where stack_id = ${world.stackId} and id = ${forgottenId}::uuid
          `)
        )[0],
    );
    expect(stored?.forgotten).not.toBeNull();
  });
});

describe("the read's empty answer and its ordering (S2, S1)", () => {
  it("answers 200 with an empty array when the Stack holds no document row", async () => {
    const world = await startRetractionHost("e8-sources-empty-");

    const answer = await request(world, sourcesPath(world.stackId));

    expect(answer.status).toBe(200);
    // Deep equality on the whole body: `[]` is the authoritative "no sources" only when the read
    // itself is not in doubt, and nothing else may ride along with it.
    expect(answer.body).toEqual({ sources: [] });
  });

  it("orders by storage path by UTF-8 byte order, tie-broken by document id", async () => {
    const world = await startRetractionHost("e8-sources-order-");
    const paths = await publishedStoragePaths(world, [
      "sources/zebra.md",
      "sources/Zebra.md",
      "sources/alpha.md",
      "sources/Ähre.md",
    ]);

    // Byte order, which is why `Z` precedes `a` and `Ä` (U+00C4) follows `z` (U+007A) — the answer
    // code-unit order gives too, BELOW the BMP. The supplementary-plane case beside this one is what
    // tells the two rules apart; this one only names the comparison. A `localeCompare` order would
    // answer `alpha, Ähre, Zebra, zebra` here and prove nothing.
    expect(paths).toEqual(["sources/Zebra.md", "sources/alpha.md", "sources/zebra.md", "sources/Ähre.md"]);
  });
});

describe("the order is the statement's, and it is byte order (S1)", () => {
  it("orders past the BMP by UTF-8 byte order, which is NOT UTF-16 code-unit order", async () => {
    const world = await startRetractionHost("e8-sources-order-bmp-");
    // `\uFF21` (FULLWIDTH LATIN CAPITAL A) and `\u{20000}` (CJK extension B) are the pair that tells
    // the two orders apart. `COLLATE "C"` compares UTF-8 BYTES, so the lead byte `EF` (U+FF21) sits
    // below `F0` (U+20000). JS compares UTF-16 CODE UNITS, where U+20000 is the surrogate pair
    // `\uD840\uDC00` and its lead `D840` sits BELOW `FF21` — the opposite answer.
    const paths = await publishedStoragePaths(world, ["s/z.md", "s/\uFF21.md", "s/\u{20000}.md"]);

    // Byte order. A `localeCompare` or a TS-side code-unit sort cannot produce this.
    expect(paths).toEqual(["s/z.md", "s/\uFF21.md", "s/\u{20000}.md"]);
    // And the other rule disagrees with it, which is what stops anyone "correcting" the order to
    // code units later: if these two ever agree, this test no longer proves which one the wire used.
    expect([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      "s/z.md",
      "s/\u{20000}.md",
      "s/\uFF21.md",
    ]);
  });
});

describe("the published string IS the delete input, for both families (S1, S6)", () => {
  it("deletes the compiler-ingested path a real read published", async () => {
    const world = await startRetractionHost("e8-sources-roundtrip-ingest-");
    await seedIngestedSource(INGESTED);

    await expectPublishedPathDeletes(world, INGESTED);
  });

  it("deletes the uploaded path a real read published", async () => {
    const world = await startRetractionHost("e8-sources-roundtrip-upload-");
    const upload = `uploads/${world.stackId}/2c0ab8c7-6d1e-4c3b-9a55-0f1e2d3c4b5a.txt`;
    await seedDocumentRow(upload, "hash-roundtrip-upload");

    await expectPublishedPathDeletes(world, upload);
  });

  it("publishes both rows of a non-unique storage path and the delete refuses with 409", async () => {
    const world = await startRetractionHost("e8-sources-ambiguous-");
    // Two document rows, one path, two source hashes: the state the real writer reaches, and the case
    // the contract doc states (§5.10) with no other coverage. Deliberately NO ledger row for either,
    // so the `null` ledger members below are part of what is asserted rather than a coincidence.
    const firstGeneration = await seedDocumentRow(AMBIGUOUS, "hash-first-generation");
    const secondGeneration = await seedDocumentRow(AMBIGUOUS, "hash-second-generation");

    const sources = sourcesOf(await request(world, sourcesPath(world.stackId)));

    // ONE entry per document row, never one per path: both rows are published under the SAME stored
    // string, each with a `documentId` of its own. Both rows share the path, so the statement's
    // tie-break alone decides their order, and that tie-break is the uuid's own order.
    const [lowerId, higherId] =
      firstGeneration < secondGeneration
        ? [firstGeneration, secondGeneration]
        : [secondGeneration, firstGeneration];
    expect(sources).toEqual([
      { documentId: lowerId, storagePath: AMBIGUOUS, sourceIdentity: null, state: null },
      { documentId: higherId, storagePath: AMBIGUOUS, sourceIdentity: null, state: null },
    ]);

    // So a published `storagePath` is NOT a promise that its delete succeeds: here the published
    // string IS the delete input and it names two rows, and the removal route refuses it by name
    // instead of choosing one. That refusal is the half of this identity the doc asserted alone.
    const answer = await deleteSource(world, AMBIGUOUS);

    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({
      error: { code: "ambiguous_source", message: expect.any(String) },
    });
  });
});

describe("one Stack's listing never carries another Stack's rows (S1)", () => {
  it("answers each Stack from its own document rows and its own ledger", async () => {
    const world = await startRetractionHost("e8-sources-tenancy-");
    const mine = await seedIngestedSource(INGESTED);
    const foreignStack = await seedStack("e8-sources-foreign");
    const foreign = await seedIngestedSource(CROSS_STACK, { stackId: foreignStack });

    const here = sourcesOf(await request(world, sourcesPath(world.stackId)));
    const there = sourcesOf(await request(world, sourcesPath(foreignStack)));

    expect(here).toEqual([
      { documentId: mine, storagePath: INGESTED, sourceIdentity: INGESTED, state: "live" },
    ]);
    expect(there).toEqual([
      {
        documentId: foreign,
        storagePath: CROSS_STACK,
        sourceIdentity: CROSS_STACK,
        state: "live",
      },
    ]);
  });
});

describe("an unread ledger is never reported as an empty list (S3)", () => {
  it("answers the file-authority refusal instead of 200 with no sources", async () => {
    const world = await startRetractionHost("e8-sources-file-");
    // File authority is the ABSENCE of a database, discovered the way the product discovers it: the
    // two environment names are emptied, not deleted. Restored before the host is released so
    // teardown keeps its database.
    vi.stubEnv("AKS_DATABASE_URL", "");
    vi.stubEnv("DATABASE_URL", "");
    let answer: { status: number; body: Record<string, unknown> };
    try {
      answer = await request(world, sourcesPath(world.stackId));
    } finally {
      vi.unstubAllEnvs();
    }

    // The refusal the retraction route already answers for this deployment, reused rather than
    // renamed: one fact, one code.
    expect(answer.status).toBe(503);
    expect(answer.body).toEqual({
      error: { code: "retraction_requires_stack", message: expect.any(String) },
    });
    // The claim is the ABSENCE of the member, not merely a non-200: an error body that also carried
    // an empty `sources` would let a caller conclude the Stack holds no source.
    expect(Object.keys(answer.body)).toEqual(["error"]);
  });

  it("answers 500 internal_error, never an empty list, when the read throws", async () => {
    const world = await startRetractionHost("e8-sources-throws-");
    // A configured but unreachable DSN: the read is attempted and fails, which is the case a caller
    // must never read as "this Stack holds no source". Port 1 refuses immediately, so no wait.
    vi.stubEnv("DATABASE_URL", "postgres://127.0.0.1:1/absent");
    vi.stubEnv("AKS_DATABASE_URL", "postgres://127.0.0.1:1/absent");
    let answer: { status: number; body: Record<string, unknown> };
    try {
      answer = await request(world, sourcesPath(world.stackId));
    } finally {
      vi.unstubAllEnvs();
    }

    expect(answer.status).toBe(500);
    expect(answer.body).toEqual({ error: { code: "internal_error", message: expect.any(String) } });
    expect(Object.keys(answer.body)).toEqual(["error"]);
  });
});

describe("a segment that names no Stack is a 400, and never echoes SQL (S7)", () => {
  it("answers invalid_request with its fixed sentence for blank, slash and NUL segments", async () => {
    const world = await startRetractionHost("e8-sources-malformed-");

    // The normaliser the sibling routes use accepts `32 hex`, `8-4-4-4-12`, a braced form and a
    // `urn:uuid:` prefix, and every segment below is one it rejects — so no statement runs and no
    // driver sentence can reach the body.
    for (const segment of ["%20", "%2F", "%00", "%zz", "not-a-uuid"]) {
      const answer = await request(world, `/stacks/${segment}/sources`);
      expect(answer.status).toBe(400);
      expect(answer.body).toEqual({
        error: { code: "invalid_request", message: NOT_A_STACK },
      });
    }
  });
});

describe("the Stack segment accepts the id text its siblings accept (S7)", () => {
  it("answers 200 for the simple and braced forms the mount normalises", async () => {
    const world = await startRetractionHost("e8-sources-id-form-");
    // The mount tolerates these three non-canonical UUID texts on EVERY `/stacks` route
    // (`packages/llmwiki-kg/ts/src/pydantic/uuid-text.ts`): a bare 32-hex string, `{<uuid>}` and
    // `urn:uuid:<uuid>`. `GET /stacks/<32-hex>` and `GET /stacks/<32-hex>/documents` answer 200 for
    // the same Stack, so this route must not be the one place that refuses them.
    const simple = world.stackId.replace(/-/g, "");
    for (const segment of [simple, `{${world.stackId}}`]) {
      const answer = await request(world, `/stacks/${encodeURIComponent(segment)}/sources`);

      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ sources: [] });
    }
  });
});

describe("the claim declines every other shape on this prefix (S5)", () => {
  it("leaves POST, PUT, a query string and every neighbouring /stacks shape to the graph app", async () => {
    const world = await startRetractionHost("e8-sources-decline-");

    for (const shape of declinedShapes(world.stackId)) {
      const answer = await request(world, shape.path, shape.method);
      // The graph app's OWN header is the proof it answered: a request this module had claimed would
      // have bypassed its middleware and carried no CORS header at all. The shape rides in the
      // message, so a failure names WHICH shape the route claimed.
      expect(answer.graphAnswered, `${shape.method} ${shape.path}`).toBe(true);
      expect(answer.status).toBe(shape.status);
      expect(answer.body).not.toHaveProperty("sources");
    }
  });

  it("declines a bare '?', which Node 22's fetch strips from the target and Node 24 preserves", async () => {
    const world = await startRetractionHost("e8-sources-empty-query-");
    const path = sourcesPath(world.stackId);

    // CONTROL, through the same client as the shapes below: a target carrying no query at all is
    // claimed. This client writes the target it is given verbatim, so no runtime's URL handling can
    // rewrite the shape under test — the `?` rows below reach the listener with their `?` intact.
    const control = await getWithLiteralTarget(world.origin, path);
    expect(control.status).toBe(200);
    expect(control.body).toHaveProperty("sources");

    for (const query of ["?", "?x"]) {
      const answer = await getWithLiteralTarget(world.origin, `${path}${query}`);

      // A URL carrying a query string was the graph app's before this route existed, and a `?` that
      // parses to an empty search is still one: the rule is the `?` in the target, not the parsed
      // search, or this shape would be the one request the route silently took over.
      expect(answer.cors, `${path}${query}`).toBe(true);
      expect(answer.status, `${path}${query}`).toBe(404);
      expect(answer.body, `${path}${query}`).not.toHaveProperty("sources");
    }
  });

  it("leaves an unrelated route on the same mount untouched (preserve)", async () => {
    const world = await startRetractionHost("e8-sources-preserve-");

    const answer = await request(world, "/health");

    expect(answer.status).toBe(200);
    expect(answer.body).not.toHaveProperty("sources");
  });

  it("still leaves the retraction DELETE its own answer (preserve)", async () => {
    const world = await startRetractionHost("e8-sources-preserve-delete-");

    const answer = await deleteSource(world, "notes/never-stored.md");

    expect(answer.status).toBe(404);
    expect(answer.body).toEqual({
      error: { code: "source_not_found", message: expect.any(String) },
    });
  });
});
