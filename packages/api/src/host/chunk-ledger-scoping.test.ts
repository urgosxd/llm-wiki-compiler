/**
 * @file packages/api/src/host/chunk-ledger-scoping.test.ts
 * @description Cross-source scoping at both removal doors: invalidating one source must leave
 * another source with IDENTICAL chunk hashes intact.
 *
 * ## Why this is the second half of the coherence story
 *
 * The coherence cases prove a re-ingest through each door brings its own graph back. That would
 * still hold if the invalidation deleted the whole Stack's ledger, and the header of the shared
 * function claims the opposite: the `(stack_id, source)` key is what makes it safe for siblings.
 * Both files here carry the SAME bytes, so their chunk hashes are identical and the only thing
 * separating their ledger rows is the source identity — which is exactly what that claim rests
 * on, and what a `delete ... where stack_id = ...` alone would break silently.
 *
 * ## Why the counts are read by the probe
 *
 * The ledger has no public read: it is the cache that decides whether extraction is paid for, not
 * a surface any caller observes. The claim here is about those rows surviving, so the evidence is
 * their count per source, through the one instrument `./chunk-ledger-probe.js` exists to be.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

// BEFORE the suite's other imports: it installs the environment they parse once, at load.
import {
  LEDGER_API_KEY,
  NOTE_ANSWER,
  NOTE_BODY,
  bootIngestedWorld,
  cleanupLedgerWorlds,
  createLedgerWire,
  type LedgerWorld,
} from "./chunk-ledger-fixtures.js";
import { afterEach, describe, expect, it } from "vitest";
import { extractedHashCount } from "./chunk-ledger-probe.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

/** The source a case removes, and the sibling whose rows must survive it. */
const SOURCE_A = "a.md";

/** The second source: same bytes as {@link SOURCE_A}, so its chunk hashes collide on purpose. */
const SOURCE_B = "b.md";

/** Two chat calls per source, so the queue holds one pair per ingest and never runs dry. */
const REPEATS = 24;

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("kg-chunk-ledger-scoping");

/** This suite's listener, through the doors' shared request shapes. */
const wire = createLedgerWire();

afterEach(cleanupLedgerWorlds);

/**
 * Ingest the sibling of the source a case removes, and record B's ledger count.
 *
 * @param world - The world, whose first source the boot already ingested.
 * @returns B's recorded count, asserted non-zero so a zero later cannot be a bad read.
 */
async function ingestSibling(world: LedgerWorld): Promise<number> {
  const sibling = sourceOf(world, SOURCE_B);
  expect((await wire.postIngest(world, { source: sibling })).status).toBe(200);
  const beforeB = await extractedHashCount(world.stackId, sibling);
  expect(beforeB).toBeGreaterThan(0);
  return beforeB;
}

/**
 * The public id of the document row one source registered.
 *
 * @param world - The world whose Stack to list.
 * @param name - The file name the case gave the source.
 * @returns The row's id, which the KG delete route addresses.
 */
async function documentIdOf(world: LedgerWorld, name: string): Promise<string> {
  const rows = await wire.documentsOf(world, LEDGER_API_KEY);
  const stem = name.replace(".md", "");
  const row = rows.find((candidate) => String(candidate["filename"]).includes(stem));
  expect(row, `no document row for ${name}`).toBeDefined();
  return String(row?.["id"]);
}

/**
 * The absolute path of one of the world's sources.
 *
 * @param world - The world the boot created.
 * @param name - The file name the case gave it.
 * @returns Its absolute path, which is the ledger's `source` identity.
 */
function sourceOf(world: LedgerWorld, name: string): string {
  return world.paths[name] ?? "";
}

describe("the shared ledger invalidation stays scoped to one source", () => {
  it("door 1: retracting A leaves B's ledger rows untouched", async () => {
    const { world } = await bootBothSources();
    const beforeB = await ingestSibling(world);

    const removal = await wire.postIngest(world, {
      source: sourceOf(world, SOURCE_A),
      retract: true,
    });
    expect(removal.status).toBe(200);
    expect(removal.body["retraction"]).toMatchObject({ status: "removed" });

    expect(await extractedHashCount(world.stackId, sourceOf(world, SOURCE_A))).toBe(0);
    expect(await extractedHashCount(world.stackId, sourceOf(world, SOURCE_B))).toBe(beforeB);
  }, 180_000);

  it("door 2: deleting A's document leaves B's ledger rows untouched", async () => {
    const { world } = await bootBothSources();
    const beforeB = await ingestSibling(world);

    const docId = await documentIdOf(world, SOURCE_A);
    const res = await wire.deleteDocument(world, docId, LEDGER_API_KEY);
    expect(res.status).toBe(204);

    expect(await extractedHashCount(world.stackId, sourceOf(world, SOURCE_B))).toBe(beforeB);
    expect(await extractedHashCount(world.stackId, sourceOf(world, SOURCE_A))).toBe(0);
  }, 180_000);
});

/** Boot the world whose scratch project holds both colliding sources, A already ingested. */
async function bootBothSources(): Promise<{ readonly world: LedgerWorld }> {
  const files = { [SOURCE_A]: NOTE_BODY, [SOURCE_B]: NOTE_BODY };
  return bootIngestedWorld("ledger-scope-", files, NOTE_ANSWER, REPEATS);
}
