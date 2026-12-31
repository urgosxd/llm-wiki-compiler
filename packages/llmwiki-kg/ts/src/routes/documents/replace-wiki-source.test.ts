/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.test.ts
 * @description S3, S4 and S7 for the source-replacement route: the wiki-corpus bridge's collaborator
 * contract, the tri-state answer on the 200, and the corpus row left untouched by every refusal.
 *
 * ## Why the collaborator here is a STAND-IN
 *
 * The boundary forbids `kg -> wiki` in every shape, tests included, so this suite cannot import
 * `@repo/wiki`, where the production updater lives. What the KG route OWNS is which transaction,
 * which Stack, which identity and which text reach the collaborator, and what its boolean answer
 * becomes in the 200 body. The stand-in therefore performs the wiki-side statement verbatim (the
 * same columns, the same `retracted_at is null` guard, the same stable-content hash rule), so the
 * row read back here is the corpus row a wiki compile reads. `packages/api` composes the real one.
 */
import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import { afterEach, expect, it } from "vitest";

import { computeSha256 } from "../../core/files.js";
import { setToolResponse } from "../../core/extraction-harness.js";
import { composeSectionChunks } from "../../core/section-chunking.js";
import type { Database } from "../../db.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  database,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../documents-harness.js";
import {
  chunkRows,
  cleanReplaceSuite,
  documentRow,
  freshReplaceApp,
  putFile,
  snapshot,
  uploadVia,
  wikiRows,
  type WikiCorpusRow,
} from "./replace-harness.js";

useDomainPrefix("replace-wiki-source");

/** The replacement bytes every accepted case sends. */
const NEW_BODY = "the replacement body\n";

/** The bytes the fixture upload stores, so the same-hash no-op sends exactly them back. */
const ORIGINAL_BODY = "the original body\n";

/** One entity the extraction answers for the new bytes, so a node is declared. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** The seeded corpus row's `changed_at`: an instant no live write can leave in place. */
const SEEDED_CHANGED_AT = "2020-01-01T00:00:00Z";

/** The response key order S4 fixes. */
const REPLACE_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSourceUpdated",
  "wikiSource",
] as const;

/** What the route hands the wiki corpus for one replacement. */
type WikiUpdater = (
  tx: Database,
  stackId: string,
  sourceIdentity: string,
  content: string,
) => Promise<boolean>;

/** The tri-state S4 publishes about the wiki corpus. */
type WikiSource = "updated" | "not_linked" | "unchanged";

/** A Stack with one uploaded document: the world every case mutates or refuses. */
interface World {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** What one accepted replacement answers, as the body S4 predicts it. */
interface Answer {
  readonly body: string | Buffer;
  readonly chunks: number;
  readonly wikiSource: WikiSource;
}

async function world(app: Express): Promise<World> {
  const stackId = await insertStack(uniqueDomain("wiki-bridge"));
  const uploaded = await uploadVia(app, stackId, ORIGINAL_BODY, "notes.txt");
  return { stackId, ...uploaded };
}

/** The body S4 fixes for one 200, in its declared key order. */
function expectedAnswer(target: World, answer: Answer): Record<string, unknown> {
  const sourceHash = computeSha256(Buffer.from(answer.body));
  return {
    documentId: target.id,
    sourceHash,
    chunks: answer.chunks,
    retiredEdges: [],
    wikiSourceUpdated: answer.wikiSource === "updated",
    wikiSource: answer.wikiSource,
  };
}

/** Asserts the RAW body's keys in the declared order (S4), not just the parsed object's. */
function expectKeyOrder(text: string): void {
  expect(text).toMatch(
    /"documentId".*"sourceHash".*"chunks".*"retiredEdges".*"wikiSourceUpdated".*"wikiSource"/,
  );
}

/** Sends one accepted replacement and asserts the exact 200 body S4 fixes. */
async function putAccepted(app: Express, target: World, answer: Answer): Promise<void> {
  const response = await putFile(app, target.stackId, target.id, answer.body, "notes.txt");
  expect(response.status).toBe(200);
  expect(response.body).toEqual(expectedAnswer(target, answer));
  expect(Object.keys(response.body)).toEqual([...REPLACE_KEYS]);
  expectKeyOrder(response.text);
}

/**
 * The wiki store's own content hash for frontmatter-less content.
 *
 * `hashSourceContent(stableSourceContent(content))` is SHA-256 over `"{}\n"` plus the content,
 * because a document with no frontmatter block parses to an empty meta map.
 */
function wikiContentHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}

