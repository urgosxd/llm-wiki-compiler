/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/document-identity-replace.test.ts
 * @description The user's flow, end to end: a Class II source document is replaced through the PUT
 * route, the consumer re-ingests the same source identity, and the re-ingest addresses the SAME
 * `stack_documents` row by `(stack_id, storage_path)` instead of forking a second one.
 *
 * ## The state pinned here is the one with BOTH preimages alive (D5)
 *
 * The re-ingest still stores `sha256(source | NUL | body)` while the PUT stores
 * `sha256(raw bytes)`, so after a re-ingest the PUT's byte-level no-op branch does not match. The
 * pinned consequence: a later PUT carrying the same bytes finds no rival holder, performs an
 * ordinary in-place replacement of identical content and answers `200` in the replaced shape —
 * never `409 hash_conflict`, and never a second row.
 *
 * ## Why the wiki collaborators are stand-ins
 *
 * The boundary forbids `kg -> wiki` in every shape, tests included. The probe and updater below
 * perform the wiki-side statements verbatim, exactly as `replace-source-document.test.ts` does.
 */
import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import { afterEach, beforeEach, expect, it } from "vitest";

import { registerDocumentRow } from "../../core/document-consolidation.js";
import { installFetchStub, setToolResponse } from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
import { createTransactionRunner } from "../../db.js";
import { createDocumentsRouter } from "../documents.js";
import {
  database,
  deleteFixtureRows,
  deps,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../documents-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  cleanReplaceSuite,
  documentRow,
  putFile,
  snapshot,
  tenantRows,
  uploadVia,
  wikiRows,
} from "./replace-harness.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";

useDomainPrefix("doc-identity-replace");

/** The source identity a Class II document stores in `storage_path`. */
const SOURCE_IDENTITY = "text://docs/guide";
/** The body the seeded row and its wiki corpus row carry before any replacement. */
const ORIGINAL_DOC = "the original source body\n";
const OLD_WIKI_DOC = "the old wiki body\n";
/** The replacement body, and the body the consumer re-ingests afterwards. */
const NEW_DOC = "the new body the consumer re-ingests\n";

/** What the extraction model answers about the replacement body. */
const ANSWER = {
  triplets: [
    {
      subject: { type: "concept", name: "Alpha" },
      relation: { type: "causes" },
      object: { type: "concept", name: "Beta" },
    },
  ],
  entities: [{ type: "concept", name: "Alpha" }],
};

/** The wiki store's own content hash for frontmatter-less content. */
function wikiContentHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}

/** The ingest digest of the re-ingestion, derived here with the producer's own frame. */
function ingestHash(source: string, body: string): string {
  return createHash("sha256").update(source).update("\u0000").update(body).digest("hex");
}

/** The two wiki-corpus stand-ins: the probe reads, the updater writes, on the replacement's tx. */
function wikiCorpus(): { probe: WikiSourceProbe; update: WikiSourceUpdate } {
  const probe: WikiSourceProbe = async (tx, stackId, identity) =>
    (
      await tx.execute(sql`select 1 as live from wiki.source_documents
        where stack_id = ${stackId} and source_identity = ${identity} and retracted_at is null limit 1`)
    ).length > 0;
  const update: WikiSourceUpdate = async (tx, stackId, identity, content) =>
    (
      await tx.execute(sql`update wiki.source_documents set content = ${content},
        content_hash = ${wikiContentHash(content)}, size_bytes = ${Buffer.byteLength(content, "utf-8")},
        changed_at = now() where stack_id = ${stackId} and source_identity = ${identity}
          and retracted_at is null returning source_identity`)
    ).length > 0;
  return { probe, update };
}

/** The real documents router with both wiki collaborators bound to the stand-ins above. */
function replaceApp(): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  const { probe, update } = wikiCorpus();
  app.use(
    createDocumentsRouter({
      ...deps(),
      run: createTransactionRunner(database()),
      wikiSourceProbe: probe,
      wikiSourceUpdate: update,
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  return app;
}

/** Seeds one Class II document row and the live wiki corpus row it is linked to. */
async function seedSourceDoc(stackId: string, storagePath: string): Promise<string> {
  const id = randomUUID();
  const original = Buffer.byteLength(ORIGINAL_DOC, "utf-8");
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`insert into wiki.source_documents (source_identity, stack_id, title, filename,
      content, content_hash, size_bytes, changed_at) values (${storagePath}, ${stackId}, 'Guide',
      'guide.md', ${OLD_WIKI_DOC}, ${wikiContentHash(OLD_WIKI_DOC)}, ${original},
      '2020-01-01T00:00:00Z'::timestamptz)`);
    await tx.execute(sql`insert into stack_documents (id, stack_id, filename, storage_path,
      content_type, size_bytes, source_hash) values (${id}::uuid, ${stackId}, 'Guide',
      ${storagePath}, 'text/markdown', ${original}, ${computeSha256(Buffer.from(ORIGINAL_DOC))})`);
  });
  return id;
}

