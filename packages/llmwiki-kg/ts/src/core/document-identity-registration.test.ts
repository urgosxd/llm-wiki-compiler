/**
 * @file packages/llmwiki-kg/ts/src/core/document-identity-registration.test.ts
 * @description Pins the addressing rule `registerDocumentRow` follows now: a document row is
 * ADDRESSED by `(stack_id, storage_path)`, never by the digest it stores, so a re-ingest of one
 * source updates the same row instead of forking a second one at the same path.
 *
 * ## Why each case seeds rows by hand where it can
 *
 * The interesting states — a legacy digest, a forgotten row, a superseded row, a rival holder of
 * the hash and two live rows at one path — are states the ordinary writer does not produce on
 * purpose, so they are seeded with raw SQL and then addressed by the REAL writer. Every refusal is
 * measured against a full-row snapshot read in a SEPARATE transaction, because a row rewritten in
 * place is invisible to a count.
 *
 * ## The preimage is NOT this file's subject
 *
 * `source_hash` stays `sha256(source | NUL | body)` until the deferred preimage unit lands, so the
 * digests here are derived with that same frame (`ingestHash`) and every case asserts the row's
 * columns, not only that one row exists.
 */
import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { registerDocumentRow } from "./document-consolidation.js";

const probe = await suiteDatabase(
  "Document registration addresses a row by (stack_id, storage_path): the writer needs Postgres.",
);
const stacks = new FixtureStacks();
const skipped = probe.skipReason !== false;

/** The source identity every case registers under; a registered row stores it in `storage_path`. */
const SOURCE = "text://docs/guide";
const OLD_BODY = "the body the row first carried\n";
const NEW_BODY = "the body a re-ingest carries\n";
const TITLE = "Guide.md";

/** The ingest digest of one registration, derived here with the producer's own frame. */
function ingestHash(source: string, body: string): string {
  return createHash("sha256").update(source).update("\u0000").update(body).digest("hex");
}

/** One transaction on this process's database. */
function inTx<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) => createDatabase(client).transaction((tx) => work(tx)));
}

/** One Stack to write into, so no case can reach another case's rows. */
async function newStack(): Promise<string> {
  const stackId = randomUUID();
  const name = `doc-identity-${stackId.slice(0, 8)}`;
  await inTx((tx) => tx.execute(sql`
    insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})
  `));
  stacks.add(stackId);
  return stackId;
}

/** The registration every case sends, with the body that decides the digest. */
function registration(stackId: string, body: string, source = SOURCE): {
  readonly stackId: string;
  readonly source: string;
  readonly body: string;
  readonly title: string;
} {
  return { stackId, source, body, title: TITLE };
}

/** Every `stack_documents` row of the Stack, whole, ordered so a comparison is deterministic. */
async function rowsOf(stackId: string): Promise<Record<string, unknown>[]> {
  const rows = await withClient(probe.url, (client) =>
    createDatabase(client).execute<Record<string, unknown>>(sql`
      select id::text as id, filename, storage_path, size_bytes, content_type, source_hash,
             truncated, original_length, ingested_at::text as ingested_at,
             forgotten_at::text as forgotten_at, superseded_at::text as superseded_at,
             superseded_by, superseded_reason, audit
      from stack_documents where stack_id = ${stackId} order by id
    `),
  );
  return rows.map((row) => ({ ...row }));
}

/** The fields one seeded row may vary, so a case names only what it is about. */
interface SeedFields {
  readonly id?: string;
  readonly source?: string;
  readonly body?: string;
  readonly hash?: string;
  readonly ingestedAt?: string;
  readonly forgotten?: boolean;
  readonly superseded?: boolean;
}

/** Seeds one `stack_documents` row with raw SQL, so a state the writer never produces can be read. */
async function seedRow(stackId: string, fields: SeedFields): Promise<string> {
  const id = fields.id ?? randomUUID();
  const source = fields.source ?? SOURCE;
  const body = fields.body ?? OLD_BODY;
  const marked = (on: boolean | undefined): string | null =>
    on === true ? "2024-06-01T00:00:00Z" : null;
  await inTx((tx) => tx.execute(sql`
    insert into stack_documents
      (id, stack_id, filename, storage_path, size_bytes, content_type, source_hash,
       ingested_at, forgotten_at, superseded_at)
    values (${id}::uuid, ${stackId}, ${TITLE}, ${source},
      ${Buffer.byteLength(body, "utf-8")}, 'text/markdown',
      ${fields.hash ?? ingestHash(source, body)},
      ${fields.ingestedAt ?? "2024-01-01T00:00:00Z"}::timestamptz,
      ${marked(fields.forgotten)}::timestamptz, ${marked(fields.superseded)}::timestamptz)
  `));
  return id;
}

