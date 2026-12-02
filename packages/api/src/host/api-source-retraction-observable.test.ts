/**
 * @file packages/api/src/host/api-source-retraction-observable.test.ts
 * @description A retracted source must be DISTINGUISHABLE from one that was never ingested, through
 * the public read a panel calls: `WikiStatus.sourceDocuments` on the registered `wiki_status` tool.
 *
 * ## The fact this file exists for
 *
 * Deleting a source RETRACTS it. The graph hard-deletes by cascade, while the wiki's own row stays
 * and is marked (`retracted_at`, cleared on re-ingest at `source-documents-store.ts:296`). That mark
 * exists precisely so "removed" stays distinguishable from "never ingested" — and until this unit it
 * was INVISIBLE through every public read: `wiki_status` counted on-disk files and never reported a
 * per-identity state, and the listing seam filtered `retracted_at is null`, so a retracted row left
 * no trace at all. The state was queryable and unreachable.
 *
 * ## Why every reading goes through `callTool(buildServer(root), "wiki_status", …)`
 *
 * The same surface `api-source-retraction-both-dimensions.test.ts` reads (there at `:281`, harness
 * imported at `:71`). A status assembled directly would prove the collector, not the tool: the
 * member is only reachable to a panel if the tool's own seam hands the states over.
 *
 * ## Why the WRITES are not HTTP
 *
 * Two statements, not a pipeline: an ingest that writes the wiki dimension's row (the store function
 * the ingest coordinator calls) and the seeded graph row the real `DELETE` needs in order to answer.
 * The removal itself IS the real endpoint over a real listener, because the mark is written by that
 * handler and nowhere else. What this file measures is the READ, so spending a provider double and a
 * full compile to reach a row would add variance without adding a claim.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import { readIngestJob } from "@repo/wiki/job-store";
import { saveSourceDocument } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";
import { withSourceDocuments } from "../../../wiki/src/dimensions/wiki/page-source-seam.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  seedDocumentRow,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { expectPerRunDatabase } from "../../../../test/fixtures/per-run-database-assertions.js";
import { buildServer, callTool } from "../../../../test/fixtures/mcp-test-env.js";

// One Stack per case, installed in `process.env` and restored afterwards, so no case reads another's
// rows and the `DELETE` handler marks a row in the Stack the case names.
useStackEnv("api-source-observable");

/**
 * Declare, per case, that every row this file writes and reads lives in THIS PROCESS'S OWN database.
 *
 * Two of the five readings are exactly the shape a leftover row can fake: "an identity absent from
 * the array was never ingested" and "state: live" are both satisfied by any row that happens to be
 * there, so an inherited database would make those readings pass for a reason unrelated to the code.
 *
 * The isolation is not invented here, it is inherited from the harness this file resolves through:
 * `test/fixtures/kg-postgres.ts:60` imports `perRunDatabase`, `:77` calls it while the module is
 * still evaluating, and `packages/llmwiki-kg/ts/src/testing/per-run-database.ts:570-576` CREATES a
 * database named `llmwiki_suite_<stamp>_<pid>_<random>` (`:139-143`) and replays the schema into it.
 * `test/fixtures/per-run-database.ts:89-95` then publishes that URL into BOTH variables the reads
 * below use: `AKS_DATABASE_URL` (what `createDimensionsDatabase()` reads with no argument, which is
 * how `withDatabase` reaches the rows) and `LLMWIKI_TEST_DATABASE_URL` (what `testDatabaseUrl()`
 * reads, which is what `useStackEnv` hands the code under test). Asserting it keeps that premise in
 * the file instead of in a reader's memory: a fallback to the shared database fails HERE, by name.
 */
beforeEach(() => {
  expectPerRunDatabase(process.env["AKS_DATABASE_URL"] ?? "");
});

afterEach(cleanupRetractionHosts);

/**
 * The `wiki_status` members this file reads.
 *
 * Declared HERE rather than imported, so the readings below are assertions about the tool's answer
 * and not about this file's agreement with the interface. `sourceDocuments` is optional in the
 * declaration too, because a reading that cannot tell "absent" from "empty" is the failure this
 * unit is about.
 */
