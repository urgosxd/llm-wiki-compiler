import "./fixtures/file-mode.js";
import { describe, it, expect } from "vitest";
import { mkdir, writeFile, symlink } from "fs/promises";
import path from "path";
import { createHash } from "node:crypto";
import { computeFreshness, buildFreshnessSnapshot } from "../packages/wiki/src/freshness/index.js";
import { FRESHNESS_STATUSES } from "../packages/wiki/src/freshness/types.js";
import type { FreshnessSnapshot } from "../packages/wiki/src/freshness/types.js";
import { useLintTempRoot } from "./fixtures/lint-temp-root.js";
import { writeTestStateJson, writeSourceState, writeSourceFile, sha256Hex } from "./fixtures/state-json.js";
import { readStateClassified } from "../packages/wiki/src/utils/state.js";
import { stableContent } from "../packages/wiki/src/utils/source-writer.js";

function snapshot(sources: FreshnessSnapshot["sources"], stateStatus: FreshnessSnapshot["stateStatus"] = "ok"): FreshnessSnapshot {
  return { stateStatus, sources };
}
const concept = (slug: string, frontmatter: Record<string, unknown> = {}) =>
  ({ slug, pageDirectory: "concepts" as const, frontmatter });

describe("computeFreshness — freshnessStatus", () => {
  it("fresh when the owning source exists and its hash matches", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["topic"] } });
    expect(computeFreshness(concept("topic"), snap).freshnessStatus).toBe("fresh");
  });

  it("stale when an owning source's hash drifted", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h1", currentHash: "h2", exists: true, concepts: ["topic"] } });
    expect(computeFreshness(concept("topic"), snap).freshnessStatus).toBe("stale");
  });

  it("orphaned when ALL owning sources are deleted", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: null, exists: false, concepts: ["topic"] } });
    expect(computeFreshness(concept("topic"), snap).freshnessStatus).toBe("orphaned");
  });

  it("STALE (not orphaned) when one owner is deleted but another is live [key regression]", () => {
    const snap = snapshot({
      "a.md": { recordedHash: "h", currentHash: null, exists: false, concepts: ["merged"] },
      "b.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["merged"] },
    });
    expect(computeFreshness(concept("merged"), snap).freshnessStatus).toBe("stale");
  });

  it("unowned when the page has zero owning sources [S5a]", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["other"] } });
    expect(computeFreshness(concept("handwritten"), snap).freshnessStatus).toBe("unowned");
  });

  it("unverified for any page when state is missing or corrupt", () => {
    expect(computeFreshness(concept("topic"), snapshot({}, "missing")).freshnessStatus).toBe("unverified");
    expect(computeFreshness(concept("topic"), snapshot({}, "corrupt")).freshnessStatus).toBe("unverified");
  });

  it("orphaned via legacy frontmatter flag", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["topic"] } });
    expect(computeFreshness(concept("topic", { orphaned: true }), snap).freshnessStatus).toBe("orphaned");
  });
});

describe("computeFreshness — unowned versus absent (S1, S3, S5c)", () => {
  it("keeps unverified for an unread state with zero owners recorded [S3]", () => {
    // Zero owners against an UNREAD state is "the axis was not measured", not a
    // measured zero. Never let a not-computed axis borrow the owned-value.
    for (const stateStatus of ["missing", "corrupt"] as const) {
      const status = computeFreshness(concept("handwritten"), snapshot({}, stateStatus)).freshnessStatus;
      expect(status).toBe("unverified");
      expect(status).not.toBe("unowned");
    }
  });

  it("an orphaned-marked page with zero owners stays orphaned, never unowned [S5c]", () => {
    // The deletion path writes this marker BEFORE it deletes the source entry
    // (`orphanPage` -> `draft.removeSource`), so the marked page has no owners on purpose.
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["other"] } });
    const status = computeFreshness(concept("handwritten", { orphaned: true }), snap).freshnessStatus;
    expect(status).toBe("orphaned");
    expect(status).not.toBe("unowned");
  });

  it("always answers a published value, never null or an absent key [S1/S3]", () => {
    const snaps = [
      snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["topic"] } }),
      snapshot({ "a.md": { recordedHash: "h", currentHash: "h2", exists: true, concepts: ["topic"] } }),
      snapshot({ "a.md": { recordedHash: "h", currentHash: null, exists: false, concepts: ["topic"] } }),
      snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["other"] } }),
      snapshot({}, "missing"),
    ];
    for (const snap of snaps) {
      const status = computeFreshness(concept("topic"), snap).freshnessStatus;
      expect(typeof status).toBe("string");
      expect(FRESHNESS_STATUSES).toContain(status);
    }
  });
});

