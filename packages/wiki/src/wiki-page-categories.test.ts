/**
 * The wiki holds ONE page category: `concepts`.
 *
 * Spec: `odd/tasks/wiki-concepts-only.md`, S2. The requirement it renders is the
 * human's: "wiki maneja 2 entidades concepts y querys, solo quiero conceptos".
 *
 * Every assertion here is made through a PUBLIC surface — `listPages`, the exported
 * reserved-namespace and `--source` enumerators, the export writers, the viewer
 * snapshot, the export command, and the MCP resource list reached over a real client
 * transport. None of them reads a private constant, and none of them asserts on a
 * type: a type can be narrow while the code still behaves as if two categories exist,
 * so the pins are on what a caller can OBSERVE the system offering.
 *
 * The one exception is the LAST case: the page-listing helper's scheme is
 * module-private, so there is no caller to observe it from, and that pin reads the
 * declaration text instead. It is labelled where it appears.
 *
 * R8's pins are ABSENCE pins on purpose. A project that still holds `wiki/queries/`
 * files on disk, or a page object claiming that directory, must produce output with NO
 * queries section, NO queries count and NO queries resource — the difference between
 * "the code path is gone" and "the section is there but empty" is the whole point,
 * because an empty-looking section is indistinguishable from a wiki that has lost its
 * saved answers.
 */
import "../../../test/fixtures/file-mode.js";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { useManagedTempRoots } from "../../../test/fixtures/temp-root.js";
import { writePage } from "../../../test/fixtures/write-page.js";
import { listPages } from "./pages/list.js";
import { buildNamespaceDirs, RESERVED_NAMESPACES } from "./utils/page-registry.js";
import { isReservedNamespace } from "./utils/page-id.js";
import { buildLlmsTxt } from "./export/llms-txt.js";
import { collectExportPages } from "./export/collect.js";
import { buildOkfIndex } from "./export/okf/index-log.js";
import { MARP_SOURCES } from "./export/types.js";
import type { ExportPage, PageDirectory } from "./export/types.js";
import { buildViewerSnapshot } from "./viewer/snapshot.js";
import { registerWikiResources } from "./mcp/resources.js";
import { runExport } from "./commands/export.js";

/**
 * A throwaway project whose `wiki/` still holds BOTH directory names on disk.
 *
 * `makeTempRoot` creates `wiki/concepts/` AND `wiki/queries/`; the second is left in
 * place deliberately, because that is what a project compiled before the change looks
 * like and every reader below has to give the single-category answer anyway.
 */
const { tempRoot } = useManagedTempRoots();

/** One page written the way the compiler writes them: frontmatter, then body. */
async function page(root: string, directory: string, slug: string): Promise<void> {
  await writePage(
    path.join(root, "wiki", directory),
    slug,
    { title: slug, summary: `about ${slug}` },
    `Body for ${slug}.`,
  );
}

/**
 * The same page object relabelled into the removed directory.
 *
 * A cast, not a fabricated shape: the assertion is that a page CLAIMING `queries` still
 * cannot produce a queries section, which is the only way to state the absence after
 * the type itself stops naming the value.
 */
function claimingQueries(page: ExportPage): ExportPage {
  return { ...page, pageDirectory: "queries" as unknown as PageDirectory };
}

describe("R7 — the wiki offers one page category", () => {
  it("lists concepts only from a project that still has a wiki/queries directory", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");
    await page(root, "queries", "beta");

    const listed = await listPages(root);

    expect(listed.pages.map((entry) => `${entry.pageDirectory}/${entry.slug}`)).toEqual(["concepts/alpha"]);
  });

  it("reserves one namespace and offers one export source category", () => {
    expect([...RESERVED_NAMESPACES]).toEqual(["concepts"]);
    expect(isReservedNamespace("queries")).toBe(false);
    expect([...buildNamespaceDirs().keys()]).toEqual(["concepts"]);
    expect([...MARP_SOURCES]).toEqual(["concepts", "all"]);
  });
});

describe("R8 — category-specific text output is absent, not empty", () => {
  it("renders no Saved Queries section in llms.txt", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");
    const [alpha] = await collectExportPages(root);

    const txt = buildLlmsTxt([alpha!, claimingQueries(alpha!)], "Test Wiki");

    expect(txt).toContain("## Concepts");
    expect(txt).not.toContain("Saved Queries");
    expect(txt).not.toContain("## Queries");
  });

  it("renders no Queries section in the OKF bundle index", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");
    const [alpha] = await collectExportPages(root);
    const paths = new Map<ExportPage, string>([
      [alpha!, "concepts/alpha.md"],
      [claimingQueries(alpha!), "queries/alpha.md"],
    ]);

    const index = buildOkfIndex([alpha!, claimingQueries(alpha!)], paths);

    expect(index).toContain("## Concepts");
    expect(index).not.toContain("## Queries");
  });
});

describe("R8 — category-specific counts and resources are absent, not empty", () => {
  it("reports no queries count in the viewer snapshot", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");
    await page(root, "queries", "beta");

    const snapshot = await buildViewerSnapshot(root);

    expect(snapshot.counts.concepts).toBe(1);
    expect(Object.keys(snapshot.counts)).not.toContain("queries");
  });

  it("lists no queries resource over the MCP client transport", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");
    await page(root, "queries", "beta");

    const server = new McpServer({ name: "categories", version: "0.0.0" });
    registerWikiResources(server, root);
    const client = new Client({ name: "categories", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const uris = (await client.listResources()).resources.map((resource) => resource.uri);
      expect(uris).toContain("llmwiki://concept/alpha");
      expect(uris).not.toContain("llmwiki://query/beta");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

/**
 * R7's last declared value, pinned where it is declared rather than where it is used.
 *
 * This is a DECLARATION pin, and it is here rather than beside the public-surface cases
 * because no caller can make it: `listPagesUnder` is module-private, so no import
 * reaches its parameter type, and narrowing that type changes nothing a caller sees —
 * only `"concept"` was ever passed, so the URIs a listing offers and the label a
 * refusal prints are byte-identical either way. `tsc` is green with either union.
 *
 * Which is why the second value survived the removal: nothing could observe it. S2 says
 * no `queries` category remains DECLARED, so the declaration is the only surface left
 * to pin, and the pin fails if a second value comes back.
 */
describe("R7 — the page-listing helper declares one scheme", () => {
  it("names `concept` and no second value", () => {
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "mcp", "resources.ts"),
      "utf8",
    );

    expect(source).toContain('scheme: "concept",');
    expect(source).not.toContain('"concept" | "query"');
  });
});

describe("PRESERVE — the export --source option still accepts what it always did", () => {
  it("still selects the concepts pages for a marp export", async () => {
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");

    const result = await runExport(root, { target: "marp", source: "concepts" });

    expect(result.written).toHaveLength(1);
    expect(result.pageCount).toBe(1);
  });

  it("still refuses a removed source value loudly, naming the ones it accepts", async () => {
    // `queries` left the accepted set with the category, and the refusal is the LOUD
    // half of that: the message is where the option documents its own values now that
    // the option is programmatic only, so a quiet fallback to "all" would hide the
    // mistake and export the whole wiki instead of the deck that was asked for.
    const root = await tempRoot("categories");
    await page(root, "concepts", "alpha");

    await expect(runExport(root, { target: "marp", source: "queries" })).rejects.toThrow(
      'Unknown --source value "queries". Valid values: concepts, all',
    );
  });
});
