/**
 * Tests for the graph data builder (`src/viewer/graph.ts`).
 *
 * Covers adjacency construction, degree calculation, dangling-link
 * exclusion, and frontmatter.kind defaulting. Most tests use minimal
 * in-memory `ViewerPage` fixtures; the one availability case builds a real snapshot over a temp root,
 * because the state it pins (no projection configured) is a property of the environment, not of a
 * fixture.
 *
 * THE EDGE SET IS THE PROJECTION'S. Every case supplies its edges explicitly, and the page
 * fixtures still carry `outgoingLinks` / `danglingLinks` on purpose: those body-derived fields
 * are what the graph used to read, and several cases assert they have NO effect. The one case
 * that builds a real snapshot runs in FILE mode (no database configured), which is the state in
 * which there is no projection to read at all.
 */

import "./fixtures/file-mode.js";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { buildGraphData } from "../packages/wiki/src/viewer/graph.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import type { EntityPageNode, RelationEdge } from "../packages/wiki/src/viewer/graph.js";
import type { DefaultViewerPage, GraphData, PageId } from "../packages/wiki/src/viewer/types.js";
import type { EntityId } from "../packages/wiki/src/profile/types.js";

/** Build a typed entity-page node input keyed by its `<type>/<slug>` EntityId. */
function entityNode(entityType: string, slug: string): EntityPageNode {
  return { id: `${entityType}/${slug}` as EntityId, entityType, slug, directory: entityType };
}

/** Build a typed relation edge input between two entity ids with optional direction. */
function relation(type: string, from: string, to: string, direction?: "directed" | "symmetric"): RelationEdge {
  return { type, from: from as EntityId, to: to as EntityId, ...(direction ? { direction } : {}) };
}

/**
 * One projected edge, in the spelling the projection stores (`concepts/<slug>`).
 *
 * A structural subset of the row store's `WikiTopologyEdge`: the graph builder consumes the shape
 * and nothing else, so a caller cannot hand it a page list or an `outgoingLinks` array by mistake.
 */
interface SuppliedEdge {
  fromPageId: string;
  toPageId: string;
}

/** Build one projected edge from two page ids. */
function edge(from: string, to: string): SuppliedEdge {
  return { fromPageId: from, toPageId: to };
}

/**
 * Build the graph over ONE supplied edge and assert the edge set is exactly that edge.
 *
 * Both cases that use this are ABOUT the edge set — one that a supplied edge is constructed at all,
 * one that the SUPPLIED edge (not the body) is what lands — so the arrange, the build and the single
 * assertion they genuinely share are stated once here. Each case then owns what only it can say: the
 * degrees one edge produces, and that the body's own link never appears alongside it.
 *
 * @param pages - The page corpus to build over.
 * @param supplied - The one projected edge to hand the builder.
 * @returns The graph, with its edge set already asserted.
 */
function graphOverOneEdge(pages: DefaultViewerPage[], supplied: SuppliedEdge): GraphData {
  const graph = buildGraphData(pages, [supplied]);
  expect(graph.edges).toEqual([{ source: supplied.fromPageId, target: supplied.toPageId }]);
  return graph;
}

/** Build a minimal DefaultViewerPage fixture for graph tests. */
function makePage(
  id: PageId,
  outgoingLinks: PageId[] = [],
  frontmatter: Record<string, unknown> = {},
  danglingLinks: { slug: string; display: string }[] = [],
): DefaultViewerPage {
  const prefix = "concepts/";
  if (!id.startsWith(prefix)) throw new Error(`Invalid test fixture id: ${id}`);
  const slug = id.slice(prefix.length);
  return {
    id,
    slug,
    pageDirectory: "concepts",
    title: slug,
    filePath: `/tmp/${slug}.md`,
    frontmatter,
    body: "",
    outgoingLinks,
    danglingLinks,
    citations: [],
    warnings: [],
    freshness: { freshnessStatus: "unowned", contradicted: false, archived: false },
  };
}

/** A minimal valid concept page file, for the snapshot case that needs a real corpus. */
function pageFile(title: string, body: string): string {
  return `---
title: ${title}
sources: []
summary: ${title}.\ncreatedAt: 2026-01-01\nupdatedAt: 2026-01-01\n---\n\n${body}`;
}