/** The wiki-side statement, performed by the stand-in this KG suite is allowed to inject. */
function wikiStandIn(): WikiUpdater {
  return async (tx, stackId, sourceIdentity, content) => {
    const rows = await tx.execute<{ source_identity: string }>(sql`
      update wiki.source_documents
      set content = ${content}, content_hash = ${wikiContentHash(content)},
          size_bytes = ${Buffer.byteLength(content, "utf-8")}, changed_at = now()
      where stack_id = ${stackId} and source_identity = ${sourceIdentity}
        and retracted_at is null
      returning source_identity
    `);
    return rows.length > 0;
  };
}

/** Seeds one live wiki corpus row for a document, at the seeded instant. */
async function seedWikiRow(stackId: string, storagePath: string, content: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at)
      values (${stackId}, ${storagePath}, 'Seeded title', 'notes.txt', ${content},
              ${wikiContentHash(content)}, ${Buffer.byteLength(content, "utf-8")},
              ${SEEDED_CHANGED_AT}::timestamptz)
    `),
  );
}

/** Marks the corpus row of a document retracted, the way the wiki removal door does. */
async function retractWikiRow(stackId: string, storagePath: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      update wiki.source_documents set retracted_at = now()
      where stack_id = ${stackId} and source_identity = ${storagePath}
    `),
  );
}

