/**
 * @file test/wiki-pages-compile-source-guard.test.ts
 * @description W1 (S4): compile's wiki page upsert must not overwrite a page owned by
 * another source when slugs collide.
 *
 * Ingest owns rows whose `source_identity` is set; compile writes rows with
 * `source_identity` NULL. A compiled page that declares its contributing sources must
 * only replace a source-owned row when that source is among them. Writes that declare
 * no sources (in-place rewrites such as orphan marking) keep the existing update path.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, expect, it, vi } from "vitest";

import { createWikiStoreDimension } from "../packages/wiki/src/dimensions/wiki/database.js";
import {
  deleteStoredPage,
  getStoredPage,
  listStoredPages,
  listStoredPagesUnfiltered,
} from "../packages/wiki/src/dimensions/wiki/page-store.js";
import {
  createPageOwnershipGuard,
  createPageWriteSink,
} from "../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { applyCompilePageWritesLocked } from "../packages/wiki/src/compiler/compile-write.js";
import { generateSeedPages } from "../packages/wiki/src/compiler/seed-pages.js";
import { buildDefaultSchema } from "../packages/wiki/src/schema/defaults.js";
import type { SchemaConfig } from "../packages/wiki/src/schema/index.js";
import * as llm from "../packages/wiki/src/utils/llm.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";
import type { DimensionInput } from "../packages/wiki/src/dimensions/types.js";
import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { emptyGeneration } from "./fixtures/seed-pages-harness.js";

const harness = await createKgPostgresHarness(`wiki-source-guard-${randomUUID().slice(0, 8)}`);
const root = await mkdtemp(path.join(tmpdir(), "wiki-source-guard-"));

afterAll(async () => {
  await harness.cleanup();
  await rm(root, { recursive: true, force: true });
});

/** Refuse to continue without a database: an unreachable harness proves nothing. */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the source guard proof is void").toBe(
    true,
  );
}

/** One `wiki.pages` row as this suite reads it back. */
type StoredFields = {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly source_identity: string | null;
  readonly orphaned: boolean;
};

/** Read the stored row fields for one slug of this Stack. */
async function rowOf(slug: string): Promise<StoredFields | undefined> {
  const rows = await harness.db.execute<StoredFields>(sql`
    select title, summary, body, source_identity, orphaned
    from wiki.pages
    where stack_id = ${harness.stackId}::uuid
      and page_directory = 'concepts' and slug = ${slug}
  `);
  return rows[0];
}

/** Ingest one source through the real wiki store dimension. */
async function ingest(title: string, source: string, body: string): Promise<void> {
  const dimension = createWikiStoreDimension({ stackId: harness.stackId, db: harness.db, root });
  const input: DimensionInput = {
    source,
    title,
    document: `${buildFrontmatter({ title })}\n\n${body}\n`,
    body,
  };
  await dimension.commit(await dimension.prepare(input));
}

/** Render a page body with the given frontmatter fields. */
function rendered(fields: Record<string, unknown>, prose: string): string {
  return `${buildFrontmatter(fields)}\n\n${prose}\n`;
}

/** The compile-side row writer for this Stack. */
function sink() {
  return createPageWriteSink(harness.db, harness.stackId);
}

it("keeps a source-owned page when a foreign source's compiled page collides on slug", async () => {
  requireDatabase();
  await ingest("Shared Topic", "src://alpha", "alpha body");
  await sink()({
    directory: "concepts",
    slug: "shared-topic",
    body: rendered(
      { title: "Compiled Shared Topic", summary: "compiled summary", sources: ["src://beta"] },
      "beta prose",
    ),
  });
  expect(await rowOf("shared-topic")).toMatchObject({
    title: "Shared Topic",
    summary: "",
    body: "alpha body",
    source_identity: "src://alpha",
  });
  const page = await getStoredPage(harness.db, harness.stackId, "concepts", "shared-topic");
  expect(page?.title).toBe("Shared Topic");
}, 30_000);

it("updates a source-owned page when the compiled page declares that source", async () => {
  requireDatabase();
  await ingest("Owned Topic", "src://same", "source body");
  await sink()({
    directory: "concepts",
    slug: "owned-topic",
    body: rendered(
      { title: "Compiled Owned Topic", summary: "compiled summary", sources: ["src://same"] },
      "compiled prose",
    ),
  });
  const row = await rowOf("owned-topic");
  expect(row).toMatchObject({
    title: "Compiled Owned Topic",
    summary: "compiled summary",
    source_identity: "src://same",
  });
  expect(row?.body).toContain("compiled prose");
}, 30_000);

it("creates and updates a compiled page that owns its own slug", async () => {
  requireDatabase();
  await sink()({
    directory: "concepts",
    slug: "fresh-concept",
    body: rendered({ title: "Fresh Concept", summary: "first", sources: ["src://beta"] }, "first prose"),
  });
  expect(await rowOf("fresh-concept")).toMatchObject({
    title: "Fresh Concept",
    summary: "first",
    source_identity: null,
  });
  await sink()({
    directory: "concepts",
    slug: "fresh-concept",
    body: rendered({ title: "Renamed Concept", summary: "second", sources: ["src://beta"] }, "second prose"),
  });
  expect(await rowOf("fresh-concept")).toMatchObject({
    title: "Renamed Concept",
    summary: "second",
    source_identity: null,
  });
  const listed = await listStoredPages(harness.db, harness.stackId, 200);
  expect(listed.filter((page) => page.slug === "fresh-concept")).toHaveLength(1);
}, 30_000);