interface StatusView {
  readonly sources: number;
  readonly sourceDocuments?: ReadonlyArray<{
    readonly identity: string;
    readonly state: string;
  }>;
}

/** The scratch project, the Stack, and the three identities the cases reason about. */
interface World extends HostWorld {
  /** Ingested and left alone: the LIVE reading. */
  readonly alfa: string;
  /** Ingested, then removed through the real endpoint: the RETRACTED reading. */
  readonly zeta: string;
  /** Never ingested, in a Stack that holds rows: the NEVER-INGESTED reading. */
  readonly never: string;
}

/**
 * Boot a host over a scratch project holding ONE on-disk source.
 *
 * The file is not decoration: `WikiStatus.sources` counts the selected `sources/` listing, so a
 * project with none would report `0` and a case asserting "the number did not move" would be
 * satisfied by an implementation that moved it. With one file the expected value is `1` on both
 * sides of the removal, and the assertion can name it.
 *
 * `Zeta.md` and `alfa.md` are the two identities whose CODE-UNIT order and locale order disagree:
 * `Z` (90) sorts before `a` (97) by code unit, while any collation that folds case or language
 * ranks `alfa` first. A fixture that agreed under both would not be able to catch `localeCompare`.
 *
 * @returns The bound world.
 */
async function bootWorld(): Promise<World> {
  const world = await startRetractionHost("observable-", async (root) => {
    await writeFile(path.join(root, "sources", "keep.md"), "---\ntitle: Keep\n---\n\nkept\n", "utf-8");
  });
  return {
    ...world,
    alfa: path.join(world.root, "alfa.md"),
    zeta: path.join(world.root, "Zeta.md"),
    never: path.join(world.root, "nunca.md"),
  };
}

/**
 * Write one document row, exactly as an ingest of the wiki dimension leaves it.
 *
 * @param world - The world whose Stack receives the row.
 * @param identity - Source identity; the row's key together with the Stack.
 * @param title - Title, whose slug becomes the stored filename.
 */
async function ingest(world: World, identity: string, title: string): Promise<void> {
  // The SAME source text on both calls of the re-ingest case, because identical bytes are what makes
  // "coming back" the only reason to write: the store reports `unchanged` for a live row and updates
  // a row that still carries its retraction mark.
  await withDatabase((db) =>
    saveSourceDocument(db, world.stackId, {
      source: identity,
      title,
      document: `---\ntitle: ${title}\n---\n\n${title} body\n`,
    }),
  );
}

/**
 * Give the identity one graph row, which is what makes it removable.
 *
 * The `DELETE` route decides on `stack_documents` alone (`countDocuments`), and refuses an identity
 * it cannot name there. The wiki row the mark goes on is written by {@link ingest}, and both
 * dimensions agreeing is what the real path looks like after an ingest.
 *
 * @param world - The world whose Stack receives the row.
 * @param identity - Source identity, recorded as `storage_path`.
 */
async function seedGraphRow(world: World, identity: string): Promise<void> {
  await seedDocumentRow(identity, `hash-${path.basename(identity)}`);
}

/** `wiki_status`, called as the registered MCP tool with the Stack the caller names. */
async function wikiStatus(world: World): Promise<StatusView> {
  const envelope = await callTool(buildServer(world.root), "wiki_status", {
    stackId: world.stackId,
  });
  return envelope.structuredContent?.result as StatusView;
}

/**
 * Remove one identity through the real endpoint, and wait for the reconciliation compile it enqueues.
 *
 * The mark is committed in the removal's own transaction, so the wait is not what makes the state
 * durable — it keeps a background compile from running beside the next read.
 *
 * @param world - The world to remove the identity from.
 * @param identity - Source identity to retract.
 */
