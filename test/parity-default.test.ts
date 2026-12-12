/**
 * @file test/parity-default.test.ts
 * @description Frozen pre-refactor GOLDEN parity baseline for the DEFAULT profile.
 *
 * Phase 0 parity covers the deterministic no-LLM surfaces touched by the
 * profile refactor (read surfaces plus deterministic export output, captured
 * as returned values and written bytes); LLM/embedding surfaces are
 * golden-tested under the seeded-stub harness in a later phase.
 *
 * This file builds the fixed `parity-corpus` once, then captures each
 * deterministic surface (SDK / CLI / MCP resources / viewer) and snapshots it via
 * `assertGolden`. A coverage gate at the end asserts the captured set equals
 * `DETERMINISTIC_SURFACES` minus anything justifiably deferred. NOTHING in
 * this file touches `src/` — it only reads through public surfaces.
 *
 * ## Why the three MCP TOOL captures are not here
 *
 * `mcp.wiki_status`, `mcp.lint_wiki` and `mcp.read_page` were retired rather than
 * rebound. Their goldens describe a FILESYSTEM corpus — page counts, `<ROOT>/wiki/
 * concepts/*.md` findings, and the corpus page whose stem is `Foo Bar`. Every MCP tool
 * is Stack/row-only now, and `isSlugSafe` (`src/utils/page-identity.ts:35-47`) rejects
 * a space, so that page has no row form at all: the golden asserts a payload that
 * cannot exist, which is not a regression. Rebinding them to a Stack would have
 * replaced the frozen bytes with a second copy of a row assertion rather than kept a
 * parity check, so the same three payload shapes are pinned instead in
 * `test/mcp/retired-parity-payloads.test.ts` against seeded rows and a real handshake.
 * The `mcp.resources` capture stays: resources keep resolving their Stack from the
 * server environment by design.
 *
 * Surfaces requiring an LLM / embeddings / provider (search, query,
 * context-pack, eval) are explicitly OUT of scope and are NOT captured here;
 * none of the listed surfaces needed a provider, so `DEFERRED_LLM_SURFACES`
 * is empty.
 */

import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { mkdtemp, rm, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createWiki } from "../packages/wiki/src/index.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import { buildParityCorpus } from "./fixtures/parity-corpus.js";
import { connectMcpClient } from "./fixtures/mcp-test-env.js";
import { useFileMode } from "./fixtures/file-mode.js";
import { assertGolden } from "./parity/golden.js";

/**
 * Every surface captured below reads the parity corpus from DISK — that is what the
 * goldens freeze — so the file's mode is the named no-database mode of S2 and it is
 * declared here, once, instead of case by case.
 */
useFileMode();

/** Every deterministic, no-LLM surface the profile refactor must reproduce. */
const DETERMINISTIC_SURFACES = [
  "sdk.status", "sdk.lint", "sdk.exportJson", "sdk.listPages", "sdk.getPage", "sdk.exportOkf",
  // The four `cli.*` captures left with the CLI. Their behaviour did not
  // disappear unobserved: `sdk.lint` and `sdk.exportJson` below cover the same
  // in-process paths the `lint` and `export` commands delegated to, and the
  // `next` / `review list` adapters left the product with the CLI itself.
  // `mcp.wiki_status`, `mcp.lint_wiki` and `mcp.read_page` were retired rather than
  // rebound; the file header records why. `mcp.resources` stays: resources keep
  // resolving their Stack from the server environment by design.
  "mcp.resources",
  "viewer.snapshot",
] as const;

/** Surfaces moved out because they need a provider/are non-deterministic. None did. */
const DEFERRED_LLM_SURFACES: Array<{ surface: string; reason: string }> = [];