/** The three fields of one refusal a caller can branch on. */
function refusalFields(error: Error & { code?: string }): Record<string, string | undefined> {
  return { name: error.name, code: error.code, message: error.message };
}

/** Asserts registering NEW_BODY is refused with `code` naming `documentId`, and writes nothing. */
async function expectRefusal(stackId: string, code: string, documentId: string): Promise<void> {
  const before = await rowsOf(stackId);
  let raised: (Error & { code?: string }) | undefined;
  try {
    await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));
  } catch (error) {
    raised = error as Error & { code?: string };
  }
  expect(raised, "the registration was accepted where a refusal was expected").toBeDefined();
  const refusal = raised as Error & { code?: string };
  expect(refusalFields(refusal)).toEqual({
    name: "DocumentRegistrationRefusal",
    code,
    message: `${code}: ${documentId}`,
  });
  expect(refusal.message).not.toContain("duplicate key");
  expect(await rowsOf(stackId)).toEqual(before);
}

afterAll(async () => {
  if (skipped) return;
  await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
});

it.skipIf(skipped)("keeps ONE row with the same id when the identical registration is sent twice", async () => {
  const stackId = await newStack();
  const first = await inTx((tx) => registerDocumentRow(tx, registration(stackId, OLD_BODY)));
  const second = await inTx((tx) => registerDocumentRow(tx, registration(stackId, OLD_BODY)));

  expect(second).toBe(first);
  expect(await rowsOf(stackId)).toEqual([
    expect.objectContaining({
      id: first,
      filename: TITLE,
      storage_path: SOURCE,
      source_hash: ingestHash(SOURCE, OLD_BODY),
      size_bytes: Buffer.byteLength(OLD_BODY, "utf-8"),
      content_type: "text/markdown",
      truncated: false,
      original_length: null,
      forgotten_at: null,
      superseded_at: null,
    }),
  ]);
});

it.skipIf(skipped)("updates the SAME row when a re-ingest of one source carries different bytes", async () => {
  const stackId = await newStack();
  const first = await inTx((tx) => registerDocumentRow(tx, registration(stackId, OLD_BODY)));
  const second = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(second).toBe(first);
  const rows = await rowsOf(stackId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: first,
    source_hash: ingestHash(SOURCE, NEW_BODY),
    size_bytes: Buffer.byteLength(NEW_BODY, "utf-8"),
  });
});

it.skipIf(skipped)("finds a legacy-formula row by its path and heals its digest in place", async () => {
  const stackId = await newStack();
  const legacy = await seedRow(stackId, { hash: ingestHash(SOURCE, "a body nobody re-sends") });

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(legacy);
  const rows = await rowsOf(stackId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: legacy,
    source_hash: ingestHash(SOURCE, NEW_BODY),
    size_bytes: Buffer.byteLength(NEW_BODY, "utf-8"),
  });
  // `ingested_at` is the row's own ingestion stamp, not a content-derived column (D7).
  expect(Date.parse(String(rows[0]?.["ingested_at"]))).toBe(
    Date.parse("2024-01-01T00:00:00Z"),
  );
});

it.skipIf(skipped)("revives a forgotten row at that path on the same id (D1)", async () => {
  const stackId = await newStack();
  const forgotten = await seedRow(stackId, { forgotten: true });

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(forgotten);
  const rows = await rowsOf(stackId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: forgotten, forgotten_at: null, superseded_at: null });
  expect(rows[0]?.["source_hash"]).toBe(ingestHash(SOURCE, NEW_BODY));
});

it.skipIf(skipped)("refuses a superseded row with the published token and writes nothing (D2)", async () => {
  const stackId = await newStack();
  const frozen = await seedRow(stackId, { superseded: true });

  await expectRefusal(stackId, "already_superseded", frozen);
});

it.skipIf(skipped)("refuses a hash held by ANOTHER row with hash_conflict instead of a 23505 (D4)", async () => {
  const stackId = await newStack();
  const rival = await seedRow(stackId, {
    source: "text://docs/other",
    hash: ingestHash(SOURCE, NEW_BODY),
  });

  await expectRefusal(stackId, "hash_conflict", rival);
});

