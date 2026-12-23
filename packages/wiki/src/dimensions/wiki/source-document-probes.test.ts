/**
 * @file src/dimensions/wiki/source-document-probes.test.ts
 * @description S2/S7: the production live-wiki-row probe (verifier regression probes).
 */
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import { provisionStack } from "../../../../../test/fixtures/stack-harness.js";
import { hasLiveSourceDocument, updateSourceDocumentContent } from "./source-document-content.js";
import { markSourceRetracted, saveSourceDocument } from "./source-documents-store.js";

const SOURCE = "https://probe.test/guide";
const OTHER = "https://probe.test/other";
const DOC = "---\ntitle: Guide\n---\n\nbody v1\n";
const cleanups: (() => Promise<void>)[] = [];

async function stack(label: string): Promise<KgPostgresHarness> {
  const harness = (await provisionStack(label)).harness;
  cleanups.push(() => harness.cleanup());
  expect(harness.reachable, "no database reached this worker").toBe(true);
  return harness;
}
async function ingest(harness: KgPostgresHarness, source: string): Promise<void> {
  await saveSourceDocument(harness.db, harness.stackId, { title: "Guide", document: DOC, source });
}
async function probe(harness: KgPostgresHarness, stackId: string, identity: string): Promise<boolean> {
  return await harness.db.transaction((tx) => hasLiveSourceDocument(tx as unknown as DatabaseHandle, stackId, identity));
}
async function digest(harness: KgPostgresHarness): Promise<string> {
  const rows = await harness.db.execute<Record<string, unknown>>(sql`
    select
      (select coalesce(string_agg(source_identity || '|' || content_hash || '|' || coalesce(retracted_at::text,''), ',' order by source_identity), '')
         from wiki.source_documents where stack_id = ${harness.stackId}) as docs,
      (select coalesce(string_agg(source_identity || '|' || content_hash || '|' || occurrence::text, ',' order by source_identity, occurrence), '')
         from wiki.fenced_blocks where stack_id = ${harness.stackId}) as blocks`);
  return JSON.stringify(rows[0]);
}
afterEach(async () => { for (const cleanup of cleanups) await cleanup(); cleanups.length = 0; });

describe("hasLiveSourceDocument", () => {
  it("true for a live matching row", async () => {
    const h = await stack("probe-live"); await ingest(h, SOURCE);
    expect(await probe(h, h.stackId, SOURCE)).toBe(true);
  });
  it("false for an absent row", async () => {
    const h = await stack("probe-absent");
    expect(await probe(h, h.stackId, SOURCE)).toBe(false);
  });
  it("false for a different identity in the same stack", async () => {
    const h = await stack("probe-other-id"); await ingest(h, OTHER);
    expect(await probe(h, h.stackId, SOURCE)).toBe(false);
  });
  it("false for the same identity in another stack", async () => {
    const a = await stack("probe-tenant-a"); const b = await stack("probe-tenant-b"); await ingest(b, SOURCE);
    expect(await probe(a, a.stackId, SOURCE)).toBe(false);
    expect(await probe(b, b.stackId, SOURCE)).toBe(true);
  });
  it("false for a retracted row and matches the updater predicate", async () => {
    const h = await stack("probe-retracted"); await ingest(h, SOURCE);
    await markSourceRetracted(h.db, h.stackId, SOURCE);
    expect(await probe(h, h.stackId, SOURCE)).toBe(false);
    const updated = await h.db.transaction((tx) =>
      updateSourceDocumentContent(tx as unknown as DatabaseHandle, h.stackId, SOURCE, "new body\n"));
    expect(updated).toBe(false);
  });
  it("writes nothing", async () => {
    const h = await stack("probe-readonly"); await ingest(h, SOURCE); await ingest(h, OTHER);
    const before = await digest(h);
    expect(await probe(h, h.stackId, SOURCE)).toBe(true);
    expect(await probe(h, h.stackId, "https://probe.test/none")).toBe(false);
    expect(await digest(h)).toBe(before);
  });
});