it("keeps the existing update path when the page declares no sources", async () => {
  requireDatabase();
  await ingest("Legacy Topic", "src://legacy", "legacy body");
  await sink()({
    directory: "concepts",
    slug: "legacy-topic",
    body: rendered({ title: "Legacy Topic", summary: "from rewrite" }, "rewritten body"),
  });
  const row = await rowOf("legacy-topic");
  expect(row).toMatchObject({ summary: "from rewrite", source_identity: "src://legacy" });
  expect(row?.body).toContain("rewritten body");
}, 30_000);

it("leaves orphan marking and deletion unaffected", async () => {
  requireDatabase();
  await sink()({
    directory: "concepts",
    slug: "orphan-target",
    body: rendered({ title: "Orphan Target", sources: [] }, "prose"),
  });
  await sink()({
    directory: "concepts",
    slug: "orphan-target",
    body: rendered({ title: "Orphan Target", orphaned: true }, "prose"),
  });
  expect((await rowOf("orphan-target"))?.orphaned).toBe(true);
  expect((await listStoredPages(harness.db, harness.stackId, 200)).map((page) => page.slug)).not.toContain(
    "orphan-target",
  );
  const all = await listStoredPagesUnfiltered(harness.db, harness.stackId);
  expect(all.find((page) => page.slug === "orphan-target")?.orphaned).toBe(true);
  await deleteStoredPage(harness.db, harness.stackId, "concepts", "orphan-target");
  expect(await getStoredPage(harness.db, harness.stackId, "concepts", "orphan-target")).toBeUndefined();
}, 30_000);

it("still lets an in-place rewrite mark a source-owned page orphaned", async () => {
  requireDatabase();
  await ingest("Orphan Owned", "src://orphan-owner", "owner body");
  await sink()({
    directory: "concepts",
    slug: "orphan-owned",
    body: rendered({ title: "Orphan Owned", orphaned: true }, "owner body"),
  });
  const row = await rowOf("orphan-owned");
  expect(row?.orphaned).toBe(true);
  expect(row?.source_identity).toBe("src://orphan-owner");
}, 30_000);

it("skips a foreign-owned slug through the compile ownership guard", async () => {
  requireDatabase();
  await ingest("Guarded Topic", "src://owner", "owner body");
  const guard = async (request: { directory: string; slug: string; body: string }) =>
    request.slug === "guarded-topic" ? "source:foreign-owned" : undefined;
  const writes = [
    {
      namespace: "concepts" as const,
      slug: "guarded-topic",
      body: rendered({ title: "Guarded", sources: ["src://other"] }, "other prose"),
    },
    {
      namespace: "concepts" as const,
      slug: "allowed-topic",
      body: rendered({ title: "Allowed", sources: ["src://other"] }, "allowed prose"),
    },
  ];
  const { skipped } = await applyCompilePageWritesLocked(root, writes, {
    pageSink: sink(),
    pageRemover: async () => {},
    pageOwnershipGuard: guard,
  });
  expect(skipped).toHaveLength(1);
  expect(skipped[0]?.item.slug).toBe("guarded-topic");
  expect(skipped[0]?.reason).toBe("source:foreign-owned");
  expect((await rowOf("guarded-topic"))?.body).toBe("owner body");
  expect((await rowOf("allowed-topic"))?.title).toBe("Allowed");
}, 30_000);

it("guards only a slug owned by a source the page does not declare", async () => {
  requireDatabase();
  await ingest("Guard Criterion", "src://guard-owner", "owner body");
  const guard = createPageOwnershipGuard(harness.db, harness.stackId);
  const bodyOf = (sources?: readonly string[]) =>
    rendered({ title: "Guard Criterion", ...(sources === undefined ? {} : { sources }) }, "prose");
  const request = (slug: string, body: string) => ({ directory: "concepts", slug, body });
  expect(await guard(request("guard-criterion", bodyOf(["src://other"])))).toBe("source:foreign-owned");
  expect(await guard(request("guard-criterion", bodyOf(["src://guard-owner"])))).toBeUndefined();
  expect(await guard(request("guard-criterion", bodyOf()))).toBeUndefined();
  expect(await guard(request("no-such-slug", bodyOf(["src://other"])))).toBeUndefined();
}, 30_000);

it("forwards the real ownership guard through seed-page generation", async () => {
  requireDatabase();
  await ingest("Probe Blocked Seed", "src://seed-owner", "owner body");
  const before = await rowOf("probe-blocked-seed");
  const schema: SchemaConfig = {
    ...buildDefaultSchema(),
    seedPages: [
      { title: "Probe Blocked Seed", kind: "overview", summary: "Blocked seed." },
      { title: "Probe Allowed Seed", kind: "overview", summary: "Allowed seed." },
    ],
  };
  const spy = vi.spyOn(llm, "callClaude").mockResolvedValue("## Body\n\nA seed page body.\n");
  const generation = emptyGeneration();
  try {
    await generateSeedPages(
      root,
      schema,
      generation,
      undefined,
      sink(),
      async () => {},
      undefined,
      undefined,
      createPageOwnershipGuard(harness.db, harness.stackId),
    );
  } finally {
    spy.mockRestore();
  }
  expect(generation.seedSlugs).toEqual(["probe-allowed-seed"]);
  expect(generation.errors).toContain('Page "probe-blocked-seed" skipped — source:foreign-owned');
  expect(await rowOf("probe-blocked-seed")).toEqual(before);
  expect((await rowOf("probe-allowed-seed"))?.source_identity).toBeNull();
}, 30_000);
