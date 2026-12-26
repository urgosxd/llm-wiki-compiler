/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-assessment-fixtures.ts
 * @description Shared world builder and drivers for the Class II `PUT` assessment suites: a Stack
 * with one live source document, its live wiki corpus row, the production router wired to this
 * process's pool, and the readers a case checks the post-replacement step with.
 *
 * ## Why the classification runtime defaults to `undefined`
 *
 * Turning the contradiction engine ON opens both JEV doors at once (`TYPESAFE_API_KEY` is the
 * credential BOTH runtimes read), so a suite that wants the engine reachable and wants the socket it
 * stubs to answer ONLY the engine's pair judgement injects the classification runtime it wants —
 * `() => undefined`, a scripted double, or the production factory — through the router's own
 * dependency. Nothing here patches an internal.
 *
 * Fixtures and drivers only: nothing here asserts a claim about the code under test.
 */
import "../../core/extraction-provider-env.js";

import { createHash, randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";

import { classified } from "../../core/contradiction/contradiction-test-fixtures.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
import { parseJevConfig } from "../../core/jev/config.js";
import type { JevDecisionClient } from "../../core/jev/types.js";
import { readContradictionFindings } from "../../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../../core/lint/contradiction-store.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import { bindCallerStack } from "../../core/stack_resolver.js";
import { createTransactionRunner } from "../../db.js";
import type { Database } from "../../db.js";
import type { ClassificationRuntime } from "../ingest/classify-stage.js";
import { createDocumentsRouter } from "../documents.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  database,
  deleteFixtureRows,
  deps,
  insertStack,
  uniqueDomain,
} from "../documents-harness.js";
import { tenantRows } from "./replace-harness.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";

/** The source identity the Class II document stores in `stack_documents.storage_path`. */
export const SOURCE_IDENTITY = "text://docs/guide";

/** The seeded original bytes; a same-hash PUT against them is the 200 no-op. */
export const ORIGINAL_DOC = "the original source body\n";

/** The replacement bytes every accepted case sends. */
export const NEW_DOC = "the replacement manual body\n";

/** The seeded live wiki corpus body, so the corpus update is observable. */
export const OLD_WIKI_DOC = "the old wiki body\n";

/** The instant every seeded corpus row carries, so a write that leaves it is visible. */
export const SEEDED_CHANGED_AT = "2020-01-01T00:00:00Z";

/** One Class II document this suite seeded directly, as a text ingest would leave it. */
export interface Class2World {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** The wiki store's own content hash for frontmatter-less content. */
function wikiContentHash(content: string): string {
  return createHash("sha256").update(`{}\n${content}`, "utf-8").digest("hex");
}

/** The read-only probe the production host injects: a live corpus row must match the identity. */
const liveProbe: WikiSourceProbe = async (tx: Database, stackId: string, identity: string) => {
  const rows = await tx.execute<{ source_identity: string }>(sql`
    select source_identity from wiki.source_documents
    where stack_id = ${stackId} and source_identity = ${identity} and retracted_at is null limit 1
  `);
  return rows.length > 0;
};

/** The wiki-side updater statement, performed by the stand-in this KG suite may inject. */
const wikiUpdater: WikiSourceUpdate = async (tx, stackId, identity, content) => {
  const rows = await tx.execute<{ source_identity: string }>(sql`
    update wiki.source_documents
    set content = ${content}, content_hash = ${wikiContentHash(content)},
        size_bytes = ${Buffer.byteLength(content, "utf-8")}, changed_at = now()
    where stack_id = ${stackId} and source_identity = ${identity} and retracted_at is null
    returning source_identity
  `);
  return rows.length > 0;
};

/** The runtimes the router resolves, when a case wants to decide them itself. */
export interface Class2AppOptions {
  /** The decision runtime factory; omitted means classification is UNCONFIGURED. */
  readonly classification?: () => ClassificationRuntime | undefined;
  /** The contradiction engine's factory; omitted means the router's environment default. */
  readonly contradictions?: () => ContradictionRuntime | undefined;
}

/**
 * Builds the router under test: the real documents router, a bounded runner on this process's pool,
 * the live-wiki collaborators, and whichever runtimes the case asked for.
 *
 * @param options - The runtime factories; classification defaults to UNCONFIGURED.
 * @returns The Express app a case drives over HTTP.
 */
function class2App(options: Class2AppOptions): Express {
  const app = express();
  app.use(express.json({ strict: false }));
  app.use(
    createDocumentsRouter({
      ...deps(),
      run: createTransactionRunner(database()),
      wikiSourceUpdate: wikiUpdater,
      wikiSourceProbe: liveProbe,
      classification: options.classification ?? (() => undefined),
      ...(options.contradictions === undefined ? {} : { contradictions: options.contradictions }),
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ detail: "Not Found" });
  });
  return app;
}

