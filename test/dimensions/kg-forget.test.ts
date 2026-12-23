/**
 * @file test/dimensions/kg-forget.test.ts
 * @description `forget` against a REAL Postgres: the rows SURVIVE and are CLOSED, and every served
 * path returns nothing for them.
 *
 * ## Why a real database
 *
 * The mocked adapter tests can only show that `forget` calls a function. They cannot show the SQL
 * predicate, the attributed closure or the reads that serve the result, so retirement is verified the
 * way the write was — on rows.
 *
 * ## The claim under test, and the one it replaced
 *
 * This file used to assert a CASCADE: deleting a `stack_documents` row took its chunks and its
 * `entity_source_documents` contributions with it (`{ docs: 0, contributions: 0 }`). S21 ruled that a
 * document leaving is a FACT, never an erasure, so the rows are now marked
 * (`stack_documents.forgotten_at`, `entity_source_documents.detached_at`) and kept so the departure is
 * replayable. **"Present but closed" is the whole assertion**: the row is still in the table AND its
 * validity mark says it is no longer a source, which is a different statement from "the row is gone"
 * and the only one the write path can still make honestly.
 *
 * ## Two surfaces, and only one of them may hide the rows
 *
 * `tracesOf` below is a DIAGNOSTIC: a raw count. It MAY see the rows — that is how this file proves
 * they survive — and it must see them CLOSED. `servedState` is the SERVED surface: the document list
 * route and `readEntities`, which apply `forgotten_at is null` / `retired_at is null` /
 * `detached_at is null`. It MUST return nothing for a forgotten source. A served row whose validity is
 * closed would be a product defect, and one of these cases would be the place it shows up.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import {
  consolidateEntityRows,
  forgetDocumentRows,
  readEntities,
  registerDocumentRow,
} from "@repo/kg";

const harness = await createKgPostgresHarness("kg-forget");
const { db, stackId, reachable } = harness;

afterAll(async () => {
  await harness.cleanup();
});

/** Register a document and one entity contribution, returning the document id. */
async function seedDocument(source: string, body: string): Promise<string> {
  return db.transaction(async (tx) => {
    const documentId = await registerDocumentRow(tx, { stackId, source, body, title: "Doc" });
    await consolidateEntityRows(tx, stackId, documentId, [
      { name: `Entity-${source}`, type: "concept", description: null, confidence: 0.9, properties: {} },
    ]);
    return documentId;
  });
}

/**
 * The DIAGNOSTIC surface: how many rows still point at a source, and how many are CLOSED.
 *
 * A count like this may report a forgotten row — S21's point is that it survives — provided it says
 * the row is closed. Reporting it as live would be a lie in the accounting, so the closure is counted
 * beside the presence and both are asserted.
 *
 * @param source - Source identity recorded in `storage_path`.
 * @returns Present and closed counts across the two tables the forget closes.
 */
async function tracesOf(
  source: string,
): Promise<{ docs: number; docsClosed: number; contributions: number; contributionsClosed: number }> {
  const docs = await db.execute(
    `select count(*)::int as n, count(*) filter (where forgotten_at is not null)::int as closed
       from stack_documents where stack_id = '${stackId}' and storage_path = '${source}'`,
  );
  const contributions = await db.execute(
    `select count(*)::int as n, count(*) filter (where esd.detached_at is not null)::int as closed
       from entity_source_documents esd
       join stack_documents sd on sd.id = esd.document_id
      where sd.stack_id = '${stackId}' and sd.storage_path = '${source}'`,
  );
  const doc = docs[0] as { n: number; closed: number };
  const contribution = contributions[0] as { n: number; closed: number };
  return {
    docs: doc.n,
    docsClosed: doc.closed,
    contributions: contribution.n,
    contributionsClosed: contribution.closed,
  };
}

/**
 * The SERVED graph surface: `readEntities` (`core/graph_read.ts`), which applies `retirementClause()`
 * — `retired_at is null` — and fetches each returned entity's open sources through
 * `fetchContributingDocuments` (`detached_at is null`). This is what a caller gets.
 *
 * @returns The entities the read answered with, and the sources it presented for them.
 */
async function servedEntities(): Promise<{
  readonly names: readonly string[];
  readonly sources: readonly string[];
}> {
  const answer = await db.transaction((tx) =>
    readEntities(tx, { stackId, domain: null, type: null, minConfidence: 0, limit: 50 }),
  );
  if (!answer.ok) throw new Error(`the served entity read failed: ${answer.error.message}`);
  return {
    names: answer.value.map((entity) => entity.name),
    sources: answer.value.flatMap((entity) => entity.contributing_documents),
  };
}