it.skipIf(skipped)("picks the newest live row at one path when two of them exist (D3)", async () => {
  const stackId = await newStack();
  const older = await seedRow(stackId, { body: OLD_BODY, ingestedAt: "2024-01-01T00:00:00Z" });
  const newer = await seedRow(stackId, { body: "another body\n", ingestedAt: "2025-01-01T00:00:00Z" });

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(newer);
  const rows = await rowsOf(stackId);
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row["id"] === older)?.["source_hash"]).toBe(
    ingestHash(SOURCE, OLD_BODY),
  );
  expect(rows.find((row) => row["id"] === newer)?.["source_hash"]).toBe(
    ingestHash(SOURCE, NEW_BODY),
  );
});

it.skipIf(skipped)("breaks a tie on ingested_at by the smaller id (D3)", async () => {
  const stackId = await newStack();
  const small = "0190a1b2-c3d4-7000-8000-000000000001";
  const large = "0190a1b2-c3d4-7000-8000-000000000002";
  await seedRow(stackId, { id: large, body: "large\n" });
  await seedRow(stackId, { id: small, body: "small\n" });

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(small);
});

it.skipIf(skipped)("refuses a rival hash at another path while the addressed path is empty", async () => {
  const stackId = await newStack();
  const otherSource = "text://docs/elsewhere";
  const rival = await seedRow(stackId, { source: otherSource, hash: ingestHash(SOURCE, NEW_BODY) });

  await expectRefusal(stackId, "hash_conflict", rival);

  // The refusal is about the digest, not a ban on the rival's own path: that path still addresses it.
  const addressed = await inTx((tx) =>
    registerDocumentRow(tx, registration(stackId, NEW_BODY, otherSource)),
  );
  expect(addressed).toBe(rival);
});

it.skipIf(skipped)("prefers the live row over a superseded row at one path", async () => {
  const stackId = await newStack();
  const frozen = await seedRow(stackId, { superseded: true, ingestedAt: "2025-06-01T00:00:00Z" });
  const live = await seedRow(stackId, { body: "the live body\n" });

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(live);
  const rows = await rowsOf(stackId);
  expect(rows.find((row) => row["id"] === frozen)?.["source_hash"]).toBe(ingestHash(SOURCE, OLD_BODY));
  expect(rows.find((row) => row["id"] === live)?.["source_hash"]).toBe(ingestHash(SOURCE, NEW_BODY));
});

it.skipIf(skipped)("rewrites every content-derived column and keeps the row's own stamps (D7)", async () => {
  const stackId = await newStack();
  const id = await seedRow(stackId, { forgotten: true, ingestedAt: "2024-03-04T05:06:07Z" });
  await inTx((tx) => tx.execute(sql`
    update stack_documents set truncated = true, original_length = 7, filename = 'old-name.md'
    where id = ${id}::uuid
  `));

  const addressed = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));

  expect(addressed).toBe(id);
  const [row] = await rowsOf(stackId);
  expect(row).toMatchObject({
    id, filename: TITLE, storage_path: SOURCE, content_type: "text/markdown",
    truncated: false, original_length: null, forgotten_at: null,
    source_hash: ingestHash(SOURCE, NEW_BODY),
    size_bytes: Buffer.byteLength(NEW_BODY, "utf-8"),
  });
  expect(Date.parse(String(row?.["ingested_at"]))).toBe(Date.parse("2024-03-04T05:06:07Z"));
});

it.skipIf(skipped)("refuses a superseded rival in the same Stack and never one in another", async () => {
  const elsewhere = await newStack();
  await seedRow(elsewhere, { source: "text://docs/other", hash: ingestHash(SOURCE, NEW_BODY) });
  const stackId = await newStack();

  const admitted = await inTx((tx) => registerDocumentRow(tx, registration(stackId, NEW_BODY)));
  expect((await rowsOf(stackId)).map((row) => row["id"])).toEqual([admitted]);

  const frozenStack = await newStack();
  const frozenRival = await seedRow(frozenStack, {
    source: "text://docs/frozen", hash: ingestHash(SOURCE, NEW_BODY), superseded: true,
  });
  await expectRefusal(frozenStack, "hash_conflict", frozenRival);
});