/** Seeds one stored block row for a corpus row, so a capture that must NOT run is observable. */
async function seedWikiBlock(stackId: string, storagePath: string, block: string): Promise<void> {
  const hash = createHash("sha256").update(block, "utf-8").digest("hex");
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.fenced_blocks
        (stack_id, source_identity, content_hash, occurrence, position, block, kind, lang)
      values (${stackId}, ${storagePath}, ${hash}, 1, 0, ${block}, 'code', 'ts')
    `),
  );
}

/** The Stack's corpus rows AND block rows, as the no-op and rollback cases compare them. */
async function wikiState(stackId: string): Promise<Record<string, unknown>> {
  const blocks = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<Record<string, unknown>>(sql`
      select source_identity, block, kind, lang, occurrence, position, content_hash
      from wiki.fenced_blocks where stack_id = ${stackId}
      order by source_identity, occurrence
    `),
  );
  return { rows: await wikiRows(stackId), blocks: blocks.map((row) => ({ ...row })) };
}

/** Whether the corpus row's `changed_at` moved past the seeded instant. */
async function changedAtAdvanced(stackId: string): Promise<boolean> {
  const rows = await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ advanced: boolean }>(sql`
      select (changed_at > ${SEEDED_CHANGED_AT}::timestamptz) as advanced
      from wiki.source_documents where stack_id = ${stackId}
    `),
  );
  return rows[0]?.advanced === true;
}

/**
 * Sends one accepted replacement for a world whose corpus row was seeded first.
 *
 * @param app - The app under test.
 * @param target - The document being replaced.
 * @param wikiSource - What the 200 must report for the corpus.
 * @param arrange - Optional extra seeding step between the row and its capture.
 * @returns The corpus rows as they stood immediately before the request.
 */
async function putOverSeededRow(
  app: Express,
  target: World,
  wikiSource: WikiSource,
  arrange?: (target: World) => Promise<void>,
): Promise<readonly WikiCorpusRow[]> {
  await seedWikiRow(target.stackId, target.storagePath, "the old wiki body\n");
  if (arrange !== undefined) await arrange(target);
  const before = await wikiRows(target.stackId);
  setToolResponse([ANSWER]);
  await putAccepted(app, target, { body: NEW_BODY, chunks: 1, wikiSource });
  return before;
}

/** One replacement request over a seeded corpus row, with both sides' pre-state captured. */
interface Seeded {
  readonly target: World;
  readonly before: Record<string, unknown>;
  readonly beforeWiki: Record<string, unknown>;
}

/** Seeds a live corpus row (and optionally one stored block), then captures both pre-states. */
async function seedAndSnapshot(
  app: Express,
  options: { readonly content?: string; readonly block?: string } = {},
): Promise<Seeded> {
  const target = await world(app);
  await seedWikiRow(target.stackId, target.storagePath, options.content ?? "the old wiki body\n");
  if (options.block !== undefined) {
    await seedWikiBlock(target.stackId, target.storagePath, options.block);
  }
  return {
    target,
    before: await snapshot(target.stackId, target.id, target.storagePath),
    beforeWiki: await wikiState(target.stackId),
  };
}

/** Sends one accepted replacement and asserts a 500 with the replacement and corpus unchanged. */
async function expectRolledBack(app: Express, seeded: Seeded): Promise<void> {
  const { stackId, id, storagePath } = seeded.target;
  const response = await putFile(app, stackId, id, NEW_BODY, "notes.txt");
  expect(response.status).toBe(500);
  expect(await snapshot(stackId, id, storagePath)).toEqual(seeded.before);
  expect(await wikiState(stackId)).toEqual(seeded.beforeWiki);
}

/** One refusal's request, as its arranging closure built it. */
interface Refusal {
  readonly documentId: string;
  readonly body: string | Buffer;
  readonly filename: string;
  readonly status: number;
  readonly expected: Record<string, unknown>;
}

/** Asserts a refusal against a world that holds a live corpus row, snapshotting the whole world. */
async function expectRefusedUnchanged(
  arrange: (target: World, app: Express) => Promise<Refusal>,
): Promise<void> {
  const app = await freshReplaceApp(wikiStandIn());
  const target = await world(app);
  await seedWikiRow(target.stackId, target.storagePath, "the old wiki body\n");
  const refusal = await arrange(target, app);
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(
    app,
    target.stackId,
    refusal.documentId,
    refusal.body,
    refusal.filename,
  );
  expect(response.status).toBe(refusal.status);
  expect(response.body).toEqual(refusal.expected);
  expect(response.body).not.toHaveProperty("wikiSource");
  expect(response.body).not.toHaveProperty("wikiSourceUpdated");
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
}

afterEach(async () => {
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("S3: a live matching corpus row is rewritten and reported updated", async () => {
  const app = await freshReplaceApp(wikiStandIn());
  const target = await world(app);
  await putOverSeededRow(app, target, "updated");

  const rows = await wikiRows(target.stackId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    source_identity: target.storagePath,
    title: "Seeded title",
    filename: "notes.txt",
    content: NEW_BODY,
    content_hash: wikiContentHash(NEW_BODY),
    size_bytes: Buffer.byteLength(NEW_BODY, "utf-8"),
    retracted_at: null,
  });
  expect(await changedAtAdvanced(target.stackId)).toBe(true);
  expect((await documentRow(target.stackId, target.id))?.["source_hash"]).toBe(
    computeSha256(Buffer.from(NEW_BODY)),
  );
  const chunks = composeSectionChunks(NEW_BODY, { title: "notes.txt" });
  expect(chunks).toHaveLength(1);
  expect(await chunkRows(target.stackId, target.id)).toEqual([
    { chunk_index: 0, content: chunks[0] ?? "" },
  ]);
});

it.skipIf(skipReason !== false)("S3: the collaborator gets the storage path as identity and the full text", async () => {
  const calls: { stackId: string; sourceIdentity: string; content: string }[] = [];
  const app = await freshReplaceApp(async (_tx, stackId, sourceIdentity, content) => {
    calls.push({ stackId, sourceIdentity, content });
    return true;
  });
  const target = await world(app);
  setToolResponse([ANSWER]);
  await putAccepted(app, target, { body: NEW_BODY, chunks: 1, wikiSource: "updated" });

  expect(calls).toEqual([
    { stackId: target.stackId, sourceIdentity: target.storagePath, content: NEW_BODY },
  ]);
});

it.skipIf(skipReason !== false)("S4: no corpus row answers not_linked and writes none", async () => {
  const app = await freshReplaceApp(wikiStandIn());
  const target = await world(app);
  setToolResponse([ANSWER]);
  await putAccepted(app, target, { body: NEW_BODY, chunks: 1, wikiSource: "not_linked" });

  expect(await wikiState(target.stackId)).toEqual({ rows: [], blocks: [] });
});

it.skipIf(skipReason !== false)("S3: a retracted corpus row is not resurrected", async () => {
  const app = await freshReplaceApp(wikiStandIn());
  const target = await world(app);
  const before = await putOverSeededRow(app, target, "not_linked", (subject) =>
    retractWikiRow(subject.stackId, subject.storagePath),
  );

  expect(await wikiRows(target.stackId)).toEqual(before);
  expect((await wikiRows(target.stackId))[0]?.content).toBe("the old wiki body\n");
});

it.skipIf(skipReason !== false)("S4: a same-hash no-op answers unchanged and leaves the corpus alone", async () => {
  const app = await freshReplaceApp(wikiStandIn());
  const seeded = await seedAndSnapshot(app, {
    content: "a totally different old wiki body\n",
    block: "```ts\nconst stale = 9;\n```",
  });
  const stored = await chunkRows(seeded.target.stackId, seeded.target.id);
  await putAccepted(app, seeded.target, {
    body: ORIGINAL_BODY,
    chunks: stored.length,
    wikiSource: "unchanged",
  });

  const { stackId, id, storagePath } = seeded.target;
  expect(await snapshot(stackId, id, storagePath)).toEqual(seeded.before);
  expect(await wikiState(stackId)).toEqual(seeded.beforeWiki);
});

it.skipIf(skipReason !== false)("S4: a same-hash no-op with no corpus row is also unchanged", async () => {
  const app = await freshReplaceApp(wikiStandIn());
  const target = await world(app);
  const stored = await chunkRows(target.stackId, target.id);
  await putAccepted(app, target, {
    body: ORIGINAL_BODY,
    chunks: stored.length,
    wikiSource: "unchanged",
  });

  expect(await wikiRows(target.stackId)).toEqual([]);
});

it.skipIf(skipReason !== false)("S4: the unwired router answers not_linked even with a live row", async () => {
  const app = await freshReplaceApp();
  const target = await world(app);
  const before = await putOverSeededRow(app, target, "not_linked");

  expect(await wikiRows(target.stackId)).toEqual(before);
});

it.skipIf(skipReason !== false)("S3: a collaborator failure rolls the whole replacement back", async () => {
  const app = await freshReplaceApp(async () => {
    throw new Error("wiki corpus rejected the write");
  });
  const seeded = await seedAndSnapshot(app);
  setToolResponse([ANSWER]);
  await expectRolledBack(app, seeded);
});

it.skipIf(skipReason !== false)("S3: a LATE failure rolls back the replacement AND the written corpus row", async () => {
  const write = wikiStandIn();
  const app = await freshReplaceApp(async (tx, stackId, sourceIdentity, content) => {
    await write(tx, stackId, sourceIdentity, content);
    throw new Error("failure after the wiki row was touched");
  });
  const seeded = await seedAndSnapshot(app, { block: "```ts\nconst stale = 9;\n```" });
  setToolResponse([ANSWER]);
  await expectRolledBack(app, seeded);
});

it.skipIf(skipReason !== false)("S7: document_not_found leaves the corpus row unchanged", async () => {
  await expectRefusedUnchanged(async (target) => {
    const missing = randomUUID();
    return {
      documentId: missing,
      body: NEW_BODY,
      filename: "notes.txt",
      status: 404,
      expected: {
        detail: `Document ${missing} not found in Stack ${target.stackId}`,
        code: "document_not_found",
      },
    };
  });
});

it.skipIf(skipReason !== false)("S7: hash_conflict leaves the corpus row unchanged", async () => {
  await expectRefusedUnchanged(async (target, app) => {
    const sibling = await uploadVia(app, target.stackId, "a sibling body\n", "sibling.txt");
    return {
      documentId: target.id,
      body: "a sibling body\n",
      filename: "notes.txt",
      status: 409,
      expected: {
        detail: `Replacement content already belongs to document ${sibling.id}`,
        code: "hash_conflict",
        existingDocumentId: sibling.id,
      },
    };
  });
});

it.skipIf(skipReason !== false)("S7: extension_mismatch leaves the corpus row unchanged", async () => {
  await expectRefusedUnchanged(async (target) => ({
    documentId: target.id,
    body: NEW_BODY,
    filename: "notes.md",
    status: 409,
    expected: {
      detail: "Replacement file extension does not match the stored document extension",
      code: "extension_mismatch",
    },
  }));
});

it.skipIf(skipReason !== false)("S7: already_superseded leaves the corpus row unchanged", async () => {
  await expectRefusedUnchanged(async (target) => {
    await withFixtureTenant(database(), { stackId: target.stackId }, (tx) =>
      tx.execute(sql`
        update stack_documents
        set superseded_at = now(), superseded_by = 'the replacement document'
        where id = ${target.id}::uuid
      `),
    );
    return {
      documentId: target.id,
      body: NEW_BODY,
      filename: "notes.txt",
      status: 409,
      expected: {
        detail: `Document ${target.id} is already superseded`,
        code: "already_superseded",
      },
    };
  });
});

it.skipIf(skipReason !== false)("S7: invalid_file leaves the corpus row unchanged", async () => {
  await expectRefusedUnchanged(async (target) => ({
    documentId: target.id,
    body: Buffer.from(""),
    filename: "notes.txt",
    status: 400,
    expected: { detail: "Uploaded file is empty", code: "invalid_file" },
  }));
});
