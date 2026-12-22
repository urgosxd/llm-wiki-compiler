/**
 * @file packages/api/src/host/documents-replace-wiki-compile.test.ts
 * @description S5 of `odd/tasks/wiki-corpus-bridge.md`: after a replacement that answers
 * `wikiSource: "updated"`, the wiki compile (`POST /api/compile`) regenerates the page body from
 * the REPLACED `wiki.source_documents` row — the new fact reaches the generation prompt's SOURCE
 * MATERIAL and the old precondition does not, and the served page body is the model's new answer.
 *
 * ## Why this lane, and not the KG or compiler suites
 *
 * Those two prove one half each and substitute the other: the KG frames run a stand-in collaborator
 * because their schema has no wiki corpus, and the compiler suites stage the corpus row directly.
 * The composition root lives HERE — `packages/api` is the only package that may name both
 * dimensions — so this file boots the REAL host (`server.ts` `createGraphApp()` injecting
 * `updateSourceDocumentContent`) and reaches it over a real listener: the replacement is the wire
 * request a client sends, and the compile is the route a panel calls.
 *
 * ## Why the document lives in both corpora
 *
 * The bridge's correspondence is `wiki.source_documents.source_identity = stack_documents.storage_path`
 * (`api-source-identity-read.ts`). The document is therefore seeded the way a compiler ingest leaves
 * it: the KG row at the upload path the replacement route keeps, and the wiki row `saveSourceDocument`
 * writes under that same identity. A document that existed in only one corpus would prove nothing
 * about the bridge.
 *
 * ## Why no vendor is reached
 *
 * Both halves call a model. The KG replacement's extraction goes through the shared fetch stub, and
 * the compile's extraction and page generation through the shared provider spies. Everything the
 * assertions read — change detection, prompt assembly, the page sink — is production code.
 */
// FIRST: the provider environment and this process's own database, before any module reads config.
import { setToolResponse } from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { computeSha256 } from "../../../llmwiki-kg/ts/src/core/files.js";
import { saveSourceDocument } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import { withPageSource } from "../../../wiki/src/dimensions/wiki/page-source-seam.js";
import { getPage } from "../../../wiki/src/pages/list.js";
import { stubCompileProvider } from "../../../../test/fixtures/compile-provider.js";
import {
  cleanupRetractionHosts,
  startRetractionHost,
  withDatabase,
  type HostWorld,
  type WireAnswer,
} from "./retraction-harness.js";

/** The concept the stubbed extractor reports, and the slug its page is published under. */
const CONCEPT = "Gateway";
const SLUG = "gateway";

/** The precondition the OLD corpus row states: the fact a replacement retires. */
const OLD_PRECONDITION = "The gateway requires a live certificate before it opens.";

/** The fact the REPLACED corpus row states instead. */
const NEW_FACT = "The gateway signs every request with a rotating key.";

/** The two versions of the source document, as its markdown frontmatter and body. */
const OLD_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\n${OLD_PRECONDITION}\n`;
const NEW_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\n${NEW_FACT}\n`;

/** The page body the model writes from each version of the material. */
const OLD_BODY = `${OLD_PRECONDITION} ^[gateway.md]`;
const NEW_BODY = `${NEW_FACT} ^[gateway.md]`;

/** The replacement the KG extraction stub answers with: one declaration, no relationships. */
const EXTRACTION_ANSWER = { triplets: [], entities: [{ type: "role", name: "gateway" }] };

/** The ONE document both corpora hold, and the temp dir the replacement writes its bytes under. */
interface World extends HostWorld {
  readonly documentId: string;
  readonly uploadRoot: string;
}

/** The REAL `fetch`, taken at module load: the fetch stub answers provider paths, not our wire. */
const WIRE_FETCH = globalThis.fetch;

/** The process directory this suite restores in teardown, so no case leaves the tree elsewhere. */
const ORIGINAL_CWD = process.cwd();

/** Every temp upload dir this file created, removed by the teardown below. */
const uploadRoots: string[] = [];

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("documents-replace-wiki-compile");

afterEach(async () => {
  process.chdir(ORIGINAL_CWD);
  for (const dir of uploadRoots.splice(0)) await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});
afterEach(cleanupRetractionHosts);

/**
 * Seed the document in BOTH corpora: the KG row at its upload path, and the wiki row that path feeds.
 *
 * The document id is chosen HERE and embedded in the storage path, because that is the path the
 * upload route derives (`uploads/{stackId}/{documentId}{ext}`) and the id the replacement route
 * addresses. The wiki row is written by the production writer, under that same identity — the
 * correspondence `wiki.source_documents.source_identity = stack_documents.storage_path`.
 *
 * @param stackId - The Stack the document belongs to.
 * @returns The document id and its storage path (the wiki identity).
 */
