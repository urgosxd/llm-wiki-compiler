/**
 * @file test/dimensions/source-identity-consequence.test.ts
 * @description A trivially different source string is a DIFFERENT document, so the
 * Stack's corpus grows a row instead of the first row being overwritten.
 *
 * ## Why this consequence needs its own file
 *
 * The identity is the caller's string verbatim, never normalised, keyed by
 * `primary key (stack_id, source_identity)`. That is documented intent:
 * `SOURCES_CONTRACT.md:58` calls `source` the "Source identity (URL, file path, or
 * any stable producer-chosen URI). Used for re-ingest idempotency", and
 * `docs/ingest-api-contract.md:1319` says the stored string is kept "verbatim ...
 * Never recomposed from a base URL, never URL-encoded, never trimmed".
 *
 * `source-documents-store.test.ts` pins the idempotent direction (one identity,
 * re-ingested -> one row). These cases pin the opposite consequence, which nothing
 * asserted: a fragment, a letter case, or a reordered query is a SECOND identity,
 * and therefore a second row rather than an update of the first.
 *
 * ## Why the count is read from the table
 *
 * A listing is a projection: it could collapse, filter, or de-duplicate and still
 * look correct. `wiki.source_documents` is what the compiler and the API actually
 * address, so every case counts rows there for this Stack.
 *
 * ## What the control case is for
 *
 * `count(*)` has to be able to answer 1 for the assertion to mean anything, so the
 * first case ingests the IDENTICAL string twice and expects exactly 1 row. A store
 * that lowercased, dropped the fragment, or sorted query params would collapse each
 * variant pair onto one key as well, and every `toBe(2)` below would fail exactly
 * the way the control shows a collapsed pair does.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { provisionStack, wikiReachable } from "../fixtures/stack-harness.js";
import {
  saveSourceDocument,
  type SourceWriteStatus,
} from "../../packages/wiki/src/dimensions/wiki/source-documents-store.js";

/** The wiki schema must be reachable for these cases to mean anything. */
const harnessReachable = await wikiReachable("source-identity");

/** One document as an ingest would produce it, under a title shared by both bodies. */
function doc(source: string, body: string) {
  return { source, title: "Alpha", document: `---\ntitle: Alpha\n---\n\n${body}` };
}

/** Ingest one identity, reporting whether the store created or updated its row. */
async function ingest(
  harness: KgPostgresHarness,
  source: string,
  body: string,
): Promise<SourceWriteStatus> {
  const { writeStatus } = await saveSourceDocument(harness.db, harness.stackId, doc(source, body));
  return writeStatus;
}

/** Rows this Stack holds, counted in the table rather than read from a listing. */
async function rowCount(harness: KgPostgresHarness): Promise<number> {
  const counted = await harness.db.execute(
    `select count(*)::int as n from wiki.source_documents where stack_id = '${harness.stackId}'`,
  );
  return (counted[0] as { n: number }).n;
}

describe.skipIf(!harnessReachable)("a variant source identity is a second document", () => {
  let harness: KgPostgresHarness;

  beforeEach(async () => {
    harness = (await provisionStack("src-identity")).harness;
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it("counts a repeated identical identity as exactly 1 row, updating it in place", async () => {
    // The control: identical strings share the primary key, so the second ingest
    // reports an update and the Stack still holds one document. This is the answer
    // `count(*)` must be able to give for the assertions below to distinguish
    // "same identity" from "distinct identity".
    expect(await ingest(harness, "https://h/a.md", "one")).toBe("created");
    expect(await ingest(harness, "https://h/a.md", "two")).toBe("updated");
    expect(await rowCount(harness)).toBe(1);
  });

  it("counts a fragment variant as a second row, not an update of the fragmentless one", async () => {
    // A stored fragment is part of the verbatim string, so `#x` names a document the
    // fragmentless URL does not. A store that stripped it would answer 1 here.
    expect(await ingest(harness, "https://h/a.md", "one")).toBe("created");
    expect(await ingest(harness, "https://h/a.md#x", "two")).toBe("created");
    expect(await rowCount(harness)).toBe(2);
  });

  it("counts a case variant as a second row, not an update of the lowercase one", async () => {
    // Never lowercased: the host is the caller's spelling, and the identity keeps it.
    // A store that normalised case would answer 1 here.
    expect(await ingest(harness, "https://h/a.md", "one")).toBe("created");
    expect(await ingest(harness, "https://H/a.md", "two")).toBe("created");
    expect(await rowCount(harness)).toBe(2);
  });

  it("counts a reordered query as a second row, not an update of the first ordering", async () => {
    // Query params are never sorted either: `?a=1&b=2` and `?b=2&a=1` are two of the
    // caller's strings, so two rows. A store that sorted them would answer 1 here.
    expect(await ingest(harness, "https://h/a.md?a=1&b=2", "one")).toBe("created");
    expect(await ingest(harness, "https://h/a.md?b=2&a=1", "two")).toBe("created");
    expect(await rowCount(harness)).toBe(2);
  });
});
