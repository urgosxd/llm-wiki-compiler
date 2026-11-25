/**
 * @file test/services/preview-readonly.test.ts
 * @description S2 of `odd/tasks/job-lint-and-artifact-preview.md`: the preview must be READ-ONLY,
 * and this is the strict form of that proof.
 *
 * ## Why this file exists next to `packages/api/src/host/api-resolutions.test.ts`
 *
 * That suite asserts the same property, but each of its cases starts its own host over its own
 * scratch root, so its read-only case and its `justify` case are DIFFERENT tokens: the control
 * shows the instruments are live, not that they were live on the token that was measured. A
 * preview that wrote only for token X would pass there. Here ONE token in ONE project root is
 * measured end to end:
 *
 * 1. a fingerprint of the WHOLE tree (every file, recursive, sha256 of its bytes) and the row
 *    count of EVERY `wiki.*` table, taken before the preview;
 * 2. the preview;
 * 3. the same fingerprint and the same counts, which must be identical — nothing created, nothing
 *    written, nothing deleted, not one row;
 * 4. a `justify` of THAT SAME token, which must move the tree and take `pages` and
 *    `source_documents` from 0 to 1.
 *
 * Step 4 is what keeps steps 1-3 from being vacuous: if the instruments could not see a write,
 * the same instruments would not see the commit either.
 *
 * ## Why the whole tree and every table, rather than three hand-picked signals
 *
 * The handler reads through `readPendingResolution` and nothing else, but that is a claim about
 * the code, and a claim about the code cannot be its own evidence. A hand-picked pair of tables
 * answers "did THIS commit's rows appear"; the whole tree plus every row in the schema answers
 * "did anything at all happen", which is the property S2 asks for. The three named signals are
 * still asserted below, so a failure says which one moved.
 */
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createClient, createDatabase } from "@repo/kg/db";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost } from "../../packages/api/src/host/server.js";
import type { StoredWikiWrite } from "../../packages/wiki/src/dimensions/wiki/store-dimension.js";
import { createPendingResolution } from "../../packages/wiki/src/services/resolution/pending-store.js";
import { changedPaths, fingerprintTree } from "../fixtures/tree-fingerprint.js";
import { useStackEnv } from "../fixtures/stack-env.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";
import { DATABASE_URL } from "../fixtures/kg-postgres.js";

/** The held document, deliberately unlike anything a compile would regenerate. */
const HELD_DOCUMENT = "---\ntitle: Probe Held\n---\n\nrelease 5.0 supersedes the contested claim\n";
/** The prepared write the record holds, replayed verbatim by the justify that commits it. */
const HELD_ARTIFACT: StoredWikiWrite = {
  input: {
    source: "https://example.test/held",
    title: "Probe Held",
    document: HELD_DOCUMENT,
    body: "release 5.0 supersedes the contested claim",
  },
  slug: "probe-held",
  writeStatus: "created",
};
/** The finding the record carries to the decision surface. */
const HELD_FINDING_ID = "wf:0000000000000f01";
/** Every project root this suite created, removed in teardown. */
const roots: string[] = [];

useStackEnv("preview-readonly");

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** The drizzle handle the counts below run on, taken from the factory rather than re-imported. */
type Database = ReturnType<typeof createDatabase>;

/**
 * The row count of every table in the `wiki` schema, by table name.
 *
 * Counted across the SCHEMA rather than for one Stack: the property under test is that a preview
 * touches no stored state at all, and a per-Stack count would not notice a row written against
 * another Stack. This process owns its database (test/fixtures/per-run-database.ts), so "every
 * table" is a legitimate scope.
 *
 * @returns The row count per table name.
 */
async function everyTableCount(): Promise<Record<string, number>> {
  const client = createClient(DATABASE_URL, 5);
  try {
    return await countEveryTable(createDatabase(client));
  } finally {
    await client.end({ timeout: 10 });
  }
}

/**
 * Count the rows of every table the catalog names.
 *
 * @param db - The drizzle handle to count on.
 * @returns The row count per table name.
 */
async function countEveryTable(db: Database): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const name of await wikiTableNames(db)) counts[name] = await countInTable(db, name);
  return counts;
}

/**
 * The `wiki` schema's table names, in the catalog's own order.
 *
 * @param db - The drizzle handle to read the catalog with.
 * @returns The table names.
 */
async function wikiTableNames(db: Database): Promise<string[]> {
  const tables = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'wiki' order by table_name`,
  );
  return tables.map((table) => String(table.table_name));
}

/**
 * The row count of one `wiki` table.
 *
 * @param db - The drizzle handle to count on.
 * @param name - The table name, taken from the catalog and never from a case.
 * @returns The row count.
 */
async function countInTable(db: Database, name: string): Promise<number> {
  const counted = await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from wiki.${name}`));
  return Number(counted[0]?.n ?? 0);
}