async function removeSource(world: World, identity: string): Promise<void> {
  const answer = await deleteSource(world, identity);
  expect(answer.status).toBe(202);
  const jobId = String(answer.body["jobId"]);
  const deadline = Date.now() + 20_000;
  for (;;) {
    const job = await withDatabase((db) => readIngestJob(db, world.stackId, jobId));
    if (job === undefined || isSettled(job) || Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("a source the Stack holds reads live (S1)", () => {
  it("reports it in sourceDocuments with state live", async () => {
    const world = await bootWorld();
    await ingest(world, world.alfa, "Alfa");

    const status = await wikiStatus(world);

    expect(status.sourceDocuments).toEqual([{ identity: world.alfa, state: "live" }]);
  });
});

describe("a removed source reads retracted (S2)", () => {
  it("reports it with state retracted after the real DELETE", async () => {
    const world = await bootWorld();
    await ingest(world, world.zeta, "Zeta");
    await seedGraphRow(world, world.zeta);

    await removeSource(world, world.zeta);
    const status = await wikiStatus(world);

    // The row is still there and now says which kind of gone it is. This is the reading a reader of
    // a missing source needs in order to answer "removed" instead of "never received".
    expect(status.sourceDocuments).toEqual([{ identity: world.zeta, state: "retracted" }]);
  });

  it("leaves that row out of the listing the compile's change detector reads", async () => {
    const world = await bootWorld();
    await ingest(world, world.zeta, "Zeta");
    await seedGraphRow(world, world.zeta);

    await removeSource(world, world.zeta);
    const listed = await withSourceDocuments(process.env, async (listing) =>
      listing === undefined ? [] : (await listing.list()).map((doc) => doc.sourceIdentity),
    );

    // PINNED, not incidental: the `retracted_at is null` filter IS the deletion mechanism — an
    // identity missing from this listing counts as a deleted source and the removal would do
    // nothing if a retracted row were listed. The new state read must sit BESIDE it, not inside it.
    expect(listed).toEqual([]);
  });
});

describe("a source that never arrived is not in the array at all (S3)", () => {
  it("reports the key, and no entry for an identity the Stack never held", async () => {
    const world = await bootWorld();
    await ingest(world, world.alfa, "Alfa");

    const status = await wikiStatus(world);

    // The key PRESENT is what makes the absence of an identity mean "never ingested": with no
    // member at all, the same absence would mean "nobody can tell". Both halves are asserted here.
    expect(status.sourceDocuments).toBeDefined();
    expect(status.sourceDocuments).toEqual([{ identity: world.alfa, state: "live" }]);
    expect((status.sourceDocuments ?? []).map((entry) => entry.identity)).not.toContain(world.never);
  });
});

describe("the mark is reversible by design (S4)", () => {
  it("reads live again after the same identity is ingested again", async () => {
    const world = await bootWorld();
    await ingest(world, world.zeta, "Zeta");
    await seedGraphRow(world, world.zeta);
    await removeSource(world, world.zeta);

    await ingest(world, world.zeta, "Zeta");
    const status = await wikiStatus(world);

    // The store clears the mark on re-ingest (`source-documents-store.ts:296`). Without it a
    // retracted source could never come back: the detector would keep treating it as deleted.
    expect(status.sourceDocuments).toEqual([{ identity: world.zeta, state: "live" }]);
  });
});

describe("the sources count is not what reports this (S5)", () => {
  it("keeps sources the same across a removal", async () => {
    const world = await bootWorld();
    await ingest(world, world.zeta, "Zeta");
    await seedGraphRow(world, world.zeta);

    const before = await wikiStatus(world);
    await removeSource(world, world.zeta);
    const after = await wikiStatus(world);

    // `sources` counts FILES on disk and `sourceDocuments` counts ROWS. Named exactly, because
    // "unchanged" alone would also hold for a row-based count of a population a mark does not move.
    expect(before.sources).toBe(1);
    expect(after.sources).toBe(1);
    expect(after.sourceDocuments?.map((entry) => entry.state)).toEqual(["retracted"]);
  });
});

describe("the array is ordered by code unit (S6)", () => {
  it("sorts Zeta before alfa, which a locale-sensitive order would reverse", async () => {
    const world = await bootWorld();
    await ingest(world, world.alfa, "Alfa");
    await ingest(world, world.zeta, "Zeta");

    const status = await wikiStatus(world);

    // 'Z' is 90 and 'a' is 97, so code-unit ascending puts Zeta first; every collation that folds
    // case ranks alfa first. The order is part of the payload, so two hosts must not disagree
    // (`packages/foundation/src/contradiction-key.ts:30-32`, restated at
    // `docs/high-threat-resolutions.md:333`).
    expect(status.sourceDocuments?.map((entry) => entry.identity)).toEqual([world.zeta, world.alfa]);
  });
});