describe("computeFreshness — contradicted/archived", () => {
  it("derives contradicted from contradictedBy and archived from frontmatter", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["topic"] } });
    const page = concept("topic", { contradictedBy: [{ slug: "other" }], archived: true });
    const result = computeFreshness(page, snap);
    expect(result.contradicted).toBe(true);
    expect(result.archived).toBe(true);
  });

  it("defaults contradicted/archived to false", () => {
    const snap = snapshot({ "a.md": { recordedHash: "h", currentHash: "h", exists: true, concepts: ["topic"] } });
    const result = computeFreshness(concept("topic"), snap);
    expect(result.contradicted).toBe(false);
    expect(result.archived).toBe(false);
  });
});

const sha = (s: string) => createHash("sha256").update(stableContent(s)).digest("hex");

describe("buildFreshnessSnapshot", () => {
  const env = useLintTempRoot("freshness-snap");

  it("captures stateStatus and per-source recorded/current hash + existence", async () => {
    await mkdir(path.join(env.dir, "sources"), { recursive: true });
    await writeFile(path.join(env.dir, "sources/a.md"), "current body");
    await writeTestStateJson(env.dir, {
      version: 1,
      indexHash: "",
      sources: {
        "a.md": { hash: "OLD", concepts: ["topic"], compiledAt: "t" },
        "gone.md": { hash: "X", concepts: ["ghost"], compiledAt: "t" },
      },
    });
    const snap = await buildFreshnessSnapshot(env.dir);
    expect(snap.stateStatus).toBe("ok");
    expect(snap.sources["a.md"]).toEqual({ recordedHash: "OLD", currentHash: sha("current body"), exists: true, concepts: ["topic"] });
    expect(snap.sources["gone.md"]).toEqual({ recordedHash: "X", currentHash: null, exists: false, concepts: ["ghost"] });
  });

  it("returns empty sources when state is missing", async () => {
    const snap = await buildFreshnessSnapshot(env.dir);
    expect(snap.stateStatus).toBe("missing");
    expect(snap.sources).toEqual({});
  });

  it("reuses a supplied ClassifiedState instead of re-reading", async () => {
    await writeSourceState(env.dir, { "a.md": { hash: sha256Hex("x"), concepts: ["topic"] } });
    await writeSourceFile(env.dir, "a.md", "x");

    const classified = await readStateClassified(env.dir);
    // Mutate state.json on disk AFTER reading; the snapshot must reflect the
    // supplied (pre-mutation) classified state, proving it did not re-read.
    await writeSourceState(env.dir, { "b.md": { hash: sha256Hex("y"), concepts: ["other"] } });

    const snap = await buildFreshnessSnapshot(env.dir, classified);
    expect(Object.keys(snap.sources)).toEqual(["a.md"]);
  });

  it("treats a symlink that escapes sources/ as not-exists (defense-in-depth)", async () => {
    // Write a file outside sources/ that a symlink inside sources/ would target.
    const outsidePath = path.join(env.dir, "outside.md");
    await writeFile(outsidePath, "secret content", "utf-8");
    await mkdir(path.join(env.dir, "sources"), { recursive: true });
    const symlinkPath = path.join(env.dir, "sources", "evil.md");
    let symlinkCreated = false;
    try {
      await symlink(outsidePath, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Symlink creation not permitted in this environment — skip gracefully.
    }
    if (!symlinkCreated) return;

    const normalContent = "normal content";
    await writeSourceState(env.dir, {
      "evil.md": { hash: sha256Hex("secret content"), concepts: ["evil"] },
      "normal.md": { hash: sha256Hex(normalContent), concepts: ["normal"] },
    });
    await writeSourceFile(env.dir, "normal.md", normalContent);

    const snap = await buildFreshnessSnapshot(env.dir);

    // Symlink escaping sources/ must be treated as not-exists, never hashed.
    expect(snap.sources["evil.md"]).toEqual(
      expect.objectContaining({ exists: false, currentHash: null }),
    );
    // Normal file still classifies correctly.
    expect(snap.sources["normal.md"]).toEqual(
      expect.objectContaining({ exists: true, currentHash: sha256Hex(normalContent) }),
    );
  });

  it("treats path-traversal keys as not-exists without throwing or reading outside sources/", async () => {
    // State contains a traversal key and a normal key.
    await writeSourceState(env.dir, {
      "../escape.md": { hash: "X", concepts: ["escape"] },
      "normal.md": { hash: sha256Hex("normal"), concepts: ["normal"] },
    });
    await writeSourceFile(env.dir, "normal.md", "normal");
    // Write a file at the traversal destination to prove it is NOT read.
    const { writeFile: wf } = await import("fs/promises");
    await wf(path.join(env.dir, "escape.md"), "outside-sources", "utf-8");

    const snap = await buildFreshnessSnapshot(env.dir);

    // Traversal key: treated as non-existent, no throw.
    expect(snap.sources["../escape.md"]).toEqual(
      expect.objectContaining({ exists: false, currentHash: null }),
    );
    // Normal key: classified correctly.
    expect(snap.sources["normal.md"]).toEqual(
      expect.objectContaining({ exists: true, currentHash: sha256Hex("normal") }),
    );
  });
});
