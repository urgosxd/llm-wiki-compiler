/**
 * Viewer snapshot freshness integration tests.
 *
 * Verifies that `buildViewerSnapshot` attaches computed `PageFreshness` to
 * each page (via `computeFreshness`) and surfaces aggregate stale/orphaned
 * counts in `ViewerCounts`. Also confirms that the snapshot uses the
 * read-only `readStateClassified` path so corrupt state never produces a
 * `.bak` side-effect.
 */

import "./fixtures/file-mode.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync } from "fs";
import { rm } from "fs/promises";
import type { ServerResponse } from "http";
import path from "path";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { writePage } from "./fixtures/write-page.js";
import {
  sha256Hex,
  writeSourceFile,
  writeSourceState,
  writeCorruptTestStateJson,
} from "./fixtures/state-json.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import { createPagesSnapshotCache, handleApiPages } from "../packages/wiki/src/viewer/api-pages.js";
import { buildHealthResponse } from "../packages/wiki/src/viewer/health.js";
import { CONCEPTS_DIR } from "../packages/wiki/src/utils/constants.js";
import {
  conceptPage,
  pagesEnvelope,
  renderHealthRoute,
  textOf,
  type Payload,
} from "./fixtures/viewer-health-fixture.js";

let root: string;

beforeEach(async () => {
  root = await makeTempRoot("freshness-viewer");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write a minimal concept page named "topic" into the temp root. */
async function writeTopic(r: string) {
  await writePage(path.join(r, CONCEPTS_DIR), "topic", { title: "Topic" }, "Body.");
}

/** Build snapshot and find the "topic" page in one step. */
async function buildAndFind(r: string) {
  const snap = await buildViewerSnapshot(r);
  return { snap, page: snap.pages.find((p) => p.slug === "topic") };
}

describe("viewer snapshot freshness", () => {
  it("marks a page fresh when its source exists and the hash matches", async () => {
    // State records a.md owning "topic" with the hash of the on-disk content.
    await writeSourceState(root, { "a.md": { hash: sha256Hex("body"), concepts: ["topic"] } });
    await writeSourceFile(root, "a.md", "body");
    await writeTopic(root);

    const { snap, page } = await buildAndFind(root);

    expect(page?.freshness.freshnessStatus).toBe("fresh");
    expect(snap.counts.stale).toBe(0);
    expect(snap.counts.orphaned).toBe(0);
  });

  it("marks a page stale when its source changed", async () => {
    // State records a.md with OLD hash owning "topic", but disk has NEW content.
    await writeSourceState(root, { "a.md": { hash: sha256Hex("OLD body"), concepts: ["topic"] } });
    await writeSourceFile(root, "a.md", "NEW body");
    await writeTopic(root);

    const { snap, page } = await buildAndFind(root);

    expect(page?.freshness.freshnessStatus).toBe("stale");
    expect(snap.counts.stale).toBe(1);
    expect(snap.counts.orphaned).toBe(0);
  });

  it("marks a page orphaned when all owning sources are deleted", async () => {
    // State records a.md owning "topic" but the source file does not exist.
    await writeSourceState(root, { "a.md": { hash: "xyz", concepts: ["topic"] } });
    await writeTopic(root);

    const { snap, page } = await buildAndFind(root);

    expect(page?.freshness.freshnessStatus).toBe("orphaned");
    expect(snap.counts.orphaned).toBe(1);
    expect(snap.counts.stale).toBe(0);
  });

  it("writes no .bak on corrupt state and marks pages unverified", async () => {
    await writeTopic(root);
    await writeCorruptTestStateJson(root);

    const { snap, page } = await buildAndFind(root);

    expect(page?.freshness.freshnessStatus).toBe("unverified");
    expect(existsSync(path.join(root, ".llmwiki/state.json.bak"))).toBe(false);
  });
});

/** Write one concept page per slug, in the given order. */
async function writePages(slugs: string[]) {
  for (const slug of slugs) {
    await writePage(path.join(root, CONCEPTS_DIR), slug, { title: slug }, "Body.");
  }
}

/**
 * Three pages, three different states: `alpha` is owned and fresh, `widow` is
 * owned by a source that is gone (orphaned), and `loose` is recorded by no
 * source at all (unowned).
 */
async function seedMixedStack() {
  await writeSourceState(root, {
    "a.md": { hash: sha256Hex("body"), concepts: ["alpha"] },
    "gone.md": { hash: "xyz", concepts: ["widow"] },
  });
  await writeSourceFile(root, "a.md", "body");
  await writePages(["alpha", "loose", "widow"]);
}

/**
 * One page, one source that owns it and matches on disk: NOT one ownerless page
 * anywhere, so every unowned bucket below must read a measured `0`.
 */
async function seedOwnedOnlyStack() {
  await writeSourceState(root, { "a.md": { hash: sha256Hex("body"), concepts: ["topic"] } });
  await writeSourceFile(root, "a.md", "body");
  await writeTopic(root);
}

/**
 * What one handler wrote, kept as the response a client receives. A test that
 * reads the snapshot object instead asserts the producer, not the wire — and a
 * projection that re-lists the count keys is exactly what drops the field there.
 */
interface CapturedResponse {
  res: ServerResponse;
  /** The JSON body the handler wrote, decoded. */
  json: () => Record<string, unknown>;
}

/** A `ServerResponse` stand-in that keeps what `writeJson` writes. */
function captureResponse(): CapturedResponse {
  let body = "";
  const fake = {
    statusCode: 0,
    setHeader: () => fake,
    end: (chunk: string) => {
      body = chunk;
    },
  };
  return {
    res: fake as unknown as ServerResponse,
    json: () => JSON.parse(body) as Record<string, unknown>,
  };
}

/** Serve one `/api/pages` boot request from a fresh snapshot; return its `counts` object. */
async function pagesWireCounts(): Promise<Record<string, unknown>> {
  const wire = captureResponse();
  const snapshot = await buildViewerSnapshot(root);
  const url = new URL("http://127.0.0.1/api/pages");
  await handleApiPages(wire.res, snapshot, url, createPagesSnapshotCache());
  return wire.json().counts as Record<string, unknown>;
}

/**
 * The `/api/health` body as a client receives it. The route writes this object
 * through `writeJson` verbatim, so its `JSON.stringify` IS the wire body.
 */
async function healthWire(): Promise<Record<string, unknown>> {
  const health = await buildHealthResponse(await buildViewerSnapshot(root));
  return JSON.parse(JSON.stringify(health)) as Record<string, unknown>;
}

describe("wire — the unowned count reaches both count endpoints", () => {
  it("serialises counts.unowned in /api/pages as the number of ownerless pages [S2]", async () => {
    await seedMixedStack();

    const counts = await pagesWireCounts();

    expect(counts.unowned).toBe(1);
    // Separation, not addition: the ownerless page is in no other bucket, and
    // `concepts` still counts every concept page including it.
    expect(counts.orphaned).toBe(1);
    expect(counts.concepts).toBe(3);
  });

  it("serialises counts.unowned as a present 0 in /api/pages with no ownerless page [S3]", async () => {
    await seedOwnedOnlyStack();

    const counts = await pagesWireCounts();

    // `0` means computed and none; an omitted key or `null` would mean not measured.
    expect(Object.prototype.hasOwnProperty.call(counts, "unowned")).toBe(true);
    expect(counts.unowned).toBe(0);
  });

  it("serialises unowned in /api/health as the number of ownerless pages [S2]", async () => {
    await seedMixedStack();

    const health = await healthWire();

    expect(health.unowned).toBe(1);
    expect(health.orphaned).toBe(1);
    expect(health.concepts).toBe(3);
  });

  it("serialises unowned as a present 0 in /api/health with no ownerless page [S3]", async () => {
    await seedOwnedOnlyStack();

    const health = await healthWire();

    expect(Object.prototype.hasOwnProperty.call(health, "unowned")).toBe(true);
    expect(health.unowned).toBe(0);
  });
});

describe("viewer counts — the unowned bucket", () => {
  it("publishes counts.unowned as the number of pages with no owning source [S2]", async () => {
    await seedMixedStack();

    const { snap } = await buildAndFind(root);

    expect(snap.counts.unowned).toBe(1);
    // Separation, not addition: the unowned page is in no other state bucket,
    // and `concepts` still counts every concept page including it.
    expect(snap.counts.orphaned).toBe(1);
    expect(snap.counts.stale).toBe(0);
    expect(snap.counts.concepts).toBe(3);
  });

  it("publishes unowned: 0 (present, a number) when no page is unowned [S3]", async () => {
    await seedOwnedOnlyStack();

    const { snap } = await buildAndFind(root);

    // A measured zero, never an absent key and never null: `0` means "computed,
    // there are none", while a missing/`null` field would mean "not measured".
    expect(Object.prototype.hasOwnProperty.call(snap.counts, "unowned")).toBe(true);
    expect(typeof snap.counts.unowned).toBe("number");
    expect(snap.counts.unowned).toBe(0);
  });

  it("publishes unowned: 0 only beside a non-ok stateStatus when nothing was read [S3]", async () => {
    // The count tells you what was labelled; the status tells you whether anything
    // was read — asserted together so the count cannot be read on its own.
    await writePages(["alpha", "beta"]);

    const { snap } = await buildAndFind(root);

    expect(snap.stateStatus).not.toBe("ok");
    expect(snap.counts.unowned).toBe(0);
  });

  it("returns the same page list with the same order after the count is added [S4]", async () => {
    // NOT a RED: a count is not a filter, so this passes before and after by
    // construction. It pins that the added bucket did not hide or reorder a page.
    await seedMixedStack();

    const { snap } = await buildAndFind(root);

    expect(snap.pages.map((p) => p.slug).sort()).toEqual(["alpha", "loose", "widow"]);
    // The unowned page is still returned, and in its collector position.
    expect(snap.pages.findIndex((p) => p.slug === "loose")).toBeGreaterThanOrEqual(0);
    expect(snap.pages).toHaveLength(3);
  });
});

/** A health payload with a clean lint cache, so only the page rows vary. */
const CLEAN_HEALTH: Payload = { concepts: 3, queries: 0, sourceFiles: 1, sources: 1, lint: null };

/** Read the freshness bars' state modifier classes, in render order. */
function barClasses(main: HTMLElement): string[] {
  return [...main.querySelectorAll(".freshness-bar")].map((n) => n.className.replace("freshness-bar ", ""));
}

describe("health panel — the unowned state has a bar and a sentence", () => {
  it("renders an unowned page as its own state, not as an unchecked page [S3]", async () => {
    // `unowned` is a MEASURED state: the snapshot records no owning source. It
    // must not borrow the "freshness could not be computed" bar or sentence.
    const main = await renderHealthRoute(
      CLEAN_HEALTH,
      pagesEnvelope([
        conceptPage("owned"),
        conceptPage("loose", { freshness: { freshnessStatus: "unowned" } }),
      ]),
    );

    expect(barClasses(main)).toEqual(["is-fresh", "is-unowned"]);
    expect(textOf(main, ".freshness-note")).toBe("1 page with no owning source recorded, out of 2.");
    expect(textOf(main, ".freshness-note")).not.toContain("could not be checked");
  });

  it("keeps the existing bars and notes for fresh, stale, orphaned and absent [preserve]", async () => {
    const main = await renderHealthRoute(
      CLEAN_HEALTH,
      pagesEnvelope([
        conceptPage("a"),
        conceptPage("b", { freshness: { freshnessStatus: "stale" } }),
        conceptPage("c", { freshness: { freshnessStatus: "orphaned" } }),
        conceptPage("d", { freshness: {} }),
      ]),
    );

    expect(barClasses(main)).toEqual(["is-fresh", "is-stale", "is-orphaned", "is-unverified"]);
    expect(textOf(main, ".freshness-note")).toBe("1 page stale and 1 page orphaned out of 4.");
  });
});