/**
 * Truly volatile field names stripped from EVERY snapshot wherever they
 * occur: wall-clock timestamps whose value cannot be pinned. Absolute paths
 * are NOT in this list — they are normalized to `<ROOT>`-relative form by
 * `replaceRoot` so the (load-bearing) relative remainder is still asserted.
 *
 * The generic key name `at` is deliberately NOT global: stripping any field
 * named `at` tree-wide would mask drift in meaningful `at` fields. The one
 * volatile `at` was the lint last-run cache timestamp (`summary.lint.at`), and it
 * surfaced ONLY through `cli.next` — a surface that left with the CLI, so the
 * scoped override it needed is gone with it rather than kept as dead masking.
 */
const VOLATILE = ["exportedAt", "generatedAt"];

let root = "";
/** Realpath of `root` — macOS resolves temp dirs through the /private symlink. */
let realRoot = "";
const captured = new Set<string>();

/**
 * Every volatile spelling of the temp root that may appear in captured
 * values: the lexical path, its realpath (macOS /private), and the random
 * basename (the viewer surfaces it as `project.title`/`rootName`). Longest
 * first so a full path is tokenized before its own basename substring.
 */
function rootVariants(): string[] {
  const all = [root, realRoot, path.basename(root)].filter(Boolean);
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/**
 * Deep-rewrite every string in `value` that mentions the temp `root` so the
 * absolute path becomes the stable token `<ROOT>`. Keeps the informative
 * relative tail of paths like lint `file`, viewer `filePath`, export `path`.
 */
function replaceRoot(value: unknown): unknown {
  if (typeof value === "string") {
    let out = value;
    for (const variant of rootVariants()) out = out.split(variant).join("<ROOT>");
    return out;
  }
  if (Array.isArray(value)) return value.map(replaceRoot);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = replaceRoot(v);
    return out;
  }
  return value;
}

/** Capture a surface value as a golden and record it for the coverage gate. */
function capture(name: string, value: unknown, opts?: Parameters<typeof assertGolden>[2]): void {
  assertGolden(name, replaceRoot(value), opts);
  captured.add(name);
}

/** Replace absolute temp paths and strip ANSI so CLI stdout is byte-stable. */
function normalizeCliText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const noAnsi = text.replace(/\[[0-9;]*m/g, "");
  let out = noAnsi;
  for (const variant of rootVariants()) out = out.split(variant).join("<ROOT>");
  return out;
}

/**
 * Blank the export-time ISO timestamp that several export formats stamp
 * (`exported <ts>`, marp `N pages | <ts>`, the OKF `log.md` date, and the
 * JSON `exportedAt`). The corpus pins all CONTENT timestamps to 2024-01-0x,
 * so any other date is the volatile wall-clock export time and is replaced
 * with `<VOLATILE>` for byte-stability.
 */
function blankExportTime(text: string): string {
  return text
    .replace(/(?!2024-01-0)\d{4}-\d{2}-\d{2}T[0-9:.]+Z/g, "<VOLATILE>")
    .replace(/## \d{4}-\d{2}-\d{2}\b/g, "## <DATE>");
}

/**
 * Recursively snapshot a written directory tree as `{ relPath: bytes }`,
 * with each file's text normalized (root paths stripped). Volatile JSON
 * fields are handled later by `assertGolden`; here we keep raw text so the
 * produced file SET and per-file bytes are both captured.
 */
async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await walkTree(dir, dir, out);
  return out;
}