/**
 * The SERVED document list's predicate, `forgotten_at is null`, as `GET /stacks/:stackId/documents`
 * applies it in `routes/documents/list.ts`.
 *
 * The route itself cannot be imported here: `test/` is on the wiki side of the dimension boundary
 * (`eslint.config.mjs`), and `import … packages/llmwiki-kg/ts/src/routes/…` would be a new
 * `no-restricted-imports` violation. The route's own answer is pinned end-to-end by
 * `packages/llmwiki-kg/ts/src/routes/documents-read.test.ts` and
 * `packages/api/src/host/api-source-identity-read.test.ts`; this helper measures the predicate the
 * served list is built from, which is the part a forget can break.
 *
 * @param source - `storage_path` of the source whose row is being asked about.
 * @returns How many rows the served list would carry for that source.
 */
async function wouldServeDocuments(source: string): Promise<number> {
  const rows = await db.execute(
    `select count(*)::int as n from stack_documents
      where stack_id = '${stackId}' and storage_path = '${source}' and forgotten_at is null`,
  );
  return (rows[0] as { n: number }).n;
}

// `skipIf` rather than an early `return;` inside each body: with no database the suite must report
// SKIPPED, because a body that returns early is recorded as a pass and proves nothing.
// The four cases are top-level `it`s rather than one `describe`: each is a separate claim about
// a different state, and a wrapping block only made the four read as one function.
it.skipIf(!reachable)(
  "closes the document and its contributions, and serves neither",
  async () => {
    const source = `https://forget.test/${randomUUID()}.md`;
    const documentId = await seedDocument(source, "content to retire");
    expect(await tracesOf(source)).toEqual({
      docs: 1,
      docsClosed: 0,
      contributions: 1,
      contributionsClosed: 0,
    });

    await db.transaction((tx) => forgetDocumentRows(tx, stackId, source));

    // SERVED: the graph read answers nothing for this source, and the document list's own
    // predicate would carry none of its rows.
    const served = await servedEntities();
    expect(served.names).not.toContain(`Entity-${source}`);
    expect(served.sources).not.toContain(documentId);
    expect(await wouldServeDocuments(source)).toBe(0);

    // DIAGNOSTIC: the rows are still there, and every one of them is CLOSED.
    expect(await tracesOf(source)).toEqual({
      docs: 1,
      docsClosed: 1,
      contributions: 1,
      contributionsClosed: 1,
    });
  },
  30_000,
);

it.skipIf(!reachable)("is idempotent, because a reconciler retries", async () => {
  const source = `https://forget.test/${randomUUID()}.md`;
  await seedDocument(source, "content to retire twice");

  await db.transaction((tx) => forgetDocumentRows(tx, stackId, source));
  // The desired end state already holds; a retry must not fail and must not move the mark.
  await expect(
    db.transaction((tx) => forgetDocumentRows(tx, stackId, source)),
  ).resolves.not.toThrow();
  expect(await tracesOf(source)).toEqual({
    docs: 1,
    docsClosed: 1,
    contributions: 1,
    contributionsClosed: 1,
  });
}, 30_000);

it.skipIf(!reachable)(
  "closes every row a source owns, however many versions of it exist",
  async () => {
    const source = `https://forget.test/${randomUUID()}.md`;
    // A CHANGED BODY IS THE SAME DOCUMENT: a document row is addressed by `(stack_id, storage_path)`,
    // so re-registering one source updates the row its path addresses and no second row appears.
    const first = await seedDocument(source, "first revision");
    const second = await seedDocument(source, "second revision");
    expect(second).toBe(first);
    // The source can still OWN more than one row — a superseded generation is legal and older stacks
    // hold the pair — so one is seeded directly, which is what "every row the source owns" means now.
    await db.execute(
      `insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash,
         superseded_at, superseded_by)
       values ('${stackId}', 'Doc', '${source}', 5, '${source}', now(), 'probe')`,
    );
    expect(await tracesOf(source)).toEqual({
      docs: 2,
      docsClosed: 0,
      contributions: 1,
      contributionsClosed: 0,
    });

    await db.transaction((tx) => forgetDocumentRows(tx, stackId, source));

    expect(await wouldServeDocuments(source)).toBe(0);
    const served = await servedEntities();
    expect(served.sources).not.toContain(first);
    expect(served.sources).not.toContain(second);
    // Every row the source owns is present and closed, and so is its attribution.
    expect(await tracesOf(source)).toEqual({
      docs: 2,
      docsClosed: 2,
      contributions: 1,
      contributionsClosed: 1,
    });
  },
  30_000,
);

it.skipIf(!reachable)(
  "serves a live source and leaves other sources untouched",
  async () => {
    const doomed = `https://forget.test/${randomUUID()}.md`;
    const survivor = `https://forget.test/${randomUUID()}.md`;
    await seedDocument(doomed, "to be removed");
    const keptId = await seedDocument(survivor, "to be kept");

    await db.transaction((tx) => forgetDocumentRows(tx, stackId, doomed));

    // The survivor is not merely uncounted by a diagnostic: it is still SERVED, and still open.
    expect(await wouldServeDocuments(survivor)).toBe(1);
    expect((await servedEntities()).sources).toContain(keptId);
    expect(await tracesOf(survivor)).toEqual({
      docs: 1,
      docsClosed: 0,
      contributions: 1,
      contributionsClosed: 0,
    });
  },
  30_000,
);
