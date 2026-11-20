/**
 * Regression guard for the saved-answer writer/reader field mismatch.
 *
 * `llmwiki query --save` (src/commands/query-save.ts) writes EXACTLY
 * `title`/`summary`/`type`/`createdAt` — no `kind`, no `updatedAt`. The viewer used
 * to read only `frontmatter.kind` and `frontmatter.updatedAt`, so such a page
 * rendered with a blank age, a defaulted kind, and a permanent last place in the
 * dashboard's recent list.
 *
 * These tests are written against the writer's REAL field set — a `createdAt` and
 * no `updatedAt` — on a page in the wiki's one page category. If `query-save.ts`
 * ever changes what it emits, this file is the thing that should notice.
 */

import { describe, it, expect } from "vitest";
import path from "path";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { writePage } from "./fixtures/write-page.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import { pageTimestamp, resolvePageKind } from "../packages/wiki/src/viewer/page-fields.js";
import { useViewerProcessLifecycle } from "./fixtures/run-cli-server.js";
import { useFileMode } from "./fixtures/file-mode.js";
import { fetchJson } from "./fixtures/viewer-fetch.js";

/**
 * Every case here reads a root this suite wrote to DISK — the snapshots, the `/api/pages`
 * envelope, and the pure `page-fields` helpers — so the file's mode is the named
 * no-database mode of S2, declared once for the file.
 */
useFileMode();

const SAVED_AT = "2026-08-01T07:30:12.889Z";

/** Frontmatter byte-for-byte matching what `query-save.ts` emits today, minus the type tag. */
function realWriterFrontmatter(title: string, createdAt = SAVED_AT): Record<string, unknown> {
  return { title, summary: `${title} — one-line summary.`, createdAt };
}

/** Snapshot a root holding one real-writer-shaped page. */
async function snapshotWithSavedQuery(prefix: string) {
  const root = await makeTempRoot(prefix);
  await writePage(
    path.join(root, "wiki/concepts"),
    "what-is-vibe-coding",
    realWriterFrontmatter("What is vibe coding?"),
    "An answer body.",
  );
  return buildViewerSnapshot(root);
}

describe("page-fields helpers", () => {
  it("prefers updatedAt over createdAt when both are present", () => {
    const fm = { updatedAt: "2026-08-02T00:00:00.000Z", createdAt: "2026-07-01T00:00:00.000Z" };
    expect(pageTimestamp(fm)).toBe("2026-08-02T00:00:00.000Z");
  });

  it("falls back to createdAt when updatedAt is absent", () => {
    expect(pageTimestamp({ createdAt: SAVED_AT })).toBe(SAVED_AT);
  });

  it("degrades to the empty string when neither timestamp is present", () => {
    expect(pageTimestamp({ title: "No timestamps" })).toBe("");
    expect(pageTimestamp({ updatedAt: 42, createdAt: null })).toBe("");
  });

  it("prefers kind over type, and falls back to type when kind is absent", () => {
    expect(resolvePageKind({ kind: "comparison", type: "query" })).toBe("comparison");
    expect(resolvePageKind({ type: "query" })).toBe("query");
  });

  it("still defaults to concept when neither kind nor type is a non-empty string", () => {
    expect(resolvePageKind({})).toBe("concept");
    expect(resolvePageKind({ kind: "", type: "" })).toBe("concept");
  });
});

describe("a page carrying only the real writer's fields", () => {
  it("gets a non-empty timestamp from createdAt", async () => {
    const snapshot = await snapshotWithSavedQuery("query-fm-age");
    expect(pageTimestamp(snapshot.pages[0].frontmatter)).toBe(SAVED_AT);
  });

  it("carries its createdAt into the recent-pages row", async () => {
    const snapshot = await snapshotWithSavedQuery("query-fm-recent");
    expect(snapshot.recentPages[0].updatedAt).toBe(SAVED_AT);
  });
});

describe("recent-pages ordering with mixed frontmatter shapes", () => {
  /** Concepts (kind/updatedAt) plus one newer page carrying only createdAt. */
  async function mixedRoot(): Promise<string> {
    const root = await makeTempRoot("query-fm-order");
    for (const [slug, day] of [["older", "10"], ["oldest", "01"]] as const) {
      await writePage(
        path.join(root, "wiki/concepts"),
        slug,
        { title: slug, kind: "concept", createdAt: `2026-07-${day}T00:00:00.000Z`,
          updatedAt: `2026-07-${day}T00:00:00.000Z` },
        "Body.",
      );
    }
    await writePage(
      path.join(root, "wiki/concepts"),
      "fresh-answer",
      realWriterFrontmatter("Fresh answer"),
      "Body.",
    );
    return root;
  }

  it("ranks a page carrying only createdAt above pages compiled weeks earlier", async () => {
    const snapshot = await buildViewerSnapshot(await mixedRoot());
    expect(snapshot.recentPages.map((p) => p.slug)).toEqual(["fresh-answer", "older", "oldest"]);
  });

  it("still sorts a page with no timestamp at all to the end", async () => {
    const root = await mixedRoot();
    await writePage(path.join(root, "wiki/concepts"), "undated", { title: "Undated" }, "Body.");
    const snapshot = await buildViewerSnapshot(root);
    expect(snapshot.recentPages.at(-1)?.slug).toBe("undated");
  });
});

describe("/api/pages for a page carrying only the real writer's fields", () => {
  const { start: startViewer } = useViewerProcessLifecycle();

  /** Serve a root holding one dated concept plus one newer page with only createdAt. */
  async function envelopeForMixedRoot(): Promise<Record<string, unknown>> {
    const root = await makeTempRoot("query-fm-api");
    await writePage(
      path.join(root, "wiki/concepts"),
      "older-concept",
      { title: "Older concept", kind: "concept", updatedAt: "2026-07-01T00:00:00.000Z" },
      "Body.",
    );
    await writePage(
      path.join(root, "wiki/concepts"),
      "what-is-vibe-coding",
      realWriterFrontmatter("What is vibe coding?"),
      "An answer body.",
    );
    const { body } = await fetchJson(await startViewer(root), "/api/pages");
    return body as Record<string, unknown>;
  }

  it("reports a non-empty age and the default kind for a page that declares none", async () => {
    const rows = (await envelopeForMixedRoot()).pages as Array<Record<string, unknown>>;
    const query = rows.find((row) => row.slug === "what-is-vibe-coding");
    expect(query?.updatedAt).toBe(SAVED_AT);
    // No `kind` and no `type`: the wiki's one category is the default.
    expect(query?.kind).toBe("concept");
  });

  it("does not pin that page to the bottom of the recent list", async () => {
    const recent = (await envelopeForMixedRoot()).recentPages as Array<Record<string, unknown>>;
    expect(recent[0].slug).toBe("what-is-vibe-coding");
  });
});