/** Recursive worker for {@link snapshotTree}. */
async function walkTree(base: string, dir: string, out: Record<string, string>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkTree(base, full, out);
    } else {
      const rel = path.relative(base, full).split(path.sep).join("/");
      out[rel] = normalizeCliText(await readFile(full, "utf-8"));
    }
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "parity-default-"));
  realRoot = await realpath(root);
  await buildParityCorpus(root);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("SDK deterministic surfaces", () => {
  it("captures status, lint, exportJson, listPages, getPage", async () => {
    const wiki = createWiki({ root });
    capture("sdk.status", await wiki.status());
    capture("sdk.lint", await wiki.lint());
    capture("sdk.exportJson", await wiki.exportJson(), { volatile: VOLATILE });
    capture("sdk.listPages", await wiki.listPages({ includeBody: true }), { unordered: ["pages"] });
    capture("sdk.getPage", await wiki.getPage({ pageDirectory: "concepts", slug: "Foo Bar" }));
  });

  it("captures exportOkf returned report plus written bytes", async () => {
    const out = path.join(await mkdtemp(path.join(os.tmpdir(), "parity-okf-")), "okf");
    const wiki = createWiki({ root });
    const report = await wiki.exportOkf({ out });
    // Tokenize the bundle dir: relativize written paths against its realpath
    // (macOS resolves temp dirs through /private, so the report's lexical
    // outDir and the realpath'd written paths diverge) and replace outDir
    // with a stable token. This temp dir is NOT `root`, so replaceRoot misses it.
    const outReal = await realpath(out);
    const relPaths = report.writtenPaths.map((p) => path.relative(outReal, p).split(path.sep).join("/"));
    const tree = await snapshotTree(out);
    // log.md stamps the CURRENT date; blank it (and any export-time stamp).
    for (const file of Object.keys(tree)) tree[file] = blankExportTime(tree[file]);
    capture("sdk.exportOkf", {
      report: { ...report, outDir: "<OUT>", writtenPaths: relPaths },
      tree,
    }, { volatile: VOLATILE, unordered: ["writtenPaths", "warnings"] });
    await rm(path.dirname(out), { recursive: true, force: true });
  });
});

describe("MCP deterministic surfaces", () => {
  it("captures the resource list and a read resource (stdio client)", async () => {
    const { client, transport } = await connectMcpClient(root);
    try {
      const list = await client.listResources();
      const index = await client.readResource({ uri: "llmwiki://index" });
      capture("mcp.resources", {
        resources: list.resources.map((r) => ({ uri: r.uri, name: r.name })),
        index: index.contents.map((c) => ({ uri: c.uri, mimeType: c.mimeType, text: c.text })),
      }, { unordered: ["resources"] });
    } finally {
      await client.close();
      await transport.close();
    }
  }, 30_000);
});

describe("viewer deterministic surface", () => {
  it("captures the startup snapshot", async () => {
    // THE GOLDEN'S `graph` IS `{ available: false, nodes: [], edges: [] }` ON PURPOSE, and this is
    // the one surface here whose VALUE changed rather than its shape. This file runs in the named
    // no-database mode (`useFileMode()`), so the snapshot resolves no Stack and therefore reads no
    // topology log: `readWikiGraphEdges` answers `undefined` in that mode and the snapshot reports
    // the graph unavailable instead of deriving one from page bodies, which is spec S15 of
    // `odd/tasks/wiki-topology-flip.md`. The golden now PINS that honest signal (with `available`
    // itself, which the pre-flip golden predates) and no longer pins a populated graph. That
    // populated graph did not lose its pin: `test/wiki-topology-materialized-by-production.test.ts`
    // asserts `available === true` and `edges.length > 0` over a real Stack through the production
    // seam, `test/viewer-graph.test.ts` pins `buildGraphData` over a supplied projection, and
    // `test/topology-flip-witnesses.test.ts` pins the projection-backed witnesses. Do not "repair"
    // this golden by hand-deriving nodes and edges here: a body-derived graph at this surface is the
    // flag S2 deletes.
    capture("viewer.snapshot", await buildViewerSnapshot(root), { volatile: VOLATILE });
  });
});

describe("parity coverage gate", () => {
  it("captured every deterministic surface (minus justified deferrals)", () => {
    const deferred = new Set(DEFERRED_LLM_SURFACES.map((d) => d.surface));
    const expected = DETERMINISTIC_SURFACES.filter((s) => !deferred.has(s)).sort();
    expect([...captured].sort()).toEqual(expected);
  });
});