/**
 * Start the host over the scratch root, as the origin its routes are reached by.
 *
 * @param root - The scratch project the host serves.
 * @returns The origin, and the close the case must run in its `finally`.
 */
async function boundHostOver(root: string): Promise<{ readonly origin: string; readonly close: () => Promise<void> }> {
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
  });
  return { origin: `http://${handle.host}:${handle.port}`, close: () => handle.close() };
}

/**
 * The one held record the probe previews and then justifies.
 *
 * @param root - The scratch project the record is written into.
 * @param stackId - The Stack the harness installed for this case.
 * @returns The created record, token included.
 */
async function heldProbeRecord(root: string, stackId: string) {
  return createPendingResolution({
    root,
    stackId,
    resolutionKeys: [HELD_FINDING_ID],
    evidenceFingerprints: [""],
    findingIds: [HELD_FINDING_ID],
    remediation: [
      {
        findingId: HELD_FINDING_ID,
        whatIsWrong: "the held document restates a superseded claim Reported at sources/probe-held.md:4: restated",
        whatMustChange: "replace the restated claim with the current one, then re-ingest the document",
      },
    ],
    artifact: HELD_ARTIFACT,
  });
}

/**
 * The preconditions that make the silence meaningful: an instrument has to see a tree and a schema
 * before its not moving counts as evidence.
 *
 * @param tree - The fingerprint taken before the preview.
 * @param rows - The row counts taken before the preview.
 */
function expectInstrumentsLive(tree: Map<string, string>, rows: Record<string, number>): void {
  expect(tree.size).toBeGreaterThan(0);
  expect(Object.keys(rows).length).toBeGreaterThan(0);
  expect(rows["pages"]).toBe(0);
  expect(rows["source_documents"]).toBe(0);
}

/**
 * POST a preview and assert it answered 200 naming the token it was asked about.
 *
 * @param origin - The bound host's origin.
 * @param token - The held token to preview.
 */
async function expectPreviewAnswered(origin: string, token: string): Promise<void> {
  const preview = await fetch(`${origin}/api/ingest/resolutions/${token}/preview`, { method: "POST" });
  expect(preview.status).toBe(200);
  // The answer names THIS token, so the read it proved is the read measured above.
  expect(((await preview.json()) as { token?: string }).token).toBe(token);
}

/**
 * POST the decision that commits one token, asserting it was admitted.
 *
 * @param origin - The bound host's origin.
 * @param token - The held token to justify.
 */
async function expectJustified(origin: string, token: string): Promise<void> {
  const justify = await fetch(`${origin}/api/ingest/resolutions/${token}/justify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ motive: "the probe justifies the claim it just previewed" }),
  });
  expect(justify.status).toBe(200);
}

/**
 * The three signals a commit moves, and the directory it must write into.
 *
 * @param moved - The paths that changed across the justification.
 * @param rows - The row counts taken after it.
 * @param rowsBefore - The row counts taken before the preview, which must differ.
 */
function expectCommitMoved(
  moved: readonly string[],
  rows: Record<string, number>,
  rowsBefore: Record<string, number>,
): void {
  expect(moved.length).toBeGreaterThan(0);
  expect(moved.some((relative) => relative.startsWith("sources/"))).toBe(true);
  expect(rows["pages"]).toBe(1);
  expect(rows["source_documents"]).toBe(1);
  expect(rows).not.toEqual(rowsBefore);
}

/**
 * The one case is a sequence of four steps, and written inline it outgrew the project's 40-line
 * house rule. Each step is a named function above — the instruments' preconditions, the preview,
 * the justification, the commit's three signals — so the case below reads as the sequence this
 * file's header describes. No assertion moved out of the suite: they are the same assertions, in
 * the same order.
 */
describe("the preview is read-only on one token in one root (S2)", () => {
  it("moves nothing when previewed, and moves the tree and the rows when THAT token is justified", async () => {
    const root = await scratchProjectRoot("preview-readonly-");
    roots.push(root);
    const stackId = process.env.AKS_STACK_ID ?? "";
    const host = await boundHostOver(root);
    try {
      const record = await heldProbeRecord(root, stackId);

      const treeBefore = await fingerprintTree(root);
      const rowsBefore = await everyTableCount();
      expectInstrumentsLive(treeBefore, rowsBefore);

      await expectPreviewAnswered(host.origin, record.token);

      expect(await changedPaths(treeBefore, await fingerprintTree(root))).toEqual([]);
      expect(await everyTableCount()).toEqual(rowsBefore);

      // NEGATIVE CONTROL: the OTHER decision, on the SAME token, in the SAME root.
      await expectJustified(host.origin, record.token);

      const treeAfter = await fingerprintTree(root);
      const rowsAfter = await everyTableCount();
      expectCommitMoved(changedPaths(treeBefore, treeAfter), rowsAfter, rowsBefore);
    } finally {
      await host.close();
    }
  }, 60_000);
});
