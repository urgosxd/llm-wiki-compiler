/**
 * @file src/dimensions/wiki/source-documents-retraction.test.ts
 * @description T1 of `odd/tasks/source-removal-via-ingest.md` (S2, S4): the retraction
 * RECORD, and the one property that makes it a deletion mechanism rather than a flag
 * nobody reads.
 *
 * ## What each case is anchored on
 *
 * S2 says the deletion must travel the existing `sources/` reconcile path, so there is
 * one implementation of "a source is gone". That path starts at the compile's change
 * detector, which is `listSourceDocuments` (`sourceDocumentsChangeSource`), and the
 * detector's only rule is that an identity ABSENT from the listing is a deleted source.
 * So the load-bearing case here is the first one: a retracted row stops being listed.
 * Everything else about retraction is bookkeeping around that fact.
 *
 * ## Why a real database
 *
 * The marker lives in `wiki.source_documents`, under forced row-level security, read and
 * written on a transaction bound to a Stack. A fake handle would prove that a string was
 * passed to a stub; it would prove nothing about the tenant binding or about the
 * idempotence of the `retracted_at is null` predicate, which are the two things that can
 * actually go wrong. The harness is the one the neighbouring dimension suites use.
 *
 * ## Why `sourceRetractionState` is asked instead of reading the column
 *
 * The three-way answer IS the public contract S4 rests on: "already removed" and "never
 * ingested" are the two answers a client must be able to tell apart, and a suite that
 * read `retracted_at` directly would be pinning storage rather than that contract. The
 * one case that reads the column does so for the fact no answer exposes -- that a second
 * retraction does not rewrite the instant -- and says why there.
 */
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { provisionStack, wikiReachable } from "../../../../../test/fixtures/stack-harness.js";
import type { KgPostgresHarness } from "../../../../../test/fixtures/kg-postgres.js";
import {
  listSourceDocuments,
  markSourceRetracted,
  saveSourceDocument,
  sourceRetractionState,
} from "./source-documents-store.js";

/** The wiki schema must exist for these cases to mean anything. */
const harnessReachable = await wikiReachable("src-retraction");

/** The source identity every case in this file starts from. */
const SOURCE = "https://a.test/1";

/**
 * Ingest the standard document, and retract it when the case starts from a retraction.
 *
 * Shared so no case re-states the two statements: an ingest here is three arguments and
 * a slugified title, and repeating it is how the cases would drift apart.
 *
 * @param harness - The provisioned Stack.
 * @param retract - When true, also mark the source retracted.
 */
async function ingest(harness: KgPostgresHarness, retract = false): Promise<void> {
  const document = { source: SOURCE, title: "Alpha", document: "---\ntitle: Alpha\n---\n\nbody" };
  await saveSourceDocument(harness.db, harness.stackId, document);
  if (retract) await markSourceRetracted(harness.db, harness.stackId, SOURCE);
}

/** The stored instant, read straight from the row, for the case about not rewriting it. */
async function retractedAt(harness: KgPostgresHarness): Promise<string | null> {
  const rows = await harness.db.execute<{ at: string | null }>(
    sql`select retracted_at::text as at from wiki.source_documents
        where stack_id = ${harness.stackId} and source_identity = ${SOURCE}`,
  );
  return rows[0]?.at ?? null;
}

describe.skipIf(!harnessReachable)("a retracted source stops being a source", () => {
  it("drops out of the listing the compile's change detector reads", async () => {
    const { harness, release } = await provisionStack("src-retraction");
    try {
      await ingest(harness, true);

      const listed = await listSourceDocuments(harness.db, harness.stackId);

      // This emptiness IS the deletion: the detector treats an identity it does not see
      // as a deleted source, which is how the reconcile path orphans pages and retires
      // the graph rows the source alone supported (S2).
      expect(listed).toEqual([]);
    } finally {
      await release();
    }
  });

  it("answers ingested, then retracted, then absent for a source never written", async () => {
    const { harness, release } = await provisionStack("src-retraction");
    try {
      await ingest(harness);
      const before = await sourceRetractionState(harness.db, harness.stackId, SOURCE);
      await markSourceRetracted(harness.db, harness.stackId, SOURCE);

      const after = await sourceRetractionState(harness.db, harness.stackId, SOURCE);
      const never = await sourceRetractionState(harness.db, harness.stackId, "https://never.test/1");

      // The last two answers are the ones S4 forbids conflating: a second removal must
      // not fail, and removing something never ingested must be a named refusal.
      expect([before, after, never]).toEqual(["ingested", "retracted", "absent"]);
    } finally {
      await release();
    }
  });
});

describe.skipIf(!harnessReachable)("the retraction mark is reversible and idempotent", () => {
  it("revives a retracted source when it is ingested again", async () => {
    const { harness, release } = await provisionStack("src-retraction");
    try {
      await ingest(harness, true);
      await ingest(harness);

      const state = await sourceRetractionState(harness.db, harness.stackId, SOURCE);
      const listed = await listSourceDocuments(harness.db, harness.stackId);

      // Without the revive, a retracted document could never come back: every later
      // ingest would write a row the detector still treats as deleted.
      expect(state).toBe("ingested");
      expect(listed.map((row) => row.sourceIdentity)).toEqual([SOURCE]);
    } finally {
      await release();
    }
  });

  it("changes no row on a second retraction and keeps the first instant", async () => {
    const { harness, release } = await provisionStack("src-retraction");
    try {
      await ingest(harness);
      const first = await markSourceRetracted(harness.db, harness.stackId, SOURCE);
      const stamped = await retractedAt(harness);

      const second = await markSourceRetracted(harness.db, harness.stackId, SOURCE);

      // The count is the public answer; the instant is read because "0 rows" alone would
      // also be satisfied by a statement that rewrote the timestamp in place, and a
      // retraction that moved its own instant would make the record a lie.
      expect([first, second, stamped === null]).toEqual([1, 0, false]);
      expect(await retractedAt(harness)).toBe(stamped);
    } finally {
      await release();
    }
  });
});
