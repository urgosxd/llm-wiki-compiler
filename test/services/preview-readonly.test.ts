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
    const db = createDatabase(client);
    const tables = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'wiki' order by table_name`,
    );
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const name = String(table.table_name);
      const counted = await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from wiki.${name}`));
      counts[name] = Number(counted[0]?.n ?? 0);
    }
    return counts;
  } finally {
    await client.end({ timeout: 10 });
  }
}

describe("the preview is read-only on one token in one root (S2)", () => {
  it("moves nothing when previewed, and moves the tree and the rows when THAT token is justified", async () => {
    const root = await scratchProjectRoot("preview-readonly-");
    roots.push(root);
    const stackId = process.env.AKS_STACK_ID ?? "";
    const handle = await startHost({
      viewerSnapshot: await buildViewerSnapshot(root),
      port: 0,
      projectRoot: root,
    });
    const origin = `http://${handle.host}:${handle.port}`;
    try {
      const record = await createPendingResolution({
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

      const treeBefore = await fingerprintTree(root);
      const rowsBefore = await everyTableCount();
      // Preconditions: the instruments must be able to see something before their silence counts.
      expect(treeBefore.size).toBeGreaterThan(0);
      expect(Object.keys(rowsBefore).length).toBeGreaterThan(0);
      expect(rowsBefore["pages"]).toBe(0);
      expect(rowsBefore["source_documents"]).toBe(0);

      const preview = await fetch(`${origin}/api/ingest/resolutions/${record.token}/preview`, { method: "POST" });
      expect(preview.status).toBe(200);
      // The answer names THIS token, so the read it proved is the read measured above.
      expect(((await preview.json()) as { token?: string }).token).toBe(record.token);

      expect(changedPaths(treeBefore, await fingerprintTree(root))).toEqual([]);
      expect(await everyTableCount()).toEqual(rowsBefore);

      // NEGATIVE CONTROL: the OTHER decision, on the SAME token, in the SAME root.
      const justify = await fetch(`${origin}/api/ingest/resolutions/${record.token}/justify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ motive: "the probe justifies the claim it just previewed" }),
      });
      expect(justify.status).toBe(200);

      const treeAfter = await fingerprintTree(root);
      const rowsAfter = await everyTableCount();
      const moved = changedPaths(treeBefore, treeAfter);
      expect(moved.length).toBeGreaterThan(0);
      expect(moved.some((relative) => relative.startsWith("sources/"))).toBe(true);
      expect(rowsAfter["pages"]).toBe(1);
      expect(rowsAfter["source_documents"]).toBe(1);
      expect(rowsAfter).not.toEqual(rowsBefore);
    } finally {
      await handle.close();
    }
  }, 60_000);
});