/** Deletes the fixture rows, installs the recording fetch stub and builds the app. */
export async function freshClass2App(options: Class2AppOptions = {}): Promise<Express> {
  await deleteFixtureRows();
  installFetchStub();
  return class2App(options);
}

/** The decision runtime a case injects: a client double plus the shipped thresholds. */
export function classifierRuntime(client: JevDecisionClient): ClassificationRuntime {
  return { client, config: parseJevConfig({}) };
}

/** Every `classification_state` the Stack's entity rows carry, ordered by identity key. */
export async function classificationStates(stackId: string): Promise<readonly string[]> {
  const rows = await tenantRows<{ classification_state: string | null }>(
    stackId,
    sql`
      select classification_state from ontology_entities
      where stack_id = ${stackId} order by identity_key
    `,
  );
  return rows.map((row) => String(row.classification_state));
}

/** Turns the fetch stub back off and removes every fixture row and file. */
export async function cleanClass2Suite(): Promise<void> {
  uninstallFetchStub();
  await deleteFixtureRows();
}

/** Seeds one Class II document row and one old chunk, as a text ingest leaves it. */
async function seedSourceRow(stackId: string): Promise<string> {
  const id = randomUUID();
  await withFixtureTenant(database(), { stackId }, async (tx) => {
    await tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${id}::uuid, ${stackId}, 'Guide', ${SOURCE_IDENTITY},
              ${Buffer.byteLength(ORIGINAL_DOC, "utf-8")}, ${computeSha256(Buffer.from(ORIGINAL_DOC))})
    `);
    await tx.execute(sql`
      insert into document_chunks (document_id, stack_id, chunk_index, content, content_hash, token_count)
      values (${id}::uuid, ${stackId}, 0, ${ORIGINAL_DOC.trim()}, ${computeSha256(Buffer.from(ORIGINAL_DOC))}, 3)
    `);
  });
  return id;
}

/** Seeds one live `wiki.source_documents` row matching the document's stored identity. */
async function seedLiveWikiRow(stackId: string): Promise<void> {
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at, retracted_at)
      values (${stackId}, ${SOURCE_IDENTITY}, 'Guide', 'guide.md', ${OLD_WIKI_DOC},
              ${wikiContentHash(OLD_WIKI_DOC)}, ${Buffer.byteLength(OLD_WIKI_DOC, "utf-8")},
              ${SEEDED_CHANGED_AT}::timestamptz, null)
    `),
  );
}

/** The complete Class II world: a Stack, a live source document, its chunk and its wiki row. */
export async function seedClass2World(): Promise<Class2World> {
  const stackId = await insertStack(uniqueDomain("replace-assessment"));
  const id = await seedSourceRow(stackId);
  await seedLiveWikiRow(stackId);
  return { stackId, id, storagePath: SOURCE_IDENTITY };
}

/**
 * The vendor's answer to the engine's pair judgement: a direct contradiction in the tolerable band,
 * so the run keeps the finding at `MEDIUM` and nothing is withheld.
 *
 * @returns The socket answer for one System One call.
 */
export function mildSystemOne(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(classified("direct_contradiction", 0.9, "moderate")), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/**
 * The socket answer of a vendor that cannot be reached: the billed assessment fails.
 *
 * @returns A rejected request, as a dead socket produces.
 */
export function failingSystemOne(): Promise<Response> {
  return Promise.reject(new Error("socket down"));
}

/** The Stack's persisted contradiction findings, read through the store's own reader. */
export async function storedFindings(stackId: string): Promise<readonly StoredContradictionFinding[]> {
  const run = createTransactionRunner(database());
  return run(async (tx) => {
    await bindCallerStack(tx, stackId, null);
    return readContradictionFindings(tx, stackId);
  });
}

/** How many `kg_evidence` rows the Stack holds for one document. */
export async function evidenceCount(stackId: string, documentId: string): Promise<number> {
  const rows = await tenantRows<{ n: number }>(
    stackId,
    sql`
      select count(*)::int as n from kg_evidence
      where stack_id = ${stackId} and document_id = ${documentId}::uuid
    `,
  );
  return rows[0]?.n ?? 0;
}
