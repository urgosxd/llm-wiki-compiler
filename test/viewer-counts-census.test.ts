/**
 * Census cross-check for `ViewerCounts.unowned`.
 *
 * The published count is one filter over the frozen per-page labels, and a count
 * is only trustworthy beside its complement: the same stack, classified again
 * from its own state snapshot, must produce the same population. The two keep
 * apart what S2 keeps apart — `unowned` is never a kind of `orphaned`, and
 * `concepts` already includes the unowned pages — so a future summation bug
 * makes the two sides disagree instead of moving both.
 *
 * This is a REGRESSION PIN, not a lifecycle witness: the state and the count
 * landed in earlier commits on this branch, so there is no pre-change tree on
 * which it could have been RED.
 */

import "./fixtures/file-mode.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { ViewerCounts } from "../packages/wiki/src/viewer/types.js";
import path from "path";
import { rm } from "fs/promises";
import { sha256Hex, writeSourceFile, writeSourceState } from "./fixtures/state-json.js";
import { writePage } from "./fixtures/write-page.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import { buildFreshnessSnapshot, computeFreshness } from "../packages/wiki/src/freshness/index.js";
import { CONCEPTS_DIR } from "../packages/wiki/src/utils/constants.js";

let root: string;

beforeEach(async () => {
  root = await makeTempRoot("counts-census");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write one concept page with a title and a body. */
async function page(slug: string): Promise<void> {
  await writePage(path.join(root, CONCEPTS_DIR), slug, { title: slug }, "Body.");
}

/**
 * The three ownership shapes S2 has to keep apart in one stack: `owned` is fresh
 * (its source is on disk, unchanged), `widow` is owned by a source that is gone
 * (orphaned), and `loose-a`/`loose-b` are recorded by no source at all (unowned).
 */
async function seedCensusStack(): Promise<void> {
  await writeSourceState(root, {
    "a.md": { hash: sha256Hex("body"), concepts: ["owned"] },
    "gone.md": { hash: "xyz", concepts: ["widow"] },
  });
  await writeSourceFile(root, "a.md", "body");
  for (const slug of ["owned", "widow", "loose-a", "loose-b"]) await page(slug);
}

/** One page whose owning source is on disk and unchanged: no ownerless page at all. */
async function seedOwnedOnlyStack(): Promise<void> {
  await writeSourceState(root, { "a.md": { hash: sha256Hex("body"), concepts: ["solo"] } });
  await writeSourceFile(root, "a.md", "body");
  await page("solo");
}

/** The published counts plus every page's status by two independent routes. */
interface Census {
  counts: ViewerCounts;
  /** The label the snapshot froze onto each page. */
  frozen: Record<string, string>;
  /** The same question asked of a separately built state snapshot. */
  recomputed: Record<string, string>;
}

/** Build the census for the current stack. */
async function census(): Promise<Census> {
  const snapshot = await buildViewerSnapshot(root);
  const freshness = await buildFreshnessSnapshot(root);
  const frozen: Record<string, string> = {};
  const recomputed: Record<string, string> = {};
  for (const entry of snapshot.pages) {
    frozen[entry.slug] = entry.freshness.freshnessStatus;
    recomputed[entry.slug] = computeFreshness(
      { slug: entry.slug, pageDirectory: entry.pageDirectory, frontmatter: entry.frontmatter },
      freshness,
    ).freshnessStatus;
  }
  return { counts: snapshot.counts, frozen, recomputed };
}

/** How many pages carry each status. */
function tally(labels: Record<string, string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of Object.values(labels)) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

describe("viewer counts census — the unowned count against a per-page recount", () => {
  it("publishes the number of pages a per-page census calls unowned [S2]", async () => {
    await seedCensusStack();

    const { counts, frozen, recomputed } = await census();
    const byState = tally(recomputed);

    expect(byState.unowned).toBe(2);
    expect(counts.unowned).toBe(byState.unowned);
    // The two routes agree on every page, not only on the total: a filter that
    // shifted one page from one bucket to another would still sum to two.
    expect(tally(frozen)).toEqual(byState);
  });

  it("keeps unowned out of orphaned and still counts it in concepts [S2]", async () => {
    await seedCensusStack();

    const { counts, recomputed } = await census();
    const byState = tally(recomputed);

    // Separation, not addition: `orphaned` is its own population (1), so summing
    // `unowned` (2) into it would read 3 and fail here.
    expect(counts.orphaned).toBe(byState.orphaned);
    expect(counts.orphaned).toBe(1);
    // `concepts` counts every concept page, the unowned ones included.
    expect(counts.concepts).toBe(Object.keys(recomputed).length);
    expect(counts.concepts).toBe(4);
  });

  it("counts a measured 0 when no page is unowned, and no page is labelled unowned [S3]", async () => {
    await seedOwnedOnlyStack();

    const { counts, recomputed } = await census();

    expect(counts.unowned).toBe(0);
    expect(Object.values(recomputed)).not.toContain("unowned");
  });
});