describe("buildGraphData — empty and trivial inputs", () => {
  it("returns empty nodes and edges for an empty page list", () => {
    expect(buildGraphData([], [])).toEqual({ available: true, nodes: [], edges: [] });
  });

  it("returns a single node with degree 0 for a page with no outgoing links", () => {
    const pages = [makePage("concepts/a" as PageId)];
    const { nodes, edges } = buildGraphData(pages, []);
    expect(edges).toEqual([]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe("concepts/a");
    expect(nodes[0].degree).toBe(0);
  });
});

describe("buildGraphData — edge construction and degree", () => {
  it("emits one edge when A links to B; A has outDegree 1, B has inDegree 1", () => {
    const pages = [
      makePage("concepts/a" as PageId, ["concepts/b" as PageId]),
      makePage("concepts/b" as PageId),
    ];
    const { nodes } = graphOverOneEdge(pages, edge("concepts/a", "concepts/b"));
    const nodeA = nodes.find((n) => n.id === "concepts/a");
    const nodeB = nodes.find((n) => n.id === "concepts/b");
    expect(nodeA?.degree).toBe(1);
    expect(nodeB?.degree).toBe(1);
  });

  it("emits two edges and degree 2 for each when A and B link to each other", () => {
    const pages = [
      makePage("concepts/a" as PageId, ["concepts/b" as PageId]),
      makePage("concepts/b" as PageId, ["concepts/a" as PageId]),
    ];
    const { nodes, edges } = buildGraphData(pages, [
      edge("concepts/a", "concepts/b"),
      edge("concepts/b", "concepts/a"),
    ]);
    expect(edges).toHaveLength(2);
    expect(edges).toContainEqual({ source: "concepts/a", target: "concepts/b" });
    expect(edges).toContainEqual({ source: "concepts/b", target: "concepts/a" });
    for (const node of nodes) {
      expect(node.degree).toBe(2);
    }
  });

  it("includes dangling edges and creates a ghost node; real node out-degree is not inflated", () => {
    const pages = [makePage("concepts/a" as PageId, [], {}, [{ slug: "ghost", display: "Ghost Page" }])];
    const { nodes, edges } = buildGraphData(pages, [edge("concepts/a", "concepts/ghost")]);
    expect(edges).toEqual([{ source: "concepts/a", target: "concepts/ghost" }]);
    const realNode = nodes.find((n) => n.id === "concepts/a");
    const ghostNode = nodes.find((n) => n.id === "concepts/ghost");
    expect(realNode?.degree).toBe(0);
    expect(ghostNode).toBeDefined();
    expect(ghostNode?.isDangling).toBe(true);
    expect(ghostNode?.kind).toBe("dangling");
    expect(ghostNode?.degree).toBe(1);
    // The label is the target's slug, not the author's typed text: the typed text lived on
    // `page.danglingLinks`, a body-derived field this graph no longer reads.
    expect(ghostNode?.title).toBe("ghost");
  });
});

describe("buildGraphData — frontmatter.kind defaulting", () => {
  it("defaults kind to 'concept' when frontmatter.kind is missing", () => {
    const pages = [makePage("concepts/a" as PageId)];
    const { nodes } = buildGraphData(pages, []);
    expect(nodes[0].kind).toBe("concept");
  });

  it("uses frontmatter.kind when present", () => {
    const pages = [makePage("concepts/a" as PageId, [], { kind: "entity" })];
    const { nodes } = buildGraphData(pages, []);
    expect(nodes[0].kind).toBe("entity");
  });
});

describe("buildGraphData — typed entity pages + relations (CLP 4b)", () => {
  it("is byte-identical to the no-opts call when opts is empty", () => {
    const pages = [makePage("concepts/a" as PageId, ["concepts/b" as PageId]), makePage("concepts/b" as PageId)];
    const projected = [edge("concepts/a", "concepts/b")];
    expect(buildGraphData(pages, projected, {})).toEqual(buildGraphData(pages, projected));
    expect(buildGraphData(pages, projected, { entityPages: [], relations: [] }))
      .toEqual(buildGraphData(pages, projected));
  });

  it("appends typed nodes (keyed by EntityId, tagged by entityType) sorted by id", () => {
    const opts = { entityPages: [entityNode("person", "bob"), entityNode("person", "amy")] };
    const { nodes } = buildGraphData([], [], opts);
    expect(nodes.map((n) => n.id)).toEqual(["person/amy", "person/bob"]);
    expect(nodes[0]).toMatchObject({ id: "person/amy", kind: "person", nodeKind: "entity", entityType: "person" });
  });

  it("appends a relation edge tagged by relationType and counts endpoint degree", () => {
    const opts = { entityPages: [entityNode("person", "amy"), entityNode("person", "bob")], relations: [relation("knows", "person/amy", "person/bob")] };
    const { nodes, edges } = buildGraphData([], [], opts);
    expect(edges).toEqual([{ source: "person/amy", target: "person/bob", edgeKind: "relation", relationType: "knows" }]);
    expect(nodes.find((n) => n.id === "person/amy")?.degree).toBe(1);
  });

  it("makes a missing relation endpoint a ghost node without crashing", () => {
    const opts = { entityPages: [entityNode("person", "amy")], relations: [relation("knows", "person/amy", "person/ghost")] };
    const { nodes } = buildGraphData([], [], opts);
    const ghost = nodes.find((n) => n.id === "person/ghost");
    expect(ghost).toMatchObject({ isDangling: true, kind: "dangling", directory: "person", slug: "ghost" });
    expect(nodes.find((n) => n.id === "person/amy")?.nodeKind).toBe("entity");
  });

  it("carries direction:symmetric on a symmetric relation edge", () => {
    const opts = { entityPages: [entityNode("person", "amy"), entityNode("person", "bob")], relations: [relation("knows", "person/amy", "person/bob", "symmetric")] };
    const { edges } = buildGraphData([], [], opts);
    expect(edges[0]).toMatchObject({ edgeKind: "relation", relationType: "knows", direction: "symmetric" });
  });

  it("carries direction:directed on a directed relation edge", () => {
    const opts = { entityPages: [entityNode("person", "amy"), entityNode("person", "bob")], relations: [relation("tests", "person/amy", "person/bob", "directed")] };
    const { edges } = buildGraphData([], [], opts);
    expect(edges[0]).toMatchObject({ edgeKind: "relation", relationType: "tests", direction: "directed" });
  });

  it("omits direction on a relation edge when none is supplied (additive)", () => {
    const opts = { entityPages: [entityNode("person", "amy"), entityNode("person", "bob")], relations: [relation("knows", "person/amy", "person/bob")] };
    const { edges } = buildGraphData([], [], opts);
    expect(edges[0]).not.toHaveProperty("direction");
  });
});

describe("buildGraphData — the projected edge set is authority (S2)", () => {
  it("yields NO edge and degree 0 for a body link the projection does not carry", () => {
    const pages = [
      makePage("concepts/a" as PageId, ["concepts/x" as PageId], {}, [{ slug: "x", display: "X Page" }]),
      makePage("concepts/x" as PageId),
    ];
    const { nodes, edges } = buildGraphData(pages, []);
    expect(edges).toEqual([]);
    expect(nodes.map((n) => n.id)).toEqual(["concepts/a", "concepts/x"]);
    expect(nodes.find((n) => n.id === "concepts/a")?.degree).toBe(0);
  });

  it("surfaces a projected edge the page body does not contain, and never the one it does", () => {
    // The BODY of `a` names `c`; the projection for the same page names `b`. Only `b` may land.
    const pages = [
      makePage("concepts/a" as PageId, ["concepts/c" as PageId]),
      makePage("concepts/b" as PageId),
      makePage("concepts/c" as PageId),
    ];
    const { nodes } = graphOverOneEdge(pages, edge("concepts/a", "concepts/b"));
    const degreeOf = (id: string) => nodes.find((n) => n.id === id)?.degree;
    expect(degreeOf("concepts/a")).toBe(1);
    expect(degreeOf("concepts/b")).toBe(1);
    // The body's own target is untouched by the graph: the projection alone decides.
    expect(degreeOf("concepts/c")).toBe(0);
  });

  it("takes out-degree from the projection: three body links, one projected edge", () => {
    const pages = [
      makePage("concepts/a" as PageId, ["concepts/b", "concepts/c", "concepts/d"] as PageId[]),
      makePage("concepts/b" as PageId),
      makePage("concepts/c" as PageId),
      makePage("concepts/d" as PageId),
    ];
    const { nodes, edges } = buildGraphData(pages, [edge("concepts/a", "concepts/c")]);
    expect(edges).toEqual([{ source: "concepts/a", target: "concepts/c" }]);
    expect(nodes.find((n) => n.id === "concepts/a")?.degree).toBe(1);
    expect(nodes.find((n) => n.id === "concepts/b")?.degree).toBe(0);
    expect(nodes.find((n) => n.id === "concepts/d")?.degree).toBe(0);
  });
});

describe("wiki graph availability — no projection, and never the body (S15)", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "viewer-graph-"));
    await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
    await mkdir(path.join(root, "sources"), { recursive: true });
  });

  afterEach(async () => {
    if (root !== "") await rm(root, { recursive: true, force: true });
  });

  it("reports an unavailable graph and reads no body for edges when no projection exists", async () => {
    await writeFile(path.join(root, "wiki", "concepts", "a.md"), pageFile("A", "Links to [[B]].\n"));
    await writeFile(path.join(root, "wiki", "concepts", "b.md"), pageFile("B", "Nothing.\n"));
    const snapshot = await buildViewerSnapshot(root);
    expect(snapshot.graph).toEqual({ available: false, nodes: [], edges: [] });
    const pageA = snapshot.pages.find((page) => page.id === "concepts/a");
    expect(pageA?.body).toContain("[[B]]");
  });
});