/** How many `stack_documents` rows the Stack holds right now. */
async function documentCount(stackId: string): Promise<number> {
  const rows = await tenantRows<{ n: number }>(
    stackId,
    sql`select count(*)::int as n from stack_documents where stack_id = ${stackId}`,
  );
  return rows[0]?.n ?? -1;
}

/** Runs the consumer's re-ingest of one source identity, in one transaction. */
function reingest(stackId: string, body: string): Promise<string> {
  return withFixtureTenant(database(), { stackId }, (tx) =>
    registerDocumentRow(tx, {
      stackId,
      source: SOURCE_IDENTITY,
      body,
      title: "Guide.md",
    }),
  );
}

/** The state the D5 flow starts from: a Class II document already replaced through the PUT route. */
async function worldAfterPut(): Promise<{ readonly stackId: string; readonly id: string }> {
  const stackId = await insertStack(uniqueDomain("identity"));
  const id = await seedSourceDoc(stackId, SOURCE_IDENTITY);
  setToolResponse([ANSWER]);
  const res = await putFile(app, stackId, id, NEW_DOC, "guide.md");
  expect(res.status).toBe(200);
  return { stackId, id };
}

let app: Express;

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
  app = replaceApp();
});

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)(
  "addresses the replaced row by its source identity on a re-ingest, leaving ONE row",
  async () => {
    const { stackId, id } = await worldAfterPut();
    expect((await documentRow(stackId, id))?.["source_hash"]).toBe(
      computeSha256(Buffer.from(NEW_DOC)),
    );

    const addressed = await reingest(stackId, NEW_DOC);

    expect(addressed).toBe(id);
    expect(await documentCount(stackId)).toBe(1);
    expect((await documentRow(stackId, id))?.["source_hash"]).toBe(
      ingestHash(SOURCE_IDENTITY, NEW_DOC),
    );
    expect(await documentRow(stackId, id)).toMatchObject({
      id,
      storage_path: SOURCE_IDENTITY,
      size_bytes: Buffer.byteLength(NEW_DOC, "utf-8"),
    });
  },
);

it.skipIf(skipReason !== false)(
  "answers a later PUT of the re-ingested bytes 200 in the replaced shape, never 409 (D5)",
  async () => {
    const { stackId, id } = await worldAfterPut();
    await reingest(stackId, NEW_DOC);
    const before = await documentCount(stackId);

    setToolResponse([ANSWER]);
    const res = await putFile(app, stackId, id, NEW_DOC, "guide.md");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      documentId: id,
      sourceHash: computeSha256(Buffer.from(NEW_DOC)),
      chunks: 1,
      wikiSourceUpdated: true,
      wikiSource: "updated",
    });
    expect(await documentCount(stackId)).toBe(before);
    expect(await documentRow(stackId, id)).toMatchObject({
      id,
      storage_path: SOURCE_IDENTITY,
      source_hash: computeSha256(Buffer.from(NEW_DOC)),
    });
    expect(await wikiRows(stackId)).toMatchObject([{ source_identity: SOURCE_IDENTITY, content: NEW_DOC }]);
  },
);

it.skipIf(skipReason !== false)(
  "leaves the upload and Class I replacement path intact: one row, bytes-hash, in place",
  async () => {
    const stackId = await insertStack(uniqueDomain("identity-upload"));
    const uploaded = await uploadVia(app, stackId, "the uploaded body\n", "a.txt");
    expect(await documentRow(stackId, uploaded.id)).toMatchObject({
      source_hash: computeSha256(Buffer.from("the uploaded body\n")),
      filename: "a.txt",
    });

    setToolResponse([ANSWER]);
    const res = await putFile(app, stackId, uploaded.id, "the replacement body\n", "a.txt");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      documentId: uploaded.id,
      sourceHash: computeSha256(Buffer.from("the replacement body\n")),
    });
    expect(await documentCount(stackId)).toBe(1);
    expect((await documentRow(stackId, uploaded.id))?.["source_hash"]).toBe(
      computeSha256(Buffer.from("the replacement body\n")),
    );
  },
);

it.skipIf(skipReason !== false)(
  "keeps the PUT's hash_conflict refusal unchanged when another row holds the bytes",
  async () => {
    const stackId = await insertStack(uniqueDomain("identity-conflict"));
    const a = await uploadVia(app, stackId, "the a body\n", "a.txt");
    const b = await uploadVia(app, stackId, "the b body\n", "b.txt");
    const before = await snapshot(stackId, a.id, a.storagePath);

    const res = await putFile(app, stackId, a.id, "the b body\n", "a.txt");

    expect(res.status).toBe(409);
    expect(res.body["code"]).toBe("hash_conflict");
    expect(res.body["existingDocumentId"]).toBe(b.id);
    expect(res.body["detail"]).toBe(`Replacement content already belongs to document ${b.id}`);
    expect(await snapshot(stackId, a.id, a.storagePath)).toEqual(before);
  },
);