async function seedBothCorpora(stackId: string): Promise<{ documentId: string; storagePath: string }> {
  const documentId = randomUUID();
  const storagePath = `uploads/${stackId}/${documentId}.md`;
  await withDatabase(async (db) => {
    await db.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${documentId}::uuid, ${stackId}, ${"gateway.md"}, ${storagePath},
              ${Buffer.byteLength(OLD_SOURCE, "utf-8")}, ${computeSha256(Buffer.from(OLD_SOURCE))})
    `);
    await saveSourceDocument(db, stackId, {
      title: "Gateway",
      source: storagePath,
      document: OLD_SOURCE,
    });
  });
  return { documentId, storagePath };
}

/** Boot a real host over a scratch project whose Stack holds the document in both corpora. */
async function bootWorld(): Promise<World> {
  const uploadRoot = await mkdtemp(path.join(tmpdir(), "bridge-uploads-"));
  uploadRoots.push(uploadRoot);
  const world = await startRetractionHost("bridge-compile-");
  return { ...world, ...(await seedBothCorpora(world.stackId)), uploadRoot };
}

/**
 * Stub the model boundary: the fetch stub answers the KG replacement, the spies answer the compile.
 *
 * @param prompts - Receives every completion prompt the run hands the model, in arrival order.
 * @param bodyOf - The page body the model answers with, read at call time so a case can change it.
 */
function stubProvider(prompts: string[], bodyOf: () => string): void {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  setToolResponse([EXTRACTION_ANSWER]);
  stubCompileProvider({
    extraction: () =>
      JSON.stringify({ concepts: [{ concept: CONCEPT, summary: "Summary.", is_new: true }] }),
    body: (system) => {
      prompts.push(system);
      return bodyOf();
    },
  });
}

/** `POST /api/compile?stackId=` on the real listener, the route a panel calls. */
async function compileWiki(world: World): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}/api/compile?stackId=${world.stackId}`, {
    method: "POST",
    headers: { origin: world.origin },
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The multipart replacement a client sends, on the document's own path and extension. */
async function putReplacement(world: World): Promise<WireAnswer> {
  const form = new FormData();
  form.append("file", new Blob([NEW_SOURCE], { type: "text/markdown" }), "gateway.md");
  const res = await WIRE_FETCH(
    `${world.origin}/stacks/${world.stackId}/documents/${world.documentId}`,
    { method: "PUT", body: form },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The served page body the Stack's row-backed wiki holds, read through the public page seam. */
async function servedBody(world: World): Promise<string> {
  const env = { ...process.env, AKS_STACK_ID: world.stackId };
  return await withPageSource(env, async (source) => {
    if (source === undefined) throw new Error("the Stack resolved no row-backed page source");
    const page = await getPage(world.root, { pageDirectory: "concepts", slug: SLUG }, source);
    return page?.body ?? "";
  });
}

/** The generation prompts a run published, distinguished from other completions by their subject. */
function generationPrompts(prompts: readonly string[]): string[] {
  return prompts.filter((prompt) => prompt.includes("Concept to write about:"));
}

/** The SOURCE MATERIAL section of a page-generation prompt, delimiters excluded. */
function materialOf(prompt: string): string {
  const start = prompt.indexOf("--- SOURCE MATERIAL ---");
  const end = prompt.indexOf("--- END SOURCE MATERIAL ---");
  return start === -1 || end === -1 ? "" : prompt.slice(start, end);
}

describe("a replacement feeds the wiki compile (S5)", () => {
  it("regenerates the page body from the replaced corpus row, through the real host", async () => {
    const world = await bootWorld();
    const prompts: string[] = [];
    let body = OLD_BODY;
    stubProvider(prompts, () => body);

    // The world before the replacement: the OLD material reached the prompt and the page.
    expect((await compileWiki(world)).status).toBe(200);
    const before = generationPrompts(prompts);
    expect(before).toHaveLength(1);
    expect(materialOf(before[0] ?? "")).toContain(OLD_PRECONDITION);
    expect(materialOf(before[0] ?? "")).not.toContain(NEW_FACT);
    expect(await servedBody(world)).toContain(OLD_PRECONDITION);

    // The replacement: its bytes land under the temp upload dir, never in the checkout.
    prompts.length = 0;
    process.chdir(world.uploadRoot);
    const put = await putReplacement(world);
    process.chdir(ORIGINAL_CWD);
    expect(put.status).toBe(200);
    expect(put.body["wikiSource"]).toBe("updated");
    expect(put.body["wikiSourceUpdated"]).toBe(true);

    // The compile reads the UPDATED row, and the served page is the model's new answer.
    body = NEW_BODY;
    expect((await compileWiki(world)).status).toBe(200);
    const after = generationPrompts(prompts);
    expect(after).toHaveLength(1);
    expect(materialOf(after[0] ?? "")).toContain(NEW_FACT);
    expect(materialOf(after[0] ?? "")).not.toContain(OLD_PRECONDITION);
    const served = await servedBody(world);
    expect(served).toContain(NEW_BODY);
    expect(served).not.toContain(OLD_PRECONDITION);
  }, 180_000);
});
